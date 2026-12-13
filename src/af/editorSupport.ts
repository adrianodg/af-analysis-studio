import type { AnalysisDiagnostic } from '../language/diagnostics';
import { createRange, rangeTouches } from '../language/source';
import type { SourceRange } from '../language/source';
import { isTrivia } from '../language/token';
import type { Token } from '../language/token';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import { code, escapeMarkdown, tokenAt } from '../services/hoverContent';
import type { AttributeSnapshot, SnapshotAttribute } from './attributeSnapshot';

/**
 * What the editor shows from a cached attribute snapshot: completion inside
 * single quotes, attribute details on hover and a warning for attribute paths
 * the element template does not have. Nothing here talks to the server.
 */

export interface AttributeCompletionEntry {
    /** The attribute path, `Parent|Child`. */
    readonly label: string;
    /** The path, followed by the closing quote when the value has none yet. */
    readonly insertText: string;
    /** Type, unit and data reference on one line. */
    readonly detail: string;
    /** Markdown text. Untrusted; renderers must not enable command links. */
    readonly documentation: string;
}

export interface AttributeCompletionResult {
    /** The text between the opening quote and the cursor. An accepted entry always replaces it. */
    readonly prefixRange: SourceRange;
    /** The whole quoted value, for editors set to overwrite the rest of it. */
    readonly valueRange: SourceRange;
    readonly entries: readonly AttributeCompletionEntry[];
}

export interface AttributeHover {
    readonly range: SourceRange;
    /** Markdown text. Untrusted; renderers must not enable command links. */
    readonly markdown: string;
    readonly found: boolean;
}

function summary(attribute: SnapshotAttribute): string {
    return [attribute.type, attribute.uom, attribute.dataReference].filter((part) => part !== '').join(' · ');
}

function readAt(snapshot: AttributeSnapshot): string {
    // `2026-11-13T10:42:07.123Z` -> `2026-11-13 10:42 UTC`.
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(snapshot.loadedAt);

    return match ? `${match[1] ?? ''} ${match[2] ?? ''} UTC` : snapshot.loadedAt;
}

function snapshotLine(snapshot: AttributeSnapshot): string {
    const { key } = snapshot;
    const when = readAt(snapshot);

    return `_Element template ${code(key.elementTemplate)} in ${code(key.database)} on ${code(key.system)}${when === '' ? '' : `, read ${escapeMarkdown(when)}`}._`;
}

/** Path, type, unit, data reference and template origin of an attribute, where the server reported them. */
export function attributeDetailsMarkdown(snapshot: AttributeSnapshot, attribute: SnapshotAttribute): string {
    const lines = [`**PI AF attribute** ${code(attribute.path)}`, ''];
    const fields: [string, string][] = [
        ['Type', attribute.type],
        ['UOM', attribute.uom],
        ['Data reference', attribute.dataReference],
        ['Configuration', attribute.configString]
    ];

    for (const [label, value] of fields) {
        if (value.trim() !== '') {
            lines.push(`- ${label}: ${code(value.replace(/\s+/g, ' ').trim())}`);
        }
    }

    if (attribute.definedBy !== '') {
        lines.push(`- Defined by: element template ${code(attribute.definedBy)}${snapshot.isInherited(attribute) ? ' (inherited)' : ''}`);
    }

    if (attribute.hasChildren) {
        lines.push('- Has child attributes');
    }

    if (attribute.description.trim() !== '') {
        lines.push('', escapeMarkdown(attribute.description.trim()));
    }

    lines.push('', snapshotLine(snapshot));

    return lines.join('\n');
}

/** The single-quoted token whose value contains the cursor, between its quotes. */
function quotedTokenAt(tokens: readonly Token[], offset: number): { token: Token; index: number; contentEnd: number } | undefined {
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];

        if (!token || token.range.start >= offset) {
            break;
        }

        if (token.kind !== 'SingleQuoted') {
            continue;
        }

        const contentEnd = token.closed === false ? token.range.end : token.range.end - 1;

        if (offset <= contentEnd) {
            return { token, index, contentEnd };
        }
    }

    return undefined;
}

function previousSignificant(tokens: readonly Token[], index: number): Token | undefined {
    for (let current = index - 1; current >= 0; current -= 1) {
        const token = tokens[current];

        if (token && !isTrivia(token)) {
            return token;
        }
    }

    return undefined;
}

/**
 * The innermost function call around a token and the argument position the
 * token is in, read from the tokens alone. While a call is being typed it is
 * often incomplete and has no usable syntax tree, but its name and the commas
 * before the cursor are already there.
 */
export function enclosingCallSlot(tokens: readonly Token[], index: number): { readonly name: string; readonly argumentIndex: number } | undefined {
    let depth = 0;
    let commas = 0;

    for (let current = index - 1; current >= 0; current -= 1) {
        const token = tokens[current];

        if (!token) {
            break;
        }

        switch (token.kind) {
            case 'RightParen':
                depth += 1;
                break;
            case 'LeftParen': {
                if (depth > 0) {
                    depth -= 1;
                    break;
                }

                const before = previousSignificant(tokens, current);

                if (before?.kind === 'Identifier') {
                    return { name: before.text, argumentIndex: commas };
                }

                // A grouping parenthesis or an IN set: its commas do not separate arguments.
                commas = 0;
                break;
            }
            case 'Comma':
                if (depth === 0) {
                    commas += 1;
                }

                break;
            case 'Semicolon':
            case 'Assign':
            case 'HtmlBreak':
            case 'MetadataPrefix':
            case 'MetadataValue':
            case 'MappingTerminator':
                // The start of the statement: the token is not inside a call.
                return undefined;
            default:
                break;
        }
    }

    return undefined;
}

/** Whether a single-quoted token sits where PI AF expects a time (`starttime`, `endtime`, a time step), or is a time value. */
function isTimePosition(analysis: DocumentAnalysis, tokenIndex: number, token: Token, registry: FunctionRegistry): boolean {
    const { symbols } = analysis;

    if (symbols.timeValues.some((time) => time.range.start === token.range.start)) {
        return true;
    }

    const reference = symbols.attributeReferences.find((candidate) => candidate.range.start === token.range.start);

    if (reference?.context.role === 'time' || reference?.context.role === 'interval') {
        return true;
    }

    const slot = enclosingCallSlot(analysis.tokens, tokenIndex);
    const role = slot ? registry.roleOf(slot.name, slot.argumentIndex) : undefined;

    return role === 'time' || role === 'interval';
}

const entryCache = new WeakMap<AttributeSnapshot, readonly AttributeCompletionEntry[]>();

function completionEntries(snapshot: AttributeSnapshot): readonly AttributeCompletionEntry[] {
    let entries = entryCache.get(snapshot);

    if (!entries) {
        entries = snapshot.attributes.map((attribute) => ({
            label: attribute.path,
            insertText: attribute.path,
            detail: summary(attribute),
            documentation: attributeDetailsMarkdown(snapshot, attribute)
        }));
        entryCache.set(snapshot, entries);
    }

    return entries;
}

/**
 * The attributes of the element template, offered inside single quotes
 * wherever the value can be an attribute reference. Never offered in a time
 * argument such as `starttime` or `endtime`, for a value that is a PI time,
 * or for a path that leaves the analysis' own element (`\`, `..`, `%Element%`).
 * Filtering against the typed prefix is left to the editor.
 */
export function attributeCompletionsAt(
    analysis: DocumentAnalysis,
    offset: number,
    snapshot: AttributeSnapshot,
    registry: FunctionRegistry
): AttributeCompletionResult | undefined {
    const quoted = quotedTokenAt(analysis.tokens, offset);

    if (!quoted || isTimePosition(analysis, quoted.index, quoted.token, registry)) {
        return undefined;
    }

    const { token, contentEnd } = quoted;
    const start = token.range.start + 1;
    const prefix = analysis.text.slice(start, offset);

    if (prefix.includes('\\') || prefix.includes('%') || prefix.trimStart().startsWith('.')) {
        return undefined;
    }

    const unclosed = token.closed === false;
    const prefixRange = createRange(start, offset);
    const entries = completionEntries(snapshot);

    return {
        prefixRange,
        // An unclosed value runs to the end of the line; only what was typed belongs to it.
        valueRange: unclosed ? prefixRange : createRange(start, contentEnd),
        entries: unclosed ? entries.map((entry) => ({ ...entry, insertText: `${entry.insertText}'` })) : entries
    };
}

function notFoundMarkdown(snapshot: AttributeSnapshot, path: string, what: string): string {
    return [
        `**PI AF** ${what} ${code(path)} was not found.`,
        '',
        snapshotLine(snapshot),
        '',
        'If the attribute was added since, run "PI AF: Reload Elements and Attributes" while connected.'
    ].join('\n');
}

/**
 * Details of the attribute a single-quoted reference or a mapping output
 * names. PI time values get none, and an ambiguous value only when it does
 * name an attribute of the element template.
 */
export function attributeHoverAt(analysis: DocumentAnalysis, offset: number, snapshot: AttributeSnapshot): AttributeHover | undefined {
    const token = tokenAt(analysis.tokens, offset);

    if (token?.kind === 'SingleQuoted') {
        const reference = analysis.symbols.attributeReferences.find((candidate) => rangeTouches(candidate.range, offset));

        if (!reference) {
            return undefined;
        }

        const lookup = snapshot.lookup(reference.value);

        if (lookup.status === 'found') {
            return { range: reference.range, markdown: attributeDetailsMarkdown(snapshot, lookup.attribute), found: true };
        }

        return lookup.status === 'missing' && reference.kind === 'attribute' && reference.status !== 'unresolved'
            ? { range: reference.range, markdown: notFoundMarkdown(snapshot, lookup.path, 'attribute'), found: false }
            : undefined;
    }

    if (token?.kind === 'MappingOutputPath') {
        const entry = analysis.symbols.mappings.links.find((link) => rangeTouches(link.entry.outputAttributeRange, offset))?.entry;
        const lookup = entry ? snapshot.lookup(entry.outputAttributePath) : undefined;

        if (!entry || !lookup || lookup.status === 'unchecked') {
            return undefined;
        }

        return lookup.status === 'found'
            ? { range: entry.outputAttributeRange, markdown: attributeDetailsMarkdown(snapshot, lookup.attribute), found: true }
            : { range: entry.outputAttributeRange, markdown: notFoundMarkdown(snapshot, lookup.path, 'output attribute'), found: false };
    }

    return undefined;
}

export const ATTRIBUTE_NOT_FOUND = 'af-attribute-not-found';
export const OUTPUT_ATTRIBUTE_NOT_FOUND = 'af-output-attribute-not-found';

function missingMessage(what: string, snapshot: AttributeSnapshot, path: string, parent: string, segment: string): string {
    const template = snapshot.key.elementTemplate;

    return parent === ''
        ? `${what} '${path}' was not found on element template '${template}' in PI AF.`
        : `${what} '${path}' was not found on element template '${template}' in PI AF: '${parent}' has no child attribute '${segment}'.`;
}

/**
 * Warnings for attribute paths the element template does not have: relative
 * single-quoted attribute references, and the output paths of the variable
 * mapping. PI time values, ambiguous values, references in comments and paths
 * that name another element are never reported.
 */
export function missingAttributeDiagnostics(analysis: DocumentAnalysis, snapshot: AttributeSnapshot): AnalysisDiagnostic[] {
    const diagnostics: AnalysisDiagnostic[] = [];

    for (const reference of analysis.symbols.attributeReferences) {
        // `relative` excludes ambiguous values, absolute paths and unclosed or empty references.
        if (reference.kind !== 'attribute' || reference.status !== 'relative') {
            continue;
        }

        const lookup = snapshot.lookup(reference.value);

        if (lookup.status === 'missing') {
            diagnostics.push({
                range: reference.range,
                severity: 'warning',
                code: ATTRIBUTE_NOT_FOUND,
                message: missingMessage('Attribute', snapshot, lookup.path, lookup.parent, lookup.segment),
                source: 'af'
            });
        }
    }

    for (const { entry } of analysis.symbols.mappings.links) {
        const lookup = snapshot.lookup(entry.outputAttributePath);

        if (lookup.status === 'missing') {
            diagnostics.push({
                range: entry.outputAttributeRange,
                severity: 'warning',
                code: OUTPUT_ATTRIBUTE_NOT_FOUND,
                message: missingMessage('Output attribute', snapshot, lookup.path, lookup.parent, lookup.segment),
                source: 'af'
            });
        }
    }

    return diagnostics;
}
