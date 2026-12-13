import type { SourceRange } from './source';
import type { Keyword, MetadataKey } from './syntax';

export type TriviaKind =
    | 'Whitespace'
    | 'Newline'
    | 'LineComment'
    | 'BlockComment'
    | 'HtmlBreak';

export type MetadataTokenKind =
    /** The `//` that introduces a recognised header line. */
    | 'MetadataPrefix'
    | 'MetadataKey'
    | 'MetadataColon'
    /** Raw value after the colon, preserved exactly (may contain `;`). */
    | 'MetadataValue'
    | 'MappingVariable'
    /** The `||` separator inside the variable mapping section. */
    | 'MappingSeparator'
    | 'MappingOutputPath'
    | 'MappingTerminator';

export type OperatorKind =
    | 'Assign'
    | 'Equals'
    | 'NotEquals'
    | 'BangEquals'
    | 'Less'
    | 'Greater'
    | 'LessEqual'
    | 'GreaterEqual'
    | 'Plus'
    | 'Minus'
    | 'Star'
    | 'Slash'
    | 'Caret'
    | 'Range'
    /** Operators from other languages, kept for recovery and diagnostics. */
    | 'InvalidOperator';

export type TokenKind =
    | TriviaKind
    | MetadataTokenKind
    | OperatorKind
    | 'Identifier'
    | 'Keyword'
    | 'Number'
    | 'SingleQuoted'
    | 'DoubleQuoted'
    | 'LeftParen'
    | 'RightParen'
    | 'Comma'
    | 'Semicolon'
    | 'Unknown'
    | 'EndOfFile';

export type CommentStyle = 'line' | 'underscoreBlock' | 'starBlock';

export interface Token {
    readonly kind: TokenKind;
    readonly range: SourceRange;
    /** Exact source text of the token. */
    readonly text: string;
    /** Strings and block comments: whether the closing delimiter was found. */
    readonly closed?: boolean;
    readonly commentStyle?: CommentStyle;
    /** Canonical upper-case keyword for `Keyword` tokens. */
    readonly keyword?: Keyword;
    /** Canonical metadata key for `MetadataKey` tokens. */
    readonly metadataKey?: MetadataKey;
}

const TRIVIA_KINDS: ReadonlySet<TokenKind> = new Set<TokenKind>([
    'Whitespace',
    'Newline',
    'LineComment',
    'BlockComment',
    'HtmlBreak'
]);

const METADATA_KINDS: ReadonlySet<TokenKind> = new Set<TokenKind>([
    'MetadataPrefix',
    'MetadataKey',
    'MetadataColon',
    'MetadataValue',
    'MappingVariable',
    'MappingSeparator',
    'MappingOutputPath',
    'MappingTerminator'
]);

export function isTrivia(token: Token): boolean {
    return TRIVIA_KINDS.has(token.kind);
}

export function isComment(token: Token): boolean {
    return token.kind === 'LineComment' || token.kind === 'BlockComment';
}

export function isMetadataToken(token: Token): boolean {
    return METADATA_KINDS.has(token.kind);
}
