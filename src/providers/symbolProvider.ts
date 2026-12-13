import * as vscode from 'vscode';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { toInput, toVsRange } from './convert';

/** Outline: header sections with mappings, then assignments in order. */
export class PiAnalysisSymbolProvider implements vscode.DocumentSymbolProvider {
    public constructor(private readonly cache: DocumentAnalysisCache) {}

    public provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
        const analysis = this.cache.get(toInput(document));
        const { lineMap } = analysis;
        const result: vscode.DocumentSymbol[] = [];

        for (const section of analysis.document.sections) {
            const symbol = new vscode.DocumentSymbol(
                section.header.key,
                section.header.value,
                vscode.SymbolKind.Namespace,
                toVsRange(lineMap, section.range),
                toVsRange(lineMap, section.header.keyRange)
            );

            if (section.kind === 'VariableMappingSection') {
                symbol.children = section.entries.map(
                    (entry) =>
                        new vscode.DocumentSymbol(
                            entry.variableName || '(missing variable)',
                            entry.outputAttributePath,
                            vscode.SymbolKind.Field,
                            toVsRange(lineMap, entry.range),
                            toVsRange(lineMap, entry.variableRange)
                        )
                );
            }

            result.push(symbol);
        }

        for (const assignment of analysis.symbols.assignments) {
            result.push(
                new vscode.DocumentSymbol(
                    assignment.name,
                    assignment.role === 'mappedOutput' ? `→ ${assignment.mappings.map((m) => m.outputAttributePath).join(', ')}` : 'intermediate',
                    assignment.role === 'mappedOutput' ? vscode.SymbolKind.Property : vscode.SymbolKind.Variable,
                    toVsRange(lineMap, assignment.statement.range),
                    toVsRange(lineMap, assignment.nameRange)
                )
            );
        }

        return result;
    }
}
