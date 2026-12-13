import * as vscode from 'vscode';
import { formatParsed, formatRanges } from '../formatter/formatter';
import type { FormatterOptions } from '../formatter/formatter';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { toInput, toOffset, toVsRange } from './convert';

export function readFormatterOptions(): FormatterOptions {
    const config = vscode.workspace.getConfiguration('piAnalysis');

    return {
        maxLineLength: config.get<number>('formatter.maxLineLength', 100),
        indentSize: config.get<number>('formatter.indentSize', 4),
        normalizeHtmlBreaks: config.get<boolean>('formatter.normalizeHtmlBreaks', false)
    };
}

function parsedOf(analysis: DocumentAnalysis): Parameters<typeof formatParsed>[0] {
    return { text: analysis.text, tokens: analysis.tokens, document: analysis.document, diagnostics: analysis.syntaxDiagnostics };
}

/**
 * Full-document formatting, and "Format Selection" for the selected lines
 * only (also used by format on paste and "format modified lines"), from the
 * cached AST.
 */
export class PiAnalysisFormattingProvider
    implements vscode.DocumentFormattingEditProvider, vscode.DocumentRangeFormattingEditProvider
{
    public constructor(private readonly cache: DocumentAnalysisCache) {}

    public provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
        const analysis = this.cache.get(toInput(document));
        const result = formatParsed(parsedOf(analysis), readFormatterOptions());

        if (!result.changed) {
            return [];
        }

        const end = document.positionAt(analysis.text.length);

        return [vscode.TextEdit.replace(new vscode.Range(new vscode.Position(0, 0), end), result.text)];
    }

    public provideDocumentRangeFormattingEdits(document: vscode.TextDocument, range: vscode.Range): vscode.TextEdit[] {
        return this.rangeEdits(document, [range]);
    }

    public provideDocumentRangesFormattingEdits(document: vscode.TextDocument, ranges: vscode.Range[]): vscode.TextEdit[] {
        return this.rangeEdits(document, ranges);
    }

    private rangeEdits(document: vscode.TextDocument, ranges: readonly vscode.Range[]): vscode.TextEdit[] {
        const analysis = this.cache.get(toInput(document));
        const result = formatRanges(
            parsedOf(analysis),
            ranges.map((range) => ({ start: toOffset(analysis, range.start), end: toOffset(analysis, range.end) })),
            readFormatterOptions()
        );

        return result.edits.map((edit) => vscode.TextEdit.replace(toVsRange(analysis.lineMap, edit.range), edit.newText));
    }
}
