import * as vscode from 'vscode';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import { completionsAt } from '../services/completion';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { toInput, toOffset, toVsRange } from './convert';

export class PiAnalysisCompletionProvider implements vscode.CompletionItemProvider {
    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly registry: FunctionRegistry
    ) {}

    public provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
        const analysis = this.cache.get(toInput(document));
        const result = completionsAt(analysis, toOffset(analysis, position), this.registry);

        if (!result) {
            return undefined;
        }

        const range = {
            inserting: toVsRange(analysis.lineMap, result.prefixRange),
            replacing: toVsRange(analysis.lineMap, result.wordRange)
        };

        return result.entries.map((entry) => {
            const item = new vscode.CompletionItem(
                entry.label,
                entry.kind === 'function' ? vscode.CompletionItemKind.Function : vscode.CompletionItemKind.Variable
            );

            item.insertText =
                entry.caretOffset === undefined
                    ? entry.insertText
                    : new vscode.SnippetString()
                        .appendText(entry.insertText.slice(0, entry.caretOffset))
                        .appendTabstop(0)
                        .appendText(entry.insertText.slice(entry.caretOffset));
            item.filterText = entry.label;
            item.detail = entry.detail;
            item.range = range;
            // Document variables rank above functions when both match equally well.
            item.sortText = `${entry.kind === 'variable' ? '0' : '1'}${entry.label.toLowerCase()}`;

            if (entry.documentation) {
                const markdown = new vscode.MarkdownString(entry.documentation);

                markdown.isTrusted = false;
                markdown.supportHtml = false;
                item.documentation = markdown;
            }

            return item;
        });
    }
}
