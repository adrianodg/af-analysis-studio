import type { SourceRange } from './source';

export type DiagnosticSeverity = 'error' | 'warning' | 'information' | 'hint';

export type DiagnosticSource =
    | 'syntax'
    | 'semantic'
    /** Checked against data read from the PI AF server, not derived from the document alone. */
    | 'af';

export interface RelatedInformation {
    readonly range: SourceRange;
    readonly message: string;
}

/** Editor-independent diagnostic produced by the language core. */
export interface AnalysisDiagnostic {
    readonly range: SourceRange;
    readonly severity: DiagnosticSeverity;
    /** Stable machine-readable code, for example `missing-semicolon`. */
    readonly code: string;
    readonly message: string;
    readonly source: DiagnosticSource;
    readonly related?: readonly RelatedInformation[];
}

export function syntaxError(range: SourceRange, code: string, message: string): AnalysisDiagnostic {
    return { range, severity: 'error', code, message, source: 'syntax' };
}

export function syntaxWarning(range: SourceRange, code: string, message: string): AnalysisDiagnostic {
    return { range, severity: 'warning', code, message, source: 'syntax' };
}
