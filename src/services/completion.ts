import type { SourceRange } from '../language/source';
import { createRange } from '../language/source';
import type { Token } from '../language/token';
import type { FunctionInfo, FunctionRegistry } from '../metadata/functionRegistry';
import type { DocumentAnalysis } from './documentAnalysis';
import { functionDocumentationMarkdown } from './hoverContent';

export interface CompletionEntry {
    readonly label: string;
    readonly kind: 'function' | 'variable';
    /** Plain text to insert. Functions carry both parentheses unless the call already has them. */
    readonly insertText: string;
    /**
     * Where the cursor lands, as an offset into `insertText`, when that is not
     * its end: between the parentheses of a function that takes arguments.
     */
    readonly caretOffset?: number;
    /** One-line summary shown beside the label. */
    readonly detail: string;
    /** Markdown text. Untrusted; renderers must not enable command links. */
    readonly documentation?: string;
}

export interface CompletionResult {
    /** The identifier text before the cursor. An accepted entry always replaces it. */
    readonly prefixRange: SourceRange;
    /** The whole identifier under the cursor, for editors set to overwrite the rest of the word. */
    readonly wordRange: SourceRange;
    readonly entries: readonly CompletionEntry[];
}

const WORD_CHARACTER = /[A-Za-z0-9_]/;

/** Token kinds whose text is inactive or is not expression code. */
const INERT_KINDS: ReadonlySet<Token['kind']> = new Set<Token['kind']>([
    'LineComment',
    'BlockComment',
    'SingleQuoted',
    'DoubleQuoted',
    'MetadataPrefix',
    'MetadataKey',
    'MetadataColon',
    'MetadataValue',
    'MappingVariable',
    'MappingSeparator',
    'MappingOutputPath',
    'MappingTerminator'
]);

/**
 * Whether the cursor sits inside a comment, a quoted value or a header line.
 * A cursor right after a closed string or block comment is outside it; a line
 * comment, a header line and an unclosed token extend up to their end.
 */
function isInertPosition(tokens: readonly Token[], offset: number): boolean {
    for (const token of tokens) {
        if (token.range.start >= offset) {
            break;
        }

        if (!INERT_KINDS.has(token.kind) || offset > token.range.end) {
            continue;
        }

        const closedDelimited = (token.kind === 'BlockComment' || token.kind === 'SingleQuoted' || token.kind === 'DoubleQuoted') && token.closed !== false;

        if (offset < token.range.end || !closedDelimited) {
            return true;
        }
    }

    return false;
}

/** Functions documented as `Name()` take no arguments, so the cursor goes after the call, not inside it. */
function takesNoArguments(info: FunctionInfo): boolean {
    const syntax = info.documentation?.syntax ?? '';

    return /^[A-Za-z_][A-Za-z0-9_]*\s*\(\s*\)$/.test(syntax);
}

function functionEntry(info: FunctionInfo): CompletionEntry {
    const documentation = info.documentation;
    const detail = documentation?.syntax || `${info.name}()`;

    return {
        label: info.name,
        kind: 'function',
        insertText: `${info.name}()`,
        ...(takesNoArguments(info) ? {} : { caretOffset: info.name.length + 1 }),
        detail,
        ...(documentation ? { documentation: functionDocumentationMarkdown(documentation, 'function') } : {})
    };
}

/** The entry without parentheses, for a name that is already followed by `(`. */
function nameOnly(entry: CompletionEntry): CompletionEntry {
    return {
        label: entry.label,
        kind: entry.kind,
        insertText: entry.label,
        detail: entry.detail,
        ...(entry.documentation === undefined ? {} : { documentation: entry.documentation })
    };
}

const functionEntryCache = new WeakMap<FunctionRegistry, readonly CompletionEntry[]>();

/** One entry per registered function. Keywords and operators are not functions and are never listed. */
export function functionCompletions(registry: FunctionRegistry): readonly CompletionEntry[] {
    let entries = functionEntryCache.get(registry);

    if (!entries) {
        entries = registry
            .functionNames()
            .map((name) => registry.get(name))
            .filter((info): info is FunctionInfo => info !== undefined)
            .map(functionEntry);
        functionEntryCache.set(registry, entries);
    }

    return entries;
}

/** Variables assigned by statements that end before the cursor: PI AF rows can only read earlier rows. */
function variableCompletions(analysis: DocumentAnalysis, wordStart: number): CompletionEntry[] {
    const seen = new Set<string>();
    const entries: CompletionEntry[] = [];

    for (const symbol of analysis.symbols.assignments) {
        if (symbol.statement.range.end > wordStart || seen.has(symbol.key)) {
            continue;
        }

        seen.add(symbol.key);

        const mapped = symbol.mappings.map((mapping) => mapping.outputAttributePath).join(', ');

        entries.push({
            label: symbol.name,
            kind: 'variable',
            insertText: symbol.name,
            detail: mapped ? `Variable mapped to ${mapped}` : 'Intermediate variable'
        });
    }

    return entries;
}

/**
 * Completion candidates at an offset. Filtering against the typed prefix is
 * left to the editor, which matches case-insensitively and fuzzily.
 */
export function completionsAt(analysis: DocumentAnalysis, offset: number, registry: FunctionRegistry): CompletionResult | undefined {
    const { text } = analysis;

    if (offset < 0 || offset > text.length || isInertPosition(analysis.tokens, offset)) {
        return undefined;
    }

    let start = offset;
    let end = offset;

    while (start > 0 && WORD_CHARACTER.test(text.charAt(start - 1))) {
        start -= 1;
    }

    while (end < text.length && WORD_CHARACTER.test(text.charAt(end))) {
        end += 1;
    }

    // `12`, `1e5` and the fraction of `2.5` are numbers, not the start of a name.
    if (/[0-9]/.test(text.charAt(start)) || (start > 0 && text.charAt(start - 1) === '.')) {
        return undefined;
    }

    // When the word is already followed by `(`, renaming the call must not add a second one.
    const alreadyCalled = /^[ \t]*\(/.test(text.slice(end));
    const functions = alreadyCalled
        ? functionCompletions(registry).map(nameOnly)
        : functionCompletions(registry);

    return {
        prefixRange: createRange(start, offset),
        wordRange: createRange(start, end),
        entries: [...variableCompletions(analysis, start), ...functions]
    };
}
