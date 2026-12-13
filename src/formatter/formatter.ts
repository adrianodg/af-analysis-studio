import type { DocumentItem, HtmlBreakTrivia, Statement, WhitespaceTrivia } from '../language/ast';
import type { ParseResult } from '../language/parser';
import { parseDocument } from '../language/parser';
import { detectLineEnding, LineMap } from '../language/source';
import type { LineEnding, SourceRange } from '../language/source';
import { printDoc } from './doc';
import { printStatementDoc } from './printer';

export interface FormatterOptions {
    /** Maximum line width before groups break. Default 100. */
    readonly maxLineLength?: number;
    /** Spaces per continuation indent. Default 4. */
    readonly indentSize?: number;
    /**
     * Collapse repeated `<br>` markers into one. Default false, because the
     * markers are part of the PI Builder-compatible export.
     */
    readonly normalizeHtmlBreaks?: boolean;
    /**
     * Normalise every line break to this ending. By default existing line
     * breaks are kept exactly and new ones use the document's dominant ending.
     */
    readonly lineEnding?: LineEnding;
}

export interface FormatResult {
    readonly text: string;
    readonly changed: boolean;
    /** Set when formatting was skipped to avoid destroying broken input. */
    readonly skippedReason?: string;
}

const DEFAULT_WIDTH = 100;
const DEFAULT_INDENT = 4;

/**
 * Formats a complete document from its AST.
 *
 * Preserved exactly: metadata header lines, mapping variables and output
 * paths, TimeRuleConfigString, comments, `<br>` markers (unless explicitly
 * normalised), blank lines, statement order, semicolons and every literal,
 * identifier and keyword spelling. Statements that contain comments, `<br>`
 * markers or syntax errors are kept verbatim.
 */
export function formatParsed(parsed: ParseResult, options: FormatterOptions = {}): FormatResult {
    const { text, document } = parsed;

    if (isSeverelyBroken(parsed)) {
        return { text, changed: false, skippedReason: SEVERE_REASON };
    }

    const itemOptions = resolveOptions(text, options);
    const output: string[] = [];
    const items = document.items;

    items.forEach((item, index) => {
        output.push(formatItem(item, index, items, itemOptions));
    });

    // Existing line breaks keep their exact characters (real exports mix CRLF
    // and LF); an explicit lineEnding option normalises all of them.
    const joined = output.join('');
    const formatted = options.lineEnding ? joined.replace(/\r\n|\r|\n/g, options.lineEnding) : joined;

    return { text: formatted, changed: formatted !== text };
}

export function formatDocument(text: string, options: FormatterOptions = {}): string {
    return formatParsed(parseDocument(text), options).text;
}

/** A replacement of `range` in the original text by `newText`. */
export interface FormatEdit {
    readonly range: SourceRange;
    readonly newText: string;
}

export interface RangeFormatResult {
    /** Disjoint edits in document order; empty when nothing changes. */
    readonly edits: readonly FormatEdit[];
    readonly skippedReason?: string;
}

/**
 * Formats only the lines touched by `ranges` ("Format Selection").
 *
 * Each range is widened to whole lines. A statement that starts or ends on a
 * selected line is formatted as a whole, because half a statement cannot be
 * laid out; everything else outside the selected lines is left untouched.
 * Inside the selection the result is exactly what full-document formatting
 * produces, so selecting everything equals formatting the document.
 */
export function formatRanges(parsed: ParseResult, ranges: readonly SourceRange[], options: FormatterOptions = {}): RangeFormatResult {
    const { text, document } = parsed;

    if (isSeverelyBroken(parsed)) {
        return { edits: [], skippedReason: SEVERE_REASON };
    }

    const lineMap = new LineMap(text);
    const selected = unionRanges(ranges.map((range) => wholeLines(lineMap, text.length, range)));
    const itemOptions = resolveOptions(text, options);
    const items = document.items;
    const edits: FormatEdit[] = [];

    items.forEach((item, index) => {
        const overlaps = selected.filter((range) => overlapsRange(item.range, range));

        if (overlaps.length === 0) {
            return;
        }

        if (item.kind !== 'WhitespaceTrivia') {
            const formatted = applyLineEnding(formatItem(item, index, items, itemOptions), options);

            if (formatted !== item.raw) {
                edits.push({ range: item.range, newText: formatted });
            }

            return;
        }

        // Whitespace changes only inside the selected lines: its pieces there
        // are formatted as the whole item would be, and the rest stays as is.
        for (const range of overlaps) {
            const start = Math.max(item.range.start, range.start);
            const end = Math.min(item.range.end, range.end);
            const original = text.slice(start, end);
            const formatted = applyLineEnding(formatWhitespacePiece(item, index, items, original), options);

            if (formatted !== original) {
                edits.push({ range: { start, end }, newText: formatted });
            }
        }
    });

    return { edits };
}

/** Applies edits produced by {@link formatRanges} to the text they were computed for. */
export function applyFormatEdits(text: string, edits: readonly FormatEdit[]): string {
    let result = '';
    let position = 0;

    for (const edit of [...edits].sort((a, b) => a.range.start - b.range.start)) {
        result += text.slice(position, edit.range.start) + edit.newText;
        position = edit.range.end;
    }

    return result + text.slice(position);
}

const SEVERE_REASON = 'The document contains an unclosed string or comment.';

function isSeverelyBroken(parsed: ParseResult): boolean {
    return parsed.tokens.some((token) => token.closed === false) || parsed.diagnostics.some((d) => d.code === 'internal-parser-error');
}

function resolveOptions(text: string, options: FormatterOptions): ItemOptions {
    return {
        width: Math.max(options.maxLineLength ?? DEFAULT_WIDTH, 20),
        indentUnit: ' '.repeat(Math.max(options.indentSize ?? DEFAULT_INDENT, 1)),
        normalizeHtmlBreaks: options.normalizeHtmlBreaks ?? false,
        lineEnding: options.lineEnding ?? detectLineEnding(text)
    };
}

function applyLineEnding(text: string, options: FormatterOptions): string {
    return options.lineEnding ? text.replace(/\r\n|\r|\n/g, options.lineEnding) : text;
}

/**
 * `[start of the first line, start of the line after the last)`. A selection
 * that ends at column 0 of a later line does not include that line, as in
 * VS Code. Line starts never fall between `\r` and `\n`, so whole line breaks
 * are always inside or outside the range.
 */
function wholeLines(lineMap: LineMap, length: number, range: SourceRange): SourceRange {
    const startLine = lineMap.lineOf(Math.min(range.start, range.end));
    const endOffset = Math.max(range.start, range.end);
    let endLine = lineMap.lineOf(endOffset);

    if (endLine > startLine && lineMap.lineStart(endLine) === endOffset) {
        endLine -= 1;
    }

    const end = endLine + 1 < lineMap.lineCount ? lineMap.lineStart(endLine + 1) : length;

    return { start: lineMap.lineStart(startLine), end };
}

function overlapsRange(item: SourceRange, range: SourceRange): boolean {
    return item.start < range.end && item.end > range.start;
}

/** A piece of a whitespace item, formatted the way {@link formatItem} formats the whole item. */
function formatWhitespacePiece(item: WhitespaceTrivia, index: number, items: readonly DocumentItem[], piece: string): string {
    const edge = index === 0 || index === items.length - 1;

    return edge || item.lineBreaks > 0 ? lineBreaksOf(piece) : piece;
}

/** Sorted, with overlapping or adjacent ranges joined, so no item is edited twice. */
function unionRanges(ranges: readonly SourceRange[]): SourceRange[] {
    const merged: SourceRange[] = [];

    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        const last = merged.at(-1);

        if (last && range.start <= last.end) {
            merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
        } else {
            merged.push(range);
        }
    }

    return merged;
}

interface ItemOptions {
    readonly width: number;
    readonly indentUnit: string;
    readonly normalizeHtmlBreaks: boolean;
    /** Used for line breaks the formatter creates inside statements. */
    readonly lineEnding: LineEnding;
}

function lineBreaksOf(whitespace: string): string {
    return whitespace.match(/\r\n|\r|\n/g)?.join('') ?? '';
}

function formatItem(item: DocumentItem, index: number, items: readonly DocumentItem[], options: ItemOptions): string {
    switch (item.kind) {
        case 'WhitespaceTrivia': {
            if (index === 0 || index === items.length - 1) {
                // Leading indentation is dropped; trailing blank lines are kept.
                return lineBreaksOf(item.raw);
            }

            return item.lineBreaks > 0 ? lineBreaksOf(item.raw) : item.raw;
        }
        case 'HtmlBreakTrivia':
            return options.normalizeHtmlBreaks ? normalizedBreaks(item) : item.raw;
        case 'AssignmentStatement':
        case 'ExpressionStatement':
            // Verbatim statements keep their raw line breaks; printed ones use the document ending.
            return isVerbatim(item) ? item.raw : formatStatement(item, options).replace(/\n/g, options.lineEnding);
        case 'CommentTrivia':
        case 'ErrorNode':
        case 'VariableMappingSection':
        case 'AnalysisOutputTimeSection':
        case 'TimeRuleMetadata':
        case 'TimeRuleConfigMetadata':
            return item.raw;
    }
}

function normalizedBreaks(item: HtmlBreakTrivia): string {
    return item.markers.length > 0 ? '<br>' : item.raw;
}

/** Statements containing comments, `<br>` markers or syntax errors are never reprinted. */
function isVerbatim(statement: Statement): boolean {
    return statement.hasInteriorTrivia || statement.hasSyntaxErrors || statement.recovered !== undefined;
}

/** Formats one statement using `\n` for created line breaks. Verbatim statements keep their raw text. */
export function formatStatement(statement: Statement, options: { width: number; indentUnit: string }): string {
    if (isVerbatim(statement)) {
        return statement.raw;
    }

    return printDoc(printStatementDoc(statement), { width: options.width, indentUnit: options.indentUnit });
}

/** Convenience for formatting a standalone expression (no statements). */
export function formatExpression(text: string, options: FormatterOptions = {}): string {
    return formatDocument(text.trim(), options);
}
