import * as vscode from 'vscode';
import { assertSameSystem, describeSyncDown, extractServer, mergeReports, planServerExtraction, readManifest, syncDown, trackedTargets } from '../af/extraction';
import type { SyncDownReport } from '../af/extraction';
import { describeFields, executePublish, planPublish, publishTargetFor, recordPublished, restoreServerVersions } from '../af/publish';
import type { LocalAnalysisFile, PublishOutcome, PublishPlanItem, PublishTarget } from '../af/publish';
import { MANIFEST_PATH, serializeManifest } from '../af/syncState';
import type { SyncManifest } from '../af/syncState';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import { allDiagnostics, analyzeDocument } from '../services/documentAnalysis';
import type { ElementNode } from './afExplorerProvider';
import { WorkspaceFileStore, errorMessage, pickExtractionRoot } from './afSession';
import type { ActiveAf, AfSession } from './afSession';
import { SERVER_SCHEME, isPiAnalysisDocument } from './convert';

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Writes the full report to the output channel and shows a one-line summary. */
function showSyncReport(output: vscode.OutputChannel, title: string, report: SyncDownReport): void {
    output.appendLine(`[af] ${title}`);
    describeSyncDown(report).forEach((line) => {
        output.appendLine(`  ${line}`);
    });

    const parts = [
        report.created.length > 0 ? `${plural(report.created.length, 'file')} created` : '',
        report.updated.length > 0 ? `${report.updated.length} updated` : '',
        report.unchanged.length > 0 ? `${report.unchanged.length} unchanged` : '',
        report.localChanges.length > 0 ? `${report.localChanges.length} with local edits kept` : '',
        report.conflicts.length > 0 ? plural(report.conflicts.length, 'conflict') : '',
        report.missingOnServer.length > 0 ? `${report.missingOnServer.length} no longer on the server` : '',
        report.failed.length > 0 ? `${report.failed.length} failed` : ''
    ].filter((part) => part !== '');
    const message = `${title}: ${parts.length > 0 ? parts.join(', ') : 'nothing to do'}.`;
    const show = report.failed.length > 0 || report.conflicts.length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;

    void show(message, 'Show Details').then((choice) => {
        if (choice === 'Show Details') {
            output.show(true);
        }
    });
}

/** Extracts the analysis templates of the chosen element templates; `preselected` skips the selection list. */
async function extract(session: AfSession, output: vscode.OutputChannel, preselected?: string): Promise<void> {
    const store = await pickExtractionRoot();
    const af = store ? await session.ensure() : undefined;

    if (!store || !af) {
        return;
    }

    if (preselected !== undefined) {
        const single = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Extracting analyses of ${preselected}…` }, () =>
            syncDown(af.connection, store, { system: af.system, database: af.database, elementTemplates: [preselected] })
        );

        showSyncReport(output, `Extracted ${preselected} from ${af.system} / ${af.database}`, single);
        return;
    }

    const manifest = await readManifest(store);
    const tracked = new Set(
        trackedTargets(manifest)
            .filter((target) => target.database.toLowerCase() === af.database.toLowerCase())
            .flatMap((target) => target.elementTemplates.map((name) => name.toLowerCase()))
    );
    const templates = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading element templates…' }, () =>
        af.connection.listElementTemplates(af.database)
    );
    const picked = await vscode.window.showQuickPick(
        templates
            .filter((template) => template.analysisTemplateCount > 0)
            .map((template) => ({
                label: template.name,
                description: plural(template.analysisTemplateCount, 'analysis template'),
                detail: template.description,
                picked: tracked.has(template.name.toLowerCase())
            })),
        { canPickMany: true, title: `PI AF: Template Selection (${af.database})`, placeHolder: 'Select the element templates whose analyses to extract', matchOnDescription: true }
    );

    if (!picked || picked.length === 0) {
        return;
    }

    const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Extracting analysis templates…' }, () =>
        syncDown(af.connection, store, { system: af.system, database: af.database, elementTemplates: picked.map((item) => item.label) })
    );

    showSyncReport(output, `Extracted from ${af.system} / ${af.database}`, report);
}

/** Extracts every analysis template of every element template in every database of the PI System. */
async function extractAll(session: AfSession, output: vscode.OutputChannel): Promise<void> {
    const store = await pickExtractionRoot();
    const server = store ? await session.ensureServer() : undefined;

    if (!store || !server) {
        return;
    }

    try {
        const { connection, system } = server;

        // Checked before the server is searched, so a folder of another PI System is refused at once.
        assertSameSystem(await readManifest(store), system);

        const plan = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Finding analyses on ${system}`, cancellable: true },
            (progress, token) =>
                planServerExtraction(connection, system, {
                    onDatabase: (database) => {
                        progress.report({ message: database });
                    },
                    shouldStop: () => token.isCancellationRequested
                })
        );

        if (!plan) {
            return;
        }

        for (const { database, message } of plan.failedDatabases) {
            output.appendLine(`[af] ${database}: cannot read the element templates. ${message}`);
        }

        const unreadable = plan.failedDatabases.length > 0 ? `${plural(plan.failedDatabases.length, 'database')} could not be read: ${plan.failedDatabases.map(({ database }) => database).join(', ')}.` : '';

        if (plan.targets.length === 0) {
            void (unreadable !== '' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(`No analysis templates were found on ${system}. ${unreadable}`.trim());
            return;
        }

        const choice = await vscode.window.showInformationMessage(
            `Extract ${plural(plan.analysisTemplateCount, 'analysis template')} from ${plural(plan.targets.length, 'database')} on ${system}?`,
            {
                modal: true,
                detail: [
                    `Files are written to ${store.root.fsPath}, in a folder per database and element template. Files with local edits are kept. Analyses that are not expressions are skipped.`,
                    unreadable
                ]
                    .filter((line) => line !== '')
                    .join('\n\n')
            },
            'Extract All'
        );

        if (choice === undefined) {
            return;
        }

        const { report, stopped } = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Extracting from ${system}`, cancellable: true },
            (progress, token) =>
                extractServer(connection, store, plan, {
                    onProgress: ({ database, elementTemplate, index, total }) => {
                        progress.report({ message: `${index + 1} of ${total}: ${database} / ${elementTemplate}`, increment: index === 0 ? 0 : 100 / total });
                    },
                    shouldStop: () => token.isCancellationRequested
                })
        );

        showSyncReport(output, stopped ? `Extraction from ${system} cancelled before the end` : `Extracted all databases of ${system}`, report);
    } finally {
        server.release();
    }
}

async function refresh(session: AfSession, output: vscode.OutputChannel): Promise<void> {
    const store = await pickExtractionRoot();

    if (!store) {
        return;
    }

    const targets = trackedTargets(await readManifest(store));

    if (targets.length === 0) {
        void vscode.window.showInformationMessage('Nothing has been extracted into this folder yet. Run "PI AF: Extract Analysis Templates" first.');
        return;
    }

    const af = await session.ensure();

    if (!af) {
        return;
    }

    const reports = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Refreshing analyses from PI AF…' }, async () => {
        const results: SyncDownReport[] = [];

        for (const target of targets) {
            results.push(await syncDown(af.connection, store, { system: af.system, ...target }));
        }

        return results;
    });

    showSyncReport(output, `Refreshed from ${af.system}`, mergeReports(reports));
}

/** Serves the server version of an analysis as a read-only document for the diff editor. */
class ServerDocumentProvider implements vscode.TextDocumentContentProvider {
    private readonly contents = new Map<string, string>();
    private readonly changed = new vscode.EventEmitter<vscode.Uri>();

    public readonly onDidChange = this.changed.event;

    public provideTextDocumentContent(uri: vscode.Uri): string {
        return this.contents.get(uri.toString()) ?? '';
    }

    /** The URI under which `content` can be opened. The `.piafexp` path gives it syntax highlighting. */
    public publish(system: string, relativePath: string, content: string): vscode.Uri {
        const uri = vscode.Uri.from({ scheme: SERVER_SCHEME, authority: system, path: `/${relativePath}` });

        this.contents.set(uri.toString(), content);
        this.changed.fire(uri);

        return uri;
    }
}

interface PublishContext {
    readonly session: AfSession;
    readonly output: vscode.OutputChannel;
    readonly registry: FunctionRegistry;
    readonly serverDocuments: ServerDocumentProvider;
}

/** The workspace folder and relative path of the analysis in the active editor. */
function activeAnalysisFile(): { store: WorkspaceFileStore; path: string; document: vscode.TextDocument } | undefined {
    const document = vscode.window.activeTextEditor?.document;
    const folder = document ? vscode.workspace.getWorkspaceFolder(document.uri) : undefined;

    if (!document || !folder || !isPiAnalysisDocument(document)) {
        void vscode.window.showInformationMessage('Open an analysis (.piafexp) file from the workspace folder first.');
        return undefined;
    }

    return { store: new WorkspaceFileStore(folder.uri), path: vscode.workspace.asRelativePath(document.uri, false).replace(/\\/g, '/'), document };
}

function label(target: PublishTarget): string {
    return `${target.elementTemplate} / ${target.analysisTemplate}`;
}

/** Reads the local files and compares them with the server. Files that cannot be matched to a template are reported. */
async function buildPlan(context: PublishContext, af: ActiveAf, store: WorkspaceFileStore, manifest: SyncManifest, paths: readonly string[]): Promise<PublishPlanItem[]> {
    const files: LocalAnalysisFile[] = [];

    for (const path of paths) {
        const target = publishTargetFor(manifest, path);
        const text = await store.read(path);

        if (!target) {
            context.output.appendLine(`[af] ${path}: cannot tell which analysis template this file belongs to. Expected <Database>/<ElementTemplate>/<Analysis>.piafexp.`);
            continue;
        }

        if (text === undefined) {
            context.output.appendLine(`[af] ${path}: the file no longer exists. Run Refresh from Server to restore it.`);
            continue;
        }

        const analysis = analyzeDocument({ uri: store.uri(path).toString(), version: 0, text }, context.registry);

        files.push({ target, text, errorCount: allDiagnostics(analysis).filter((diagnostic) => diagnostic.severity === 'error').length });
    }

    const plan = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Comparing with ${af.system}…` }, () =>
        planPublish(af.connection, files)
    );

    for (const item of plan) {
        context.output.appendLine(`[af] ${item.target.path}: ${item.state}. ${item.reason}`);
    }

    return plan;
}

async function compareWithServer(context: PublishContext): Promise<void> {
    const active = activeAnalysisFile();
    const af = active ? await context.session.ensure() : undefined;

    if (!active || !af) {
        return;
    }

    const manifest = await readManifest(active.store);

    assertSameSystem(manifest, af.system);

    const [item] = await buildPlan(context, af, active.store, manifest, [active.path]);

    if (!item) {
        void vscode.window.showWarningMessage('Cannot tell which analysis template this file belongs to. Expected <Database>/<ElementTemplate>/<Analysis>.piafexp.');
        return;
    }

    if (item.serverDocument === undefined) {
        void vscode.window.showWarningMessage(item.reason);
        return;
    }

    await vscode.commands.executeCommand(
        'vscode.diff',
        context.serverDocuments.publish(af.system, active.path, item.serverDocument),
        active.document.uri,
        `${item.target.analysisTemplate}: ${af.system} ↔ local`
    );
}

function showOutcomes(context: PublishContext, title: string, outcomes: readonly PublishOutcome[]): void {
    context.output.appendLine(`[af] ${title}`);

    for (const outcome of outcomes) {
        context.output.appendLine(`  ${label(outcome.target)}: ${outcome.status}. ${outcome.message}`);
    }
}

async function publish(context: PublishContext, scope: 'file' | 'changed'): Promise<void> {
    const active = scope === 'file' ? activeAnalysisFile() : undefined;
    const store = scope === 'file' ? active?.store : await pickExtractionRoot();
    const af = store ? await context.session.ensure() : undefined;

    if (!store || !af) {
        return;
    }

    // What is published is what is on disk: unsaved edits are saved first.
    if (active?.document.isDirty) {
        await active.document.save();
    } else if (scope === 'changed') {
        await vscode.workspace.saveAll(false);
    }

    const manifest = await readManifest(store);

    assertSameSystem(manifest, af.system);

    const plan = await buildPlan(context, af, store, manifest, active ? [active.path] : Object.keys(manifest.files));
    const candidates = plan.filter((item) => item.state === 'ready' || item.state === 'conflict');

    if (candidates.length === 0) {
        const blocked = plan.filter((item) => item.state === 'blocked');
        const only = plan.length === 1 ? plan[0] : undefined;
        const message = only ? `${label(only.target)}: ${only.reason}` : `Nothing to publish: no file has local changes.${blocked.length > 0 ? ` ${plural(blocked.length, 'file')} cannot be published.` : ''}`;

        void (blocked.length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(message, 'Show Details').then((choice) => {
            if (choice === 'Show Details') {
                context.output.show(true);
            }
        });
        return;
    }

    let selected = candidates;

    if (scope === 'changed') {
        const picked = await vscode.window.showQuickPick(
            candidates.map((item) => ({
                label: label(item.target),
                description: item.state === 'conflict' ? '$(warning) conflict' : describeFields(item.changed),
                detail: item.state === 'conflict' ? item.reason : item.target.path,
                picked: item.state === 'ready',
                item
            })),
            { canPickMany: true, title: `PI AF: Publish to ${af.system}`, placeHolder: 'Select the analysis templates to publish' }
        );

        if (!picked || picked.length === 0) {
            return;
        }

        selected = picked.map((entry) => entry.item);
    }

    const conflicts = selected.filter((item) => item.state === 'conflict');
    const detail = [
        ...selected.map((item) => `• ${label(item.target)}: ${describeFields(item.changed)}${item.state === 'conflict' ? ' (CONFLICT)' : ''}`),
        '',
        'A change to an analysis template applies to every element derived from it.',
        ...(conflicts.length > 0
            ? ['', `${plural(conflicts.length, 'template')} marked CONFLICT ${conflicts.length === 1 ? 'has' : 'have'} a server version that is not the one your edits started from. Publishing overwrites it. Use "Compare with Server" first.`]
            : [])
    ].join('\n');
    const choice = await vscode.window.showWarningMessage(
        `Publish ${plural(selected.length, 'analysis template')} to ${af.system}?`,
        { modal: true, detail },
        'Publish',
        'Dry Run'
    );

    if (choice === undefined) {
        return;
    }

    const dryRun = choice === 'Dry Run';
    const outcomes = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: dryRun ? 'Validating the publish (dry run)…' : `Publishing to ${af.system}…` },
        () => executePublish(af.connection, selected, dryRun)
    );

    showOutcomes(context, dryRun ? `Dry run against ${af.system}` : `Published to ${af.system}`, outcomes);

    if (!dryRun) {
        await store.write(MANIFEST_PATH, serializeManifest(recordPublished(await readManifest(store), af.system, outcomes)));
    }

    const count = (status: PublishOutcome['status']): number => outcomes.filter((outcome) => outcome.status === status).length;
    const wrong = outcomes.filter((outcome) => (outcome.status === 'mismatch' || outcome.status === 'unverified') && outcome.before !== undefined);
    const summary = [
        count('published') > 0 ? `${count('published')} published and verified` : '',
        count('dryRun') > 0 ? `${count('dryRun')} validated, nothing written` : '',
        count('failed') > 0 ? `${count('failed')} failed` : '',
        wrong.length > 0 ? `${wrong.length} NOT verified` : ''
    ]
        .filter((part) => part !== '')
        .join(', ');

    if (wrong.length > 0) {
        const restore = await vscode.window.showErrorMessage(
            `PI AF publish: ${summary}.`,
            { modal: true, detail: `${wrong.map((outcome) => `• ${label(outcome.target)}: ${outcome.message}`).join('\n')}\n\nRestore writes back the exact values the server held before this publish.` },
            'Restore Server Version',
            'Show Details'
        );

        if (restore === 'Restore Server Version') {
            const restored = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Restoring the previous server version…' }, () =>
                restoreServerVersions(af.connection, wrong)
            );
            const failed = restored.filter((outcome) => outcome.status !== 'published');

            showOutcomes(context, `Restore on ${af.system}`, restored);
            void (failed.length > 0 ? vscode.window.showErrorMessage : vscode.window.showInformationMessage)(
                failed.length > 0 ? `${plural(failed.length, 'template')} could not be restored. See the PI Analysis output.` : 'The previous server version was restored.'
            );
        }

        if (restore !== undefined) {
            context.output.show(true);
        }

        return;
    }

    void (count('failed') > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(`PI AF publish: ${summary}.`, 'Show Details').then((shown) => {
        if (shown === 'Show Details') {
            context.output.show(true);
        }
    });
}

export function registerAfCommands(session: AfSession, output: vscode.OutputChannel, registry: FunctionRegistry): vscode.Disposable[] {
    const serverDocuments = new ServerDocumentProvider();
    const context: PublishContext = { session, output, registry, serverDocuments };

    /** Commands report failures instead of leaving an unhandled rejection. */
    const guarded = (action: () => Promise<void>) => async (): Promise<void> => {
        try {
            await action();
        } catch (error: unknown) {
            output.appendLine(`[af] ${errorMessage(error)}`);
            void vscode.window.showErrorMessage(`PI AF: ${errorMessage(error)}`);
        }
    };

    return [
        vscode.commands.registerCommand(
            'piAnalysis.af.connect',
            guarded(async () => {
                const af = await session.connect();

                if (af) {
                    void vscode.window.showInformationMessage(`Connected to PI AF ${af.system} / ${af.database}.`);
                }
            })
        ),
        vscode.commands.registerCommand('piAnalysis.af.disconnect', () => {
            session.disconnect();
        }),
        vscode.commands.registerCommand(
            'piAnalysis.af.extract',
            guarded(() => extract(session, output))
        ),
        vscode.commands.registerCommand(
            'piAnalysis.af.extractAll',
            guarded(() => extractAll(session, output))
        ),
        vscode.commands.registerCommand('piAnalysis.af.extractTemplate', (node?: ElementNode) =>
            guarded(async () => {
                if (node?.kind === 'template') {
                    await extract(session, output, node.info.name);
                }
            })()
        ),
        vscode.commands.registerCommand(
            'piAnalysis.af.refresh',
            guarded(() => refresh(session, output))
        ),
        vscode.workspace.registerTextDocumentContentProvider(SERVER_SCHEME, serverDocuments),
        vscode.commands.registerCommand(
            'piAnalysis.af.compare',
            guarded(() => compareWithServer(context))
        ),
        vscode.commands.registerCommand(
            'piAnalysis.af.publishFile',
            guarded(() => publish(context, 'file'))
        ),
        vscode.commands.registerCommand(
            'piAnalysis.af.publish',
            guarded(() => publish(context, 'changed'))
        )
    ];
}
