import * as path from 'node:path';
import * as vscode from 'vscode';
import { createFunctionRegistry } from './metadata/functionRegistry';
import { DebouncedScheduler, DocumentAnalysisCache } from './services/documentAnalysisCache';
import { WorkspaceIndex } from './workspace/workspaceIndex';
import { AfAttributeCompletionProvider, AfAttributeHoverProvider, AfAttributeService, afDiagnosticsFor } from './providers/afAttributeProvider';
import { registerAfCommands } from './providers/afCommands';
import { registerAfExplorer } from './providers/afExplorerProvider';
import { AfSession } from './providers/afSession';
import { PiAnalysisCompletionProvider } from './providers/completionProvider';
import { LANGUAGE_ID } from './providers/convert';
import { registerDependencyCommands } from './providers/dependencyCommands';
import { DiagnosticController } from './providers/diagnosticProvider';
import { PiAnalysisFormattingProvider } from './providers/formattingProvider';
import { PiAnalysisHoverProvider } from './providers/hoverProvider';
import { LocationConverter, PiAnalysisDefinitionProvider, PiAnalysisReferenceProvider } from './providers/navigationProvider';
import { PiAnalysisSymbolProvider } from './providers/symbolProvider';
import { WorkspaceIndexer } from './providers/workspaceIndexer';

/**
 * Extension entry point. All state is created here; nothing runs at module
 * load time.
 */
export function activate(context: vscode.ExtensionContext): void {
    const output = vscode.window.createOutputChannel('PI Analysis');
    const registry = createFunctionRegistry(path.join(context.extensionPath, 'function_reference'));

    for (const issue of registry.issues) {
        output.appendLine(`[metadata] ${issue.file}: ${issue.message}`);
    }

    const cache = new DocumentAnalysisCache(registry);
    const index = new WorkspaceIndex();
    const locations = new LocationConverter(cache);
    const indexer = new WorkspaceIndexer(index, registry, cache, locations, output);
    const afSession = new AfSession(context.extensionPath, output);
    const afAttributes = new AfAttributeService(afSession, output, context.storageUri);
    const collection = vscode.languages.createDiagnosticCollection(LANGUAGE_ID);
    const debounceMs = (): number => vscode.workspace.getConfiguration('piAnalysis').get<number>('diagnostics.debounceMs', 250);
    const diagnostics = new DiagnosticController(
        cache,
        collection,
        new DebouncedScheduler(),
        debounceMs,
        (analysis) => {
            indexer.updateFromAnalysis(analysis);
        },
        afDiagnosticsFor(afAttributes)
    );
    const selector: vscode.DocumentSelector = { language: LANGUAGE_ID };
    const formatting = new PiAnalysisFormattingProvider(cache);
    const hoverWorkspace = {
        readersOfOutput: (uri: string, outputPath: string): string[] =>
            index.readersOfOutput(uri, outputPath).map((reader) => vscode.workspace.asRelativePath(vscode.Uri.parse(reader), false))
    };

    context.subscriptions.push(
        output,
        afSession,
        afAttributes,
        ...registerAfCommands(afSession, output, registry),
        ...registerAfExplorer(afSession, output, { index, locations }, () => {
            void afAttributes.refresh();
        }).disposables,
        collection,
        diagnostics,
        indexer,
        // The warnings depend on the attribute snapshot and on a setting, not only on the text.
        afAttributes.onDidChange(() => {
            diagnostics.republishAll();
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('piAnalysis.af.attributeWarnings')) {
                diagnostics.republishAll();
            }
        }),
        vscode.languages.registerHoverProvider(selector, new AfAttributeHoverProvider(cache, afAttributes)),
        vscode.languages.registerCompletionItemProvider(
            selector,
            new AfAttributeCompletionProvider(cache, registry, afAttributes),
            ...AfAttributeCompletionProvider.triggerCharacters
        ),
        vscode.languages.registerHoverProvider(selector, new PiAnalysisHoverProvider(cache, registry, hoverWorkspace)),
        vscode.languages.registerCompletionItemProvider(selector, new PiAnalysisCompletionProvider(cache, registry)),
        vscode.languages.registerDocumentFormattingEditProvider(selector, formatting),
        vscode.languages.registerDocumentRangeFormattingEditProvider(selector, formatting),
        vscode.languages.registerDocumentSymbolProvider(selector, new PiAnalysisSymbolProvider(cache)),
        vscode.languages.registerDefinitionProvider(selector, new PiAnalysisDefinitionProvider(cache, index, locations)),
        vscode.languages.registerReferenceProvider(selector, new PiAnalysisReferenceProvider(cache, index, locations)),
        ...registerDependencyCommands(cache, index, locations)
    );

    void indexer.initialize();
    void afAttributes.initialize();
}

export function deactivate(): void {
    // Disposables registered in activate() are released by VS Code.
}
