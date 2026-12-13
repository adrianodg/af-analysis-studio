import type { ArgumentRole } from '../metadata/functionMetadata';

/**
 * Semantic classification of single-quoted values. Lexically, `'att1'` and
 * `'*-24h'` are the same token kind; only context tells whether a value is an
 * AF attribute reference or a PI time expression.
 */
export type SingleQuotedKind = 'attribute' | 'time' | 'ambiguous';

export type ResolutionStatus =
    /** Absolute path (`\\Server\Database\Element|Attribute`). */
    | 'resolved'
    /** Relative to the analysis target element, possibly using substitution parameters. */
    | 'relative'
    /** Could be a time expression or an attribute. Never merged into the dependency graph. */
    | 'ambiguous'
    /** An attribute reference that cannot be interpreted (empty, unclosed). */
    | 'unresolved';

export type ClassificationReason =
    /** The value contains `|` or `\`, which never occur in PI time syntax. */
    | 'pathSyntax'
    /** The enclosing function's documented argument role decided. */
    | 'argumentRole'
    /** The value's own syntax decided (`'*-1h'`, `'01-Jan-2024'`). */
    | 'timeSyntax'
    /** No contextual evidence; single-quoted values default to attributes. */
    | 'defaultAttribute';

export interface SingleQuotedClassification {
    readonly kind: SingleQuotedKind;
    readonly reason: ClassificationReason;
}

export interface AttributePath {
    /** Path as written between the quotes. */
    readonly raw: string;
    /** Case-insensitive, whitespace-trimmed identity form. */
    readonly normalized: string;
    readonly isAbsolute: boolean;
    readonly server?: string;
    readonly database?: string;
    /** Element part before the first `|` (empty for the analysis' own element). */
    readonly elementPath: string;
    /** Attribute part after the first `|`, or the whole value when there is none. */
    readonly attributePath: string;
    /** `%Element%`-style substitution parameters are present. */
    readonly hasSubstitution: boolean;
    /** The path navigates to a parent element (`..\`). */
    readonly parentRelative: boolean;
}

const UNIT = String.raw`(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|week|weeks|mo|mon|month|months|y|yr|yrs|year|years)`;
const OFFSET = String.raw`[+-]\s*\d+(?:\.\d+)?\s*${UNIT}`;
const BASE_WORD = String.raw`(?:t|y|today|yesterday|now|sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)`;

const STAR_OR_OFFSET = new RegExp(String.raw`^\s*(?:\*|_)?\s*(?:${OFFSET}\s*)+$|^\s*\*\s*$`, 'i');
const WORD_WITH_OFFSET = new RegExp(String.raw`^\s*${BASE_WORD}\s*(?:${OFFSET}\s*)+$`, 'i');
const BARE_WORD = new RegExp(String.raw`^\s*${BASE_WORD}\s*$`, 'i');
const ABSOLUTE_DATE = /^\s*(?:\d{1,4}[-/.][A-Za-z0-9]{1,9}[-/.]\d{1,4}|\d{4}-\d{2}-\d{2}T?)(?:[\sT]+\d{1,2}(?::\d{2}){0,2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?\s*$/i;
const TIME_OF_DAY = /^\s*\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*$/;

export type TimeLikeness = 'strong' | 'weak' | 'none';

/**
 * Lexical PI time detection.
 * - strong: unmistakably a time (`*`, `*-24h`, `-1h`, `t+8h`, `01-Jan-2024`)
 * - weak: a bare time word that may also be an attribute name (`t`, `Mon`)
 */
export function timeLikeness(value: string): TimeLikeness {
    if (value.includes('|') || value.includes('\\')) {
        return 'none';
    }

    if (STAR_OR_OFFSET.test(value) || WORD_WITH_OFFSET.test(value) || ABSOLUTE_DATE.test(value) || TIME_OF_DAY.test(value)) {
        return 'strong';
    }

    if (BARE_WORD.test(value)) {
        return 'weak';
    }

    return 'none';
}

export function classifySingleQuoted(value: string, role: ArgumentRole | undefined): SingleQuotedClassification {
    if (value.includes('|') || value.includes('\\')) {
        return { kind: 'attribute', reason: 'pathSyntax' };
    }

    const likeness = timeLikeness(value);

    if (role === 'attribute') {
        return { kind: 'attribute', reason: 'argumentRole' };
    }

    if (role === 'time' || role === 'interval') {
        // Time slots also accept attributes that hold a timestamp.
        return likeness === 'none' && !/^\s*\d/.test(value)
            ? { kind: 'ambiguous', reason: 'argumentRole' }
            : { kind: 'time', reason: 'argumentRole' };
    }

    if (likeness === 'strong') {
        return { kind: 'time', reason: 'timeSyntax' };
    }

    if (likeness === 'weak') {
        return { kind: 'ambiguous', reason: 'timeSyntax' };
    }

    return { kind: 'attribute', reason: 'defaultAttribute' };
}

export function parseAttributePath(raw: string): AttributePath {
    const trimmed = raw.trim();
    const isAbsolute = trimmed.startsWith('\\\\');
    const pipe = trimmed.indexOf('|');
    const elementPath = pipe === -1 ? (trimmed.includes('\\') ? trimmed : '') : trimmed.slice(0, pipe);
    const attributePath = pipe === -1 ? (trimmed.includes('\\') ? '' : trimmed) : trimmed.slice(pipe + 1);
    let server: string | undefined;
    let database: string | undefined;

    if (isAbsolute) {
        const segments = trimmed.slice(2).split('|')[0]?.split('\\') ?? [];

        server = segments[0];
        database = segments[1];
    }

    return {
        raw,
        normalized: normalizeAttributePath(trimmed),
        isAbsolute,
        ...(server !== undefined ? { server } : {}),
        ...(database !== undefined ? { database } : {}),
        elementPath,
        attributePath,
        hasSubstitution: /%[^%]+%/.test(trimmed),
        parentRelative: /(^|\\)\.\.(\\|$)/.test(trimmed)
    };
}

/** AF names are case-insensitive; separators and inner text are kept. */
export function normalizeAttributePath(path: string): string {
    return path
        .trim()
        .split('|')
        .map((segment) => segment.trim())
        .join('|')
        .toLowerCase();
}

export function attributeStatus(path: AttributePath, closed: boolean): ResolutionStatus {
    if (!closed || path.normalized === '' || path.normalized.endsWith('|')) {
        return 'unresolved';
    }

    return path.isAbsolute && !path.hasSubstitution ? 'resolved' : 'relative';
}
