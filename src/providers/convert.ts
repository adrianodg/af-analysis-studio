import * as vscode from 'vscode';
import type { AnalysisDiagnostic, DiagnosticSeverity } from '../language/diagnostics';
import type { LineMap, SourceRange } from '../language/source';
import type { DocumentAnalysis, DocumentInput } from '../services/documentAnalysis';

export const LANGUAGE_ID = 'pi-analysis';

export function toInput(document: vscode.TextDocument): DocumentInput {
    return { uri: document.uri.toString(), version: document.version, text: document.getText() };
}

export function toVsRange(lineMap: LineMap, range: SourceRange): vscode.Range {
    const start = lineMap.positionAt(range.start);
    const end = lineMap.positionAt(range.end);

    return new vscode.Range(start.line, start.character, end.line, end.character);
}

export function toOffset(analysis: DocumentAnalysis, position: vscode.Position): number {
    return analysis.lineMap.offsetAt({ line: position.line, character: position.character });
}

function toVsSeverity(severity: DiagnosticSeverity): vscode.DiagnosticSeverity {
    switch (severity) {
        case 'error':
            return vscode.DiagnosticSeverity.Error;
        case 'warning':
            return vscode.DiagnosticSeverity.Warning;
        case 'information':
            return vscode.DiagnosticSeverity.Information;
        case 'hint':
            return vscode.DiagnosticSeverity.Hint;
    }
}

export function toVsDiagnostic(analysis: DocumentAnalysis, uri: vscode.Uri, diagnostic: AnalysisDiagnostic): vscode.Diagnostic {
    const result = new vscode.Diagnostic(toVsRange(analysis.lineMap, diagnostic.range), diagnostic.message, toVsSeverity(diagnostic.severity));

    result.source = 'pi-analysis';
    result.code = diagnostic.code;

    if (diagnostic.related && diagnostic.related.length > 0) {
        result.relatedInformation = diagnostic.related.map(
            (related) => new vscode.DiagnosticRelatedInformation(new vscode.Location(uri, toVsRange(analysis.lineMap, related.range)), related.message)
        );
    }

    return result;
}

/** Scheme of the read-only documents that show the server version of an analysis in a diff. */
export const SERVER_SCHEME = 'piaf-server';

/** An editable analysis document. Server versions shown in a diff are not analysed or indexed. */
export function isPiAnalysisDocument(document: vscode.TextDocument): boolean {
    return document.languageId === LANGUAGE_ID && document.uri.scheme !== SERVER_SCHEME;
}
