import * as vscode from 'vscode';
import type { AnalysisDiagnostic } from '../language/diagnostics';
import { allDiagnostics } from '../services/documentAnalysis';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import type { DebouncedScheduler, DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { isCurrentAnalysis } from '../services/documentAnalysisCache';
import { isPiAnalysisDocument, toInput, toVsDiagnostic } from './convert';

/** Diagnostics that need more than the document, such as data read from PI AF. */
export type ExtraDiagnostics = (analysis: DocumentAnalysis, document: vscode.TextDocument) => readonly AnalysisDiagnostic[];

/**
 * Publishes diagnostics from the shared analysis cache. Edits are debounced
 * per document, and results computed for an outdated version are discarded.
 */
export class DiagnosticController implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];

    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly collection: vscode.DiagnosticCollection,
        private readonly scheduler: DebouncedScheduler,
        private readonly delayMs: () => number,
        private readonly onAnalysed: (analysis: DocumentAnalysis) => void = () => undefined,
        private readonly extraDiagnostics: ExtraDiagnostics = () => []
    ) {
        this.disposables.push(
            vscode.workspace.onDidOpenTextDocument((document) => {
                this.publishNow(document);
            }),
            vscode.workspace.onDidChangeTextDocument((event) => {
                this.schedule(event.document);
            }),
            vscode.workspace.onDidCloseTextDocument((document) => {
                this.forget(document);
            })
        );

        for (const document of vscode.workspace.textDocuments) {
            this.publishNow(document);
        }
    }

    public schedule(document: vscode.TextDocument): void {
        if (!isPiAnalysisDocument(document)) {
            return;
        }

        const key = document.uri.toString();

        this.scheduler.schedule(key, this.delayMs(), () => {
            this.publishNow(document);
        });
    }

    public publishNow(document: vscode.TextDocument): void {
        if (!isPiAnalysisDocument(document) || document.isClosed) {
            return;
        }

        const analysis = this.cache.get(toInput(document));

        // A newer edit may have arrived while this task was queued.
        if (!isCurrentAnalysis(analysis, document.version)) {
            return;
        }

        this.collection.set(
            document.uri,
            [...allDiagnostics(analysis), ...this.extraDiagnostics(analysis, document)].map((diagnostic) => toVsDiagnostic(analysis, document.uri, diagnostic))
        );
        this.onAnalysed(analysis);
    }

    /** Publishes every open document again, after something outside the documents has changed. */
    public republishAll(): void {
        for (const document of vscode.workspace.textDocuments) {
            this.publishNow(document);
        }
    }

    public forget(document: vscode.TextDocument): void {
        const key = document.uri.toString();

        this.scheduler.cancel(key);
        this.collection.delete(document.uri);
        this.cache.delete(key);
    }

    public dispose(): void {
        this.scheduler.dispose();
        this.disposables.forEach((disposable) => {
            disposable.dispose();
        });
    }
}
