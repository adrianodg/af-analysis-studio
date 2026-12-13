/**
 * Language-level constants shared by tokenizer, parser, semantics, formatter
 * and editor providers. This is the single source of truth for keywords.
 */

export const KEYWORDS = ['IF', 'THEN', 'ELSE', 'AND', 'OR', 'NOT', 'IN'] as const;

export type Keyword = (typeof KEYWORDS)[number];

const KEYWORD_SET: ReadonlySet<string> = new Set(KEYWORDS);

/** Case-insensitive keyword lookup. Returns the canonical upper-case keyword. */
export function toKeyword(text: string): Keyword | undefined {
    const upper = text.toUpperCase();

    return KEYWORD_SET.has(upper) ? (upper as Keyword) : undefined;
}

export function isKeyword(text: string): boolean {
    return toKeyword(text) !== undefined;
}

/**
 * `Mod` is documented as an infix operator (`x Mod y`). It is not reserved:
 * the parser treats the identifier `Mod` as an operator only in infix position.
 */
export const CONTEXTUAL_INFIX_OPERATORS = ['MOD'] as const;

export function isModOperatorName(text: string): boolean {
    return text.toUpperCase() === 'MOD';
}

/** Header keys written by the AF SDK exporter, in canonical order. */
export const METADATA_KEYS = [
    'AnalysisRuleVariableMapping',
    'AnalysisOutputTime',
    'TimeRule',
    'TimeRuleConfigString'
] as const;

export type MetadataKey = (typeof METADATA_KEYS)[number];

export function toMetadataKey(text: string): MetadataKey | undefined {
    const lower = text.toLowerCase();

    return METADATA_KEYS.find((key) => key.toLowerCase() === lower);
}

export function metadataKeyOrder(key: MetadataKey): number {
    return METADATA_KEYS.indexOf(key);
}

/** Functions whose semantics must be distinguished and which require `()`. */
export const PARENTHESIZED_ONLY_FUNCTIONS = ['Exit', 'NoOutput'] as const;

export function parenthesizedOnlyFunction(name: string): string | undefined {
    const lower = name.toLowerCase();

    return PARENTHESIZED_ONLY_FUNCTIONS.find((fn) => fn.toLowerCase() === lower);
}

/** Boolean literal spellings. PI AF accepts them case-insensitively. */
export function toBooleanLiteral(text: string): boolean | undefined {
    const lower = text.toLowerCase();

    if (lower === 'true') {
        return true;
    }

    if (lower === 'false') {
        return false;
    }

    return undefined;
}

/**
 * Operators users frequently type from other languages, with the intended
 * PI AF operator used for parser recovery and the diagnostic message.
 */
export interface InvalidOperatorInfo {
    readonly text: string;
    readonly intended: string;
    readonly message: string;
}

export const INVALID_OPERATORS: readonly InvalidOperatorInfo[] = [
    { text: '===', intended: '=', message: 'Invalid PI Analysis operator "===". Use "=" for equality.' },
    { text: '!==', intended: '<>', message: 'Invalid PI Analysis operator "!==". Use "<>" for not equal.' },
    { text: '==', intended: '=', message: 'Invalid PI Analysis operator "==". Use "=" for equality.' },
    { text: '&&', intended: 'AND', message: 'Invalid PI Analysis operator "&&". Use "AND" instead.' },
    { text: '||', intended: 'OR', message: 'Invalid PI Analysis operator "||". Use "OR" instead.' },
    { text: '=>', intended: '>=', message: 'Invalid PI Analysis operator "=>". Use ">=" if you meant greater than or equal.' },
    { text: '=<', intended: '<=', message: 'Invalid PI Analysis operator "=<". Use "<=" if you meant less than or equal.' },
    { text: '&', intended: 'AND', message: 'Invalid PI Analysis operator "&". Use "AND" instead.' },
    { text: '|', intended: 'OR', message: 'Invalid PI Analysis operator "|". Use "OR" instead.' },
    { text: '!', intended: 'NOT', message: 'Invalid PI Analysis operator "!". Use "NOT" instead.' }
];

export function invalidOperatorInfo(text: string): InvalidOperatorInfo | undefined {
    return INVALID_OPERATORS.find((info) => info.text === text);
}

export const BANG_EQUALS_MESSAGE = 'Operator "!=" is accepted, but "<>" is the documented PI Analysis not-equal operator.';
