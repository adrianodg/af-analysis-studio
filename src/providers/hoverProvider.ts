import * as vscode from 'vscode';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { hoverAt } from '../services/hoverContent';
import type { HoverWorkspaceInfo } from '../services/hoverContent';
import { toInput, toOffset, toVsRange } from './convert';

export class PiAnalysisHoverProvider implements vscode.HoverProvider {
    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly registry: FunctionRegistry,
        private readonly workspace?: HoverWorkspaceInfo
    ) {}

    public provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
        const analysis = this.cache.get(toInput(document));
        const content = hoverAt(analysis, toOffset(analysis, position), this.registry, this.workspace);

        if (!content) {
            return undefined;
        }

        const markdown = new vscode.MarkdownString(content.markdown);

        markdown.isTrusted = false;
        markdown.supportHtml = false;

        return new vscode.Hover(markdown, toVsRange(analysis.lineMap, content.range));
    }
}
