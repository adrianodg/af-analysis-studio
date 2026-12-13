import type { AnalysisDocument, DocumentItem, VariableMappingSection } from '../language/ast';
import type { LineEnding } from '../language/source';
import type { MetadataKey } from '../language/syntax';

/**
 * Deployment-ready, PI Builder-compatible view of an analysis document.
 * Header elements are typed (no raw comment text), the body keeps statement
 * text exactly. Serialising the model writes the exporter's canonical header
 * layout (`// Key: value`, `// variable||output path;`).
 *
 * Real exports mix line endings (the exporter writes CRLF while statement
 * text keeps the endings stored in AF), so every line break keeps its
 * original text unless a line ending is requested explicitly.
 */
export type HeaderElement =
    | { readonly type: 'sectionHeader'; readonly key: MetadataKey; readonly value: string; readonly breakAfter?: string }
    | { readonly type: 'mapping'; readonly variable: string; readonly outputPath: string; readonly terminated: boolean; readonly breakAfter?: string }
    | { readonly type: 'comment'; readonly text: string; readonly breakAfter?: string };

export type BodyElement =
    | { readonly type: 'statement'; readonly name?: string; readonly text: string }
    | { readonly type: 'comment'; readonly text: string; readonly breakAfter?: string }
    | { readonly type: 'htmlBreak'; readonly count: number; readonly text: string }
    /** `text` holds the exact break characters, for example `"\r\n\n"`. */
    | { readonly type: 'lineBreaks'; readonly count: number; readonly text: string }
    | { readonly type: 'inlineSpace'; readonly text: string }
    | { readonly type: 'raw'; readonly text: string };

export type ModelElement = HeaderElement | BodyElement;

export interface DeploymentModel {
    /** Elements in source order: header first, then body. */
    readonly elements: readonly ModelElement[];
    readonly mappings: readonly { readonly variable: string; readonly outputPath: string }[];
    readonly outputTime?: string;
    readonly timeRule?: string;
    readonly timeRuleConfig?: string;
    readonly assignmentOrder: readonly string[];
}

const LINE_BREAK = /\r\n|\r|\n/g;

/** Only the line-break characters of a whitespace run. */
function lineBreaksOf(whitespace: string): string {
    return whitespace.match(LINE_BREAK)?.join('') ?? '';
}

function mappingSectionElements(section: VariableMappingSection, text: string): ModelElement[] {
    const header: HeaderElement = { type: 'sectionHeader', key: section.header.key, value: section.header.value };
    const lines: { start: number; end: number; element: HeaderElement }[] = [
        { start: section.header.range.start, end: section.header.range.end, element: header },
        ...section.entries.map((entry) => ({
            start: entry.range.start,
            end: entry.range.end,
            element: {
                type: 'mapping' as const,
                variable: entry.variableName,
                outputPath: entry.outputAttributePath,
                terminated: entry.semicolonRange !== undefined
            }
        })),
        ...section.comments.map((comment) => ({ start: comment.range.start, end: comment.range.end, element: { type: 'comment' as const, text: comment.raw } }))
    ].sort((a, b) => a.start - b.start);

    // Several entries may share one line; only a real line break separates lines.
    return lines.flatMap((line, index): HeaderElement[] => {
        const next = lines[index + 1];

        if (!next) {
            return [line.element];
        }

        const breakAfter = lineBreaksOf(text.slice(line.end, next.start));

        return breakAfter === '' ? [line.element] : [{ ...line.element, breakAfter }];
    });
}

function elementsOf(item: DocumentItem, text: string): ModelElement[] {
    switch (item.kind) {
        case 'VariableMappingSection':
            return mappingSectionElements(item, text);
        case 'AnalysisOutputTimeSection':
        case 'TimeRuleMetadata':
        case 'TimeRuleConfigMetadata':
            return [{ type: 'sectionHeader', key: item.header.key, value: item.value }];
        case 'AssignmentStatement':
            return [{ type: 'statement', name: item.name, text: item.raw }];
        case 'ExpressionStatement':
            return [{ type: 'statement', text: item.raw }];
        case 'CommentTrivia':
            return [{ type: 'comment', text: item.raw }];
        case 'HtmlBreakTrivia':
            return [{ type: 'htmlBreak', count: item.markers.length, text: item.raw }];
        case 'WhitespaceTrivia':
            return item.lineBreaks > 0
                ? [{ type: 'lineBreaks', count: item.lineBreaks, text: lineBreaksOf(item.raw) }]
                : [{ type: 'inlineSpace', text: item.raw }];
        case 'ErrorNode':
            return [{ type: 'raw', text: item.raw }];
    }
}

export function toDeploymentModel(document: AnalysisDocument): DeploymentModel {
    const text = document.items.map((item) => item.raw).join('');
    const elements = document.items.flatMap((item) => elementsOf(item, text));
    const mappings = elements.flatMap((element) => (element.type === 'mapping' ? [{ variable: element.variable, outputPath: element.outputPath }] : []));
    const valueOf = (key: MetadataKey): string | undefined => {
        const header = elements.find((element) => element.type === 'sectionHeader' && element.key === key);

        return header?.type === 'sectionHeader' ? header.value : undefined;
    };
    const outputTime = valueOf('AnalysisOutputTime');
    const timeRule = valueOf('TimeRule');
    const timeRuleConfig = valueOf('TimeRuleConfigString');

    return {
        elements,
        mappings,
        ...(outputTime !== undefined ? { outputTime } : {}),
        ...(timeRule !== undefined ? { timeRule } : {}),
        ...(timeRuleConfig !== undefined ? { timeRuleConfig } : {}),
        assignmentOrder: elements.flatMap((element) => (element.type === 'statement' && element.name !== undefined ? [element.name] : []))
    };
}

/**
 * Writes the model in the exporter's canonical layout. Without `lineEnding`
 * every line break keeps its original characters; with it, all line breaks
 * are normalised.
 */
export function serializeDeploymentModel(model: DeploymentModel, lineEnding?: LineEnding): string {
    const parts: string[] = [];
    const normalize = (value: string): string => (lineEnding ? value.replace(LINE_BREAK, lineEnding) : value);
    let previous: ModelElement | undefined;

    for (const element of model.elements) {
        const previousOpenHeaderLine = (previous?.type === 'sectionHeader' || previous?.type === 'mapping') && previous.breakAfter === undefined;

        previous = element;

        switch (element.type) {
            case 'sectionHeader':
                parts.push(`// ${element.key}:${element.value === '' ? '' : ` ${element.value}`}`);
                break;
            case 'mapping': {
                const entry = `${element.variable}||${element.outputPath}${element.terminated ? ';' : ''}`;

                // Several mappings may share one line: `// a||X; b||Y;`.
                parts.push(previousOpenHeaderLine ? ` ${entry}` : `// ${entry}`);
                break;
            }
            case 'lineBreaks':
                parts.push(lineEnding ? lineEnding.repeat(element.count) : element.text);
                break;
            case 'comment':
            case 'statement':
            case 'htmlBreak':
            case 'inlineSpace':
            case 'raw':
                parts.push(normalize(element.text));
                break;
        }

        if ((element.type === 'sectionHeader' || element.type === 'mapping' || element.type === 'comment') && element.breakAfter !== undefined) {
            parts.push(normalize(element.breakAfter));
        }
    }

    return parts.join('');
}
