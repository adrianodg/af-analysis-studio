import * as vscode from 'vscode';
import { AttributeSnapshotCache, snapshotTargetFor } from '../af/attributeSnapshot';
import type { AttributeSnapshot, SnapshotKey, SnapshotTarget } from '../af/attributeSnapshot';
import { attributeCompletionsAt, attributeHoverAt, missingAttributeDiagnostics } from '../af/editorSupport';
import { MANIFEST_PATH, emptyManifest, parseManifest } from '../af/syncState';
import type { SyncManifest } from '../af/syncState';
import type { AnalysisDiagnostic } from '../language/diagnostics';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { errorMessage } from './afSession';
import type { ActiveAf, AfSession } from './afSession';
import { isPiAnalysisDocument, toInput, toOffset, toVsRange } from './convert';

const STORAGE_FILE = 'af-attribute-snapshots.json';

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const keyLabel = (key: SnapshotKey): string => `${key.system} / ${key.database} / ${key.elementTemplate}`;
const keyId = (key: SnapshotKey): string => keyLabel(key).toLowerCase();

/**
 * The attribute snapshots behind completion, hover and the missing-attribute
 * warning. A document is matched to the element template it was extracted
 * from; that template's attributes are read once while connected, read again
 * on "Reload Elements and Attributes" and on every new connection, and kept
 * in the workspace storage so they are there without a connection.
 */
export class AfAttributeService implements vscode.Disposable {
    private readonly cache = new AttributeSnapshotCache();
    /** Sync manifest of each workspace folder, by folder URI. */
    private readonly manifests = new Map<string, SyncManifest>();
    /** Snapshots that could not be read; not tried again until the next reload or connection. */
    private readonly failed = new Set<string>();
    private readonly changed = new vscode.EventEmitter<void>();
    private readonly disposables: { dispose(): unknown }[] = [];

    /** Fires when a snapshot, or the template a document belongs to, has changed. */
    public readonly onDidChange = this.changed.event;

    public constructor(
        private readonly session: AfSession,
        private readonly output: vscode.OutputChannel,
        /** Folder for the stored snapshots; `undefined` keeps them in memory only. */
        private readonly storage: vscode.Uri | undefined
    ) {
        const watcher = vscode.workspace.createFileSystemWatcher(`**/${MANIFEST_PATH}`);
        const manifestChanged = (): void => {
            void this.loadManifests().then(() => {
                this.changed.fire();
                this.ensureOpenDocuments();
            });
        };

        this.disposables.push(
            this.changed,
            watcher,
            watcher.onDidCreate(manifestChanged),
            watcher.onDidChange(manifestChanged),
            watcher.onDidDelete(manifestChanged),
            vscode.workspace.onDidChangeWorkspaceFolders(manifestChanged),
            vscode.workspace.onDidOpenTextDocument((document) => {
                this.ensure(document);
            }),
            session.onDidChange(() => {
                // A new connection reads everything again; a disconnect keeps what is cached.
                if (session.current) {
                    void this.refresh();
                }
            })
        );
    }

    /** Loads the stored snapshots and the manifests. Until it finishes, no document has a snapshot. */
    public async initialize(): Promise<void> {
        if (this.storage) {
            try {
                const added = this.cache.restore(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.storage, STORAGE_FILE))));

                if (added > 0) {
                    this.output.appendLine(`[af] Loaded ${added} stored attribute snapshot(s).`);
                }
            } catch (error: unknown) {
                if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) {
                    this.output.appendLine(`[af] Ignored the stored attribute snapshots: ${errorMessage(error)}`);
                }
            }
        }

        await this.loadManifests();
        this.changed.fire();
        this.ensureOpenDocuments();
    }

    /** The cached attributes of the element template the document belongs to, if any. Never waits for the server. */
    public snapshotFor(document: vscode.TextDocument): AttributeSnapshot | undefined {
        const target = this.targetFor(document);

        return target ? this.cache.find(target, this.session.current?.system) : undefined;
    }

    /** Reads the document's snapshot in the background when there is a connection and none is cached. */
    public ensure(document: vscode.TextDocument): void {
        const af = this.session.current;
        const key = af ? this.keyFor(document, af) : undefined;

        if (af && key && !this.cache.get(key) && !this.failed.has(keyId(key))) {
            void this.load(af, key);
        }
    }

    /** Reads every cached snapshot of the connected PI System again, and those of the open documents. */
    public async refresh(): Promise<void> {
        const af = this.session.current;

        if (!af) {
            return;
        }

        this.failed.clear();
        await this.loadManifests();

        const open = vscode.workspace.textDocuments.map((document) => this.keyFor(document, af)).filter((key): key is SnapshotKey => key !== undefined);
        const report = await this.cache.refresh(af.connection, af.system, open);

        for (const key of report.removed) {
            this.output.appendLine(`[af] ${keyLabel(key)} no longer exists on the server; its attribute snapshot was dropped.`);
        }

        for (const { key, message } of report.failed) {
            this.failed.add(keyId(key));
            this.output.appendLine(`[af] Attributes of ${keyLabel(key)} could not be read: ${message}`);
        }

        if (report.refreshed.length > 0) {
            this.output.appendLine(`[af] Read the attributes of ${report.refreshed.length} element template(s) from ${af.system}.`);
        }

        await this.store();
        this.changed.fire();
    }

    public dispose(): void {
        this.disposables.forEach((disposable) => {
            disposable.dispose();
        });
    }

    private targetFor(document: vscode.TextDocument): SnapshotTarget | undefined {
        const folder = isPiAnalysisDocument(document) ? vscode.workspace.getWorkspaceFolder(document.uri) : undefined;

        if (!folder) {
            return undefined;
        }

        return snapshotTargetFor(this.manifests.get(folder.uri.toString()) ?? emptyManifest(), vscode.workspace.asRelativePath(document.uri, false));
    }

    /** The snapshot to read for a document over this connection; none for a file extracted from another PI System. */
    private keyFor(document: vscode.TextDocument, af: ActiveAf): SnapshotKey | undefined {
        const target = this.targetFor(document);

        if (!target || (target.system !== undefined && !sameName(target.system, af.system))) {
            return undefined;
        }

        return { system: af.system, database: target.database, elementTemplate: target.elementTemplate };
    }

    private ensureOpenDocuments(): void {
        for (const document of vscode.workspace.textDocuments) {
            this.ensure(document);
        }
    }

    private async load(af: ActiveAf, key: SnapshotKey): Promise<void> {
        try {
            const snapshot = await this.cache.load(af.connection, key);

            this.output.appendLine(`[af] Read ${snapshot.attributes.length} attribute(s) of ${keyLabel(key)}.`);
            await this.store();
            this.changed.fire();
        } catch (error: unknown) {
            // Typically a folder that is not an element template. Editing goes on without AF data.
            this.failed.add(keyId(key));
            this.output.appendLine(`[af] Attributes of ${keyLabel(key)} could not be read: ${errorMessage(error)}`);
        }
    }

    private async loadManifests(): Promise<void> {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const loaded = new Map<string, SyncManifest>();

        for (const folder of folders) {
            try {
                const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, ...MANIFEST_PATH.split('/')));

                loaded.set(folder.uri.toString(), parseManifest(new TextDecoder('utf-8').decode(bytes)));
            } catch (error: unknown) {
                // No manifest: the folder layout decides. A damaged one is reported by the commands that need it.
                if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) {
                    this.output.appendLine(`[af] ${folder.name}: ${errorMessage(error)}`);
                }
            }
        }

        this.manifests.clear();
        loaded.forEach((manifest, folder) => this.manifests.set(folder, manifest));
    }

    private async store(): Promise<void> {
        if (!this.storage) {
            return;
        }

        try {
            await vscode.workspace.fs.createDirectory(this.storage);
            await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(this.storage, STORAGE_FILE), new TextEncoder().encode(this.cache.serialize()));
        } catch (error: unknown) {
            this.output.appendLine(`[af] The attribute snapshots could not be stored: ${errorMessage(error)}`);
        }
    }
}

function attributeWarningsEnabled(): boolean {
    return vscode.workspace.getConfiguration('piAnalysis.af').get<boolean>('attributeWarnings', true);
}

/** Missing-attribute warnings for a document, for the diagnostic controller. Empty without a snapshot. */
export function afDiagnosticsFor(attributes: AfAttributeService): (analysis: DocumentAnalysis, document: vscode.TextDocument) => AnalysisDiagnostic[] {
    return (analysis, document) => {
        const snapshot = attributeWarningsEnabled() ? attributes.snapshotFor(document) : undefined;

        return snapshot ? missingAttributeDiagnostics(analysis, snapshot) : [];
    };
}

/** Offers the element template's attributes inside single quotes. */
export class AfAttributeCompletionProvider implements vscode.CompletionItemProvider {
    /** Typing the opening quote or a path separator opens the list. */
    public static readonly triggerCharacters = ["'", '|'];

    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly registry: FunctionRegistry,
        private readonly attributes: AfAttributeService
    ) {}

    public provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
        const snapshot = this.attributes.snapshotFor(document);

        if (!snapshot) {
            this.attributes.ensure(document);
            return undefined;
        }

        const analysis = this.cache.get(toInput(document));
        const result = attributeCompletionsAt(analysis, toOffset(analysis, position), snapshot, this.registry);

        if (!result) {
            return undefined;
        }

        const range = {
            inserting: toVsRange(analysis.lineMap, result.prefixRange),
            replacing: toVsRange(analysis.lineMap, result.valueRange)
        };

        return result.entries.map((entry, index) => {
            const item = new vscode.CompletionItem(entry.label, vscode.CompletionItemKind.Field);
            const markdown = new vscode.MarkdownString(entry.documentation);

            markdown.isTrusted = false;
            markdown.supportHtml = false;
            item.insertText = entry.insertText;
            item.filterText = entry.label;
            item.detail = entry.detail;
            item.documentation = markdown;
            item.range = range;
            // Keep the order of the server, which lists child attributes below their parent.
            item.sortText = String(index).padStart(6, '0');

            return item;
        });
    }
}

/** Adds the attribute's AF details to the hover of an attribute reference or a mapping output. */
export class AfAttributeHoverProvider implements vscode.HoverProvider {
    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly attributes: AfAttributeService
    ) {}

    public provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
        const snapshot = this.attributes.snapshotFor(document);

        if (!snapshot) {
            return undefined;
        }

        const analysis = this.cache.get(toInput(document));
        const hover = attributeHoverAt(analysis, toOffset(analysis, position), snapshot);

        if (!hover) {
            return undefined;
        }

        const markdown = new vscode.MarkdownString(hover.markdown);

        markdown.isTrusted = false;
        markdown.supportHtml = false;

        return new vscode.Hover(markdown, toVsRange(analysis.lineMap, hover.range));
    }
}
