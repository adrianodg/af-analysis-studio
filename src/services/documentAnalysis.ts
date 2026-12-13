import type { AnalysisDocument } from '../language/ast';
import type { AnalysisDiagnostic } from '../language/diagnostics';
import { parseDocument } from '../language/parser';
import { LineMap, detectLineEnding } from '../language/source';
import type { LineEnding } from '../language/source';
import type { Token } from '../language/token';
import { tokenize } from '../language/tokenizer';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import { extractDependencies } from '../semantics/dependencies';
import type { DocumentDependencies } from '../semantics/dependencies';
import type { MappingAnalysis } from '../semantics/mappings';
import { buildSymbolTable } from '../semantics/symbols';
import type { SymbolTable } from '../semantics/symbols';
import { validateSemantics } from '../semantics/validation';

export interface DocumentInput {
    readonly uri: string;
    readonly version: number;
    readonly text: string;
}

/**
 * Everything derived from one document version. Computed once and shared by
 * diagnostics, formatting, hover, navigation, tree views and the workspace
 * index.
 */
export interface DocumentAnalysis {
    readonly uri: string;
    readonly version: number;
    readonly text: string;
    readonly lineMap: LineMap;
    readonly lineEnding: LineEnding;
    readonly tokens: readonly Token[];
    readonly document: AnalysisDocument;
    readonly syntaxDiagnostics: readonly AnalysisDiagnostic[];
    readonly semanticDiagnostics: readonly AnalysisDiagnostic[];
    readonly symbols: SymbolTable;
    readonly mappings: MappingAnalysis;
    readonly dependencies: DocumentDependencies;
}

export function analyzeDocument(input: DocumentInput, registry: FunctionRegistry): DocumentAnalysis {
    const tokens = tokenize(input.text);
    const parsed = parseDocument(input.text, tokens);
    const symbols = buildSymbolTable(parsed.document, registry);
    const semanticDiagnostics = validateSemantics(parsed.document, symbols, { reportUndefinedFunctions: registry.size > 0 });

    return {
        uri: input.uri,
        version: input.version,
        text: input.text,
        lineMap: new LineMap(input.text),
        lineEnding: detectLineEnding(input.text),
        tokens,
        document: parsed.document,
        syntaxDiagnostics: parsed.diagnostics,
        semanticDiagnostics,
        symbols,
        mappings: symbols.mappings,
        dependencies: extractDependencies(symbols)
    };
}

export function allDiagnostics(analysis: DocumentAnalysis): AnalysisDiagnostic[] {
    return [...analysis.syntaxDiagnostics, ...analysis.semanticDiagnostics];
}
