import * as vscode from 'vscode';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import { analyzeDocument } from '../services/documentAnalysis';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { contextFromRelativePath } from '../workspace/context';
import type { AnalysisContext } from '../workspace/context';
import type { WorkspaceIndex } from '../workspace/workspaceIndex';
import { isPiAnalysisDocument, toInput } from './convert';
import type { LocationConverter } from './navigationProvider';

const GLOB = '**/*.piafexp';

export function contextFor(uri: vscode.Uri): AnalysisContext {
    return contextFromRelativePath(vscode.workspace.asRelativePath(uri, false));
}

/**
 * Keeps the workspace index in sync with files on disk and open editors.
 * Open documents are indexed from their live (possibly unsaved) text; closed
 * files from disk. Deleted and renamed files are removed so no stale
 * references remain.
 */
export class WorkspaceIndexer implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];

    public constructor(
        private readonly index: WorkspaceIndex,
        private readonly registry: FunctionRegistry,
        private readonly cache: DocumentAnalysisCache,
        private readonly locations: LocationConverter,
        private readonly output: vscode.OutputChannel
    ) {
        const watcher = vscode.workspace.createFileSystemWatcher(GLOB);

        this.disposables.push(
            watcher,
            watcher.onDidCreate((uri) => {
                void this.indexFromDisk(uri);
            }),
            watcher.onDidChange((uri) => {
                this.locations.forget(uri.toString());
                void this.indexFromDisk(uri);
            }),
            watcher.onDidDelete((uri) => {
                this.forget(uri);
            }),
            vscode.workspace.onDidRenameFiles((event) => {
                for (const file of event.files) {
                    this.forget(file.oldUri);
                    void this.indexFromDisk(file.newUri);
                }
            }),
            vscode.workspace.onDidCloseTextDocument((document) => {
                if (isPiAnalysisDocument(document)) {
                    // Unsaved edits are discarded on close; fall back to disk.
                    void this.indexFromDisk(document.uri);
                }
            })
        );
    }

    public async initialize(): Promise<void> {
        const files = await vscode.workspace.findFiles(GLOB, '**/node_modules/**');

        await Promise.all(files.map((uri) => this.indexFromDisk(uri)));
        this.output.appendLine(`[index] Indexed ${this.index.documents().length} analysis document(s).`);
    }

    /** Called with every fresh analysis of an open document. */
    public updateFromAnalysis(analysis: DocumentAnalysis): void {
        this.index.update(analysis, contextFor(vscode.Uri.parse(analysis.uri)));
    }

    private isOpen(uri: vscode.Uri): vscode.TextDocument | undefined {
        const key = uri.toString();

        return vscode.workspace.textDocuments.find((document) => document.uri.toString() === key && !document.isClosed);
    }

    private async indexFromDisk(uri: vscode.Uri): Promise<void> {
        const open = this.isOpen(uri);

        if (open) {
            this.updateFromAnalysis(this.cache.get(toInput(open)));
            return;
        }

        try {
            const text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));

            // The document may have been opened while the file was read.
            if (this.isOpen(uri)) {
                return;
            }

            this.updateFromAnalysis(analyzeDocument({ uri: uri.toString(), version: 0, text }, this.registry));
        } catch (error: unknown) {
            this.forget(uri);
            this.output.appendLine(`[index] Cannot read ${uri.toString()}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private forget(uri: vscode.Uri): void {
        this.index.remove(uri.toString());
        this.locations.forget(uri.toString());
    }

    public dispose(): void {
        this.disposables.forEach((disposable) => {
            disposable.dispose();
        });
    }
}
