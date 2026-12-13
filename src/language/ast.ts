import type { SourceRange } from './source';
import type { CommentStyle } from './token';
import type { MetadataKey } from './syntax';

/**
 * Typed AST for complete `.piafexp` documents.
 *
 * Every node carries its authoritative half-open source range. Top-level
 * document items cover the full source text without gaps, which makes
 * lossless printing a simple concatenation of item `raw` texts.
 */
export interface SourceNode {
    readonly kind: string;
    readonly range: SourceRange;
}

// ---------------------------------------------------------------------------
// Trivia
// ---------------------------------------------------------------------------

export interface WhitespaceTrivia extends SourceNode {
    readonly kind: 'WhitespaceTrivia';
    readonly raw: string;
    /** Number of line breaks contained in the whitespace. */
    readonly lineBreaks: number;
}

export interface CommentTrivia extends SourceNode {
    readonly kind: 'CommentTrivia';
    readonly raw: string;
    readonly style: CommentStyle;
    readonly closed: boolean;
    /**
     * Set when the comment shares a line with, and follows, a statement's
     * terminating semicolon (for example `x := 1;//note`).
     */
    readonly trailingOf?: Statement;
}

export interface HtmlBreakTrivia extends SourceNode {
    readonly kind: 'HtmlBreakTrivia';
    readonly raw: string;
    /** Individual `<br>` markers, in order, each with its own range. */
    readonly markers: readonly SourceRange[];
}

// ---------------------------------------------------------------------------
// Header metadata
// ---------------------------------------------------------------------------

export interface MetadataHeaderLine {
    readonly key: MetadataKey;
    /** Key text as written. */
    readonly rawKey: string;
    readonly keyRange: SourceRange;
    readonly colonRange: SourceRange;
    /** Trimmed value text; empty when the header has no value. */
    readonly value: string;
    readonly valueRange?: SourceRange;
    /** Exact text of the `// Key: value` line. */
    readonly raw: string;
    readonly range: SourceRange;
}

export interface VariableMappingEntry extends SourceNode {
    readonly kind: 'VariableMappingEntry';
    readonly variableName: string;
    readonly variableRange: SourceRange;
    readonly separatorRange?: SourceRange;
    readonly outputAttributePath: string;
    readonly outputAttributeRange: SourceRange;
    readonly semicolonRange?: SourceRange;
    /** Zero-based order of this entry within the section. */
    readonly index: number;
}

export interface VariableMappingSection extends SourceNode {
    readonly kind: 'VariableMappingSection';
    readonly header: MetadataHeaderLine;
    readonly entries: readonly VariableMappingEntry[];
    /** Ordinary comments that appear between mapping lines. */
    readonly comments: readonly CommentTrivia[];
    readonly raw: string;
}

export interface AnalysisOutputTimeSection extends SourceNode {
    readonly kind: 'AnalysisOutputTimeSection';
    readonly header: MetadataHeaderLine;
    /** May be empty: `// AnalysisOutputTime:` without a value is valid. */
    readonly value: string;
    readonly raw: string;
}

export interface TimeRuleMetadata extends SourceNode {
    readonly kind: 'TimeRuleMetadata';
    readonly header: MetadataHeaderLine;
    /** For example `Periodic` or `Natural`. Never parsed as an identifier. */
    readonly value: string;
    readonly raw: string;
}

export interface TimeRuleConfigField {
    readonly key: string;
    readonly value: string;
    readonly range: SourceRange;
}

export interface TimeRuleConfigMetadata extends SourceNode {
    readonly kind: 'TimeRuleConfigMetadata';
    readonly header: MetadataHeaderLine;
    /** Raw configuration string, preserved exactly, including `;` and `,`. */
    readonly value: string;
    /** Best-effort `key=value` view. The raw value stays authoritative. */
    readonly fields: readonly TimeRuleConfigField[];
    readonly raw: string;
}

export type MetadataSection =
    | VariableMappingSection
    | AnalysisOutputTimeSection
    | TimeRuleMetadata
    | TimeRuleConfigMetadata;

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

export type BinaryOperator =
    | 'OR'
    | 'AND'
    | '='
    | '<>'
    | '!='
    | '<'
    | '>'
    | '<='
    | '>='
    | 'IN'
    | '+'
    | '-'
    | '*'
    | '/'
    | 'MOD'
    | '^';

export type UnaryOperator = 'NOT' | '-' | '+';

export interface IfExpression extends SourceNode {
    readonly kind: 'IfExpression';
    readonly ifKeywordRange: SourceRange;
    readonly ifKeywordText: string;
    readonly condition: Expression;
    readonly thenKeywordRange?: SourceRange;
    readonly thenKeywordText?: string;
    readonly thenBranch?: Expression;
    readonly elseKeywordRange?: SourceRange;
    readonly elseKeywordText?: string;
    readonly elseBranch?: Expression;
}

export interface BinaryExpression extends SourceNode {
    readonly kind: 'BinaryExpression';
    readonly operator: BinaryOperator;
    /** Operator exactly as written (`and`, `<>`, `==`, ...). */
    readonly operatorText: string;
    readonly operatorRange: SourceRange;
    /** Set when the operator came from another language (`==`, `&&`, ...). */
    readonly invalidOperator?: boolean;
    readonly left: Expression;
    readonly right: Expression;
}

export interface UnaryExpression extends SourceNode {
    readonly kind: 'UnaryExpression';
    readonly operator: UnaryOperator;
    readonly operatorText: string;
    readonly operatorRange: SourceRange;
    readonly invalidOperator?: boolean;
    readonly operand: Expression;
}

export interface FunctionCallExpression extends SourceNode {
    readonly kind: 'FunctionCallExpression';
    readonly name: string;
    readonly nameRange: SourceRange;
    readonly openParenRange: SourceRange;
    readonly arguments: readonly Expression[];
    readonly closeParenRange?: SourceRange;
}

export interface IdentifierExpression extends SourceNode {
    readonly kind: 'IdentifierExpression';
    readonly name: string;
}

export interface SingleQuotedValue extends SourceNode {
    readonly kind: 'SingleQuotedValue';
    /** Exact source text including quotes. */
    readonly raw: string;
    /** Text between the quotes. */
    readonly value: string;
    readonly closed: boolean;
}

/**
 * A single-quoted value that is lexically certain to be an AF attribute path
 * (it contains `|` or `\`, which never occur in PI time expressions).
 * Values without those characters stay `SingleQuotedValue` and are
 * classified by the semantic layer using context.
 */
export interface AttributeReferenceExpression extends SourceNode {
    readonly kind: 'AttributeReferenceExpression';
    readonly quoted: SingleQuotedValue;
    readonly path: string;
}

export interface DoubleQuotedStringLiteral extends SourceNode {
    readonly kind: 'DoubleQuotedStringLiteral';
    readonly raw: string;
    readonly value: string;
    readonly closed: boolean;
}

export interface NumberLiteral extends SourceNode {
    readonly kind: 'NumberLiteral';
    readonly raw: string;
    readonly value: number;
}

export interface BooleanLiteral extends SourceNode {
    readonly kind: 'BooleanLiteral';
    readonly raw: string;
    readonly value: boolean;
}

export interface ParenthesizedExpression extends SourceNode {
    readonly kind: 'ParenthesizedExpression';
    readonly openParenRange: SourceRange;
    readonly expression: Expression;
    readonly closeParenRange?: SourceRange;
}

/** `(x1, y1)` pair, used by functions such as `Curve`. */
export interface TupleExpression extends SourceNode {
    readonly kind: 'TupleExpression';
    readonly openParenRange: SourceRange;
    readonly elements: readonly Expression[];
    readonly closeParenRange?: SourceRange;
}

/** Juxtaposed tuples `(x1,y1) (x2,y2)` passed as one argument. */
export interface TupleListExpression extends SourceNode {
    readonly kind: 'TupleListExpression';
    readonly tuples: readonly TupleExpression[];
}

/** Inclusive range inside an IN set: `1...10` or `1.5..10`. */
export interface RangeExpression extends SourceNode {
    readonly kind: 'RangeExpression';
    readonly low: Expression;
    readonly operatorText: string;
    readonly operatorRange: SourceRange;
    readonly high: Expression;
}

/** Right-hand side of `IN`: a parenthesized value set and/or ranges. */
export interface InSetExpression extends SourceNode {
    readonly kind: 'InSetExpression';
    readonly openParenRange: SourceRange;
    readonly elements: readonly (Expression | RangeExpression)[];
    readonly closeParenRange?: SourceRange;
}

export interface ErrorNode extends SourceNode {
    readonly kind: 'ErrorNode';
    readonly message: string;
    /** Raw source text covered by the error, if any. */
    readonly raw: string;
    /** Partial nodes recovered inside the error region. */
    readonly children: readonly Expression[];
}

export type Expression =
    | IfExpression
    | BinaryExpression
    | UnaryExpression
    | FunctionCallExpression
    | IdentifierExpression
    | SingleQuotedValue
    | AttributeReferenceExpression
    | DoubleQuotedStringLiteral
    | NumberLiteral
    | BooleanLiteral
    | ParenthesizedExpression
    | TupleExpression
    | TupleListExpression
    | InSetExpression
    | RangeExpression
    | ErrorNode;

// ---------------------------------------------------------------------------
// Statements and document
// ---------------------------------------------------------------------------

interface StatementBase extends SourceNode {
    readonly expression?: Expression;
    readonly semicolonRange?: SourceRange;
    /** Exact statement text, from first token through the semicolon. */
    readonly raw: string;
    /** Zero-based order among statements of the document. */
    readonly index: number;
    /** Comments or `<br>` markers inside the statement (not after `;`). */
    readonly hasInteriorTrivia: boolean;
    readonly hasSyntaxErrors: boolean;
    /** Tokens skipped while synchronising after an error. */
    readonly recovered?: ErrorNode;
}

export interface AssignmentStatement extends StatementBase {
    readonly kind: 'AssignmentStatement';
    readonly name: string;
    readonly nameRange: SourceRange;
    readonly operatorRange: SourceRange;
}

export interface ExpressionStatement extends StatementBase {
    readonly kind: 'ExpressionStatement';
}

export type Statement = AssignmentStatement | ExpressionStatement;

export type DocumentItem =
    | MetadataSection
    | WhitespaceTrivia
    | CommentTrivia
    | HtmlBreakTrivia
    | Statement
    | ErrorNode;

export interface AnalysisDocument extends SourceNode {
    readonly kind: 'AnalysisDocument';
    /** Items in source order, covering the whole document without gaps. */
    readonly items: readonly DocumentItem[];
    readonly sections: readonly MetadataSection[];
    readonly statements: readonly Statement[];
    readonly comments: readonly CommentTrivia[];
    readonly htmlBreaks: readonly HtmlBreakTrivia[];
}

export type AstNode =
    | AnalysisDocument
    | DocumentItem
    | VariableMappingEntry
    | Expression;
