import type { SourceRange } from '../language/source';
import { rangeTouches } from '../language/source';
import type { Token } from '../language/token';
import { visit } from '../language/visitor';
import type { FunctionRegistry } from '../metadata/functionRegistry';
import type { FunctionDocumentation, FunctionExampleTable } from '../metadata/schema';
import type { AssignmentSymbol } from '../semantics/symbols';
import type { DocumentAnalysis } from './documentAnalysis';

export interface HoverContent {
    readonly range: SourceRange;
    /** Markdown text. Untrusted; renderers must not enable command links. */
    readonly markdown: string;
    readonly kind: 'function' | 'variable' | 'mapping' | 'attribute' | 'time' | 'metadata' | 'layout';
}

/** Optional workspace-level information shown in hovers. */
export interface HoverWorkspaceInfo {
    readersOfOutput(uri: string, outputPath: string): readonly string[];
}

export function escapeMarkdown(value: string): string {
    return value.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1');
}

/** An inline code span; a value that contains a backtick gets a double-backtick fence. */
export function code(value: string): string {
    const fence = value.includes('`') ? '``' : '`';

    return `${fence}${value}${fence}`;
}

export function tokenAt(tokens: readonly Token[], offset: number): Token | undefined {
    let low = 0;
    let high = tokens.length - 1;

    while (low <= high) {
        const middle = (low + high) >> 1;
        const token = tokens[middle];

        if (!token) {
            break;
        }

        if (offset < token.range.start) {
            high = middle - 1;
        } else if (offset >= token.range.end) {
            low = middle + 1;
        } else {
            return token;
        }
    }

    // Cursor right after a word (offset === end) still hovers that word.
    const previous = tokens.find((token) => token.range.end === offset && (token.kind === 'Identifier' || token.kind === 'Keyword'));

    return previous;
}

/** Table cells are single-line, and a literal `|` must be escaped even inside a code span. */
function tableCell(value: string, asCode: boolean): string {
    const text = value.replace(/\s+/g, ' ').trim();

    if (!asCode || text === '') {
        return escapeMarkdown(text);
    }

    return code(text).replace(/\|/g, '\\|');
}

/** Renders a documentation example table as a Markdown (GFM) table. */
export function exampleTableMarkdown(table: FunctionExampleTable): string[] {
    // Expression columns hold analysis code; the others are plain text.
    const isCode = table.columns.map((column) => /^expression$/i.test(column));
    const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

    return [
        row(table.columns.map((column) => escapeMarkdown(column))),
        row(table.columns.map(() => '---')),
        ...table.rows.map((cells) => row(table.columns.map((_, index) => tableCell(cells[index] ?? '', isCode[index] === true))))
    ];
}

export function functionDocumentationMarkdown(doc: FunctionDocumentation, heading: string): string {
    const lines: string[] = [`### ${escapeMarkdown(doc.name)}${heading ? ` _${heading}_` : ''}`, ''];

    if (doc.description) {
        lines.push(escapeMarkdown(doc.description), '');
    }

    if (doc.syntax) {
        lines.push('**Syntax**', '', '```pi-analysis', doc.syntax, '```', '');
    }

    if (doc.arguments.length > 0) {
        lines.push('**Arguments**', '');

        for (const argument of doc.arguments) {
            lines.push(`- ${argument.name ? `${code(argument.name)}: ` : ''}${escapeMarkdown(argument.description)}`);
        }

        lines.push('');
    }

    if (doc.returns) {
        lines.push('**Returns**', '', escapeMarkdown(doc.returns), '');
    }

    if (doc.exceptions) {
        lines.push('**Exceptions**', '', escapeMarkdown(doc.exceptions), '');
    }

    if (doc.notes) {
        lines.push('**Notes**', '', escapeMarkdown(doc.notes), '');
    }

    if (doc.examples.length > 0) {
        lines.push('**Examples**', '');

        for (const example of doc.examples) {
            if (example.code) {
                lines.push('```pi-analysis', example.code, '```');
            }

            if (example.table) {
                // Blank lines around the table keep it from merging into the neighbouring blocks.
                lines.push('', ...exampleTableMarkdown(example.table), '');
            }

            if (example.description) {
                lines.push(escapeMarkdown(example.description), '');
            }
        }
    }

    return lines.join('\n').trim();
}

function line(analysis: DocumentAnalysis, offset: number): number {
    return analysis.lineMap.positionAt(offset).line + 1;
}

function assignmentMarkdown(analysis: DocumentAnalysis, symbol: AssignmentSymbol): string {
    const lines = [`**Variable** ${code(symbol.name)}`, '', `Defined on line ${line(analysis, symbol.nameRange.start)}.`];

    if (symbol.mappings.length > 0) {
        lines.push('', 'Mapped output:');

        for (const mapping of symbol.mappings) {
            lines.push(`- ${code(mapping.outputAttributePath)}`);
        }
    } else {
        lines.push('', 'Intermediate variable (no output mapping).');
    }

    return lines.join('\n');
}

function isModOperatorAt(analysis: DocumentAnalysis, offset: number): boolean {
    return analysis.document.statements.some((statement) => {
        const hits: SourceRange[] = [];

        if (statement.expression) {
            visit(statement.expression, {
                BinaryExpression(node) {
                    if (node.operator === 'MOD' && rangeTouches(node.operatorRange, offset)) {
                        hits.push(node.operatorRange);
                    }

                    return undefined;
                }
            });
        }

        return hits.length > 0;
    });
}

export function hoverAt(
    analysis: DocumentAnalysis,
    offset: number,
    registry: FunctionRegistry,
    workspace?: HoverWorkspaceInfo
): HoverContent | undefined {
    const token = tokenAt(analysis.tokens, offset);

    if (!token) {
        return undefined;
    }

    const { symbols } = analysis;

    switch (token.kind) {
        case 'LineComment':
        case 'BlockComment':
            // Text in comments is inactive: no function, attribute or variable hover.
            return undefined;
        case 'Keyword':
            // Keywords highlighted by the grammar (IF, THEN, ELSE, AND, OR, NOT, IN) get no hover.
            return undefined;
        case 'Identifier': {
            const call = symbols.functionCalls.find((candidate) => rangeTouches(candidate.range, offset));

            if (call) {
                const markdown = call.info?.documentation
                    ? functionDocumentationMarkdown(call.info.documentation, 'function')
                    : `**Unknown function** ${code(call.name)}`;

                return { range: call.range, markdown, kind: 'function' };
            }

            // The infix `Mod` operator is a grammar keyword too: no hover.
            if (isModOperatorAt(analysis, offset)) {
                return undefined;
            }

            const reference = symbols.variableReferences.find((candidate) => rangeTouches(candidate.range, offset));

            if (reference) {
                const target = reference.target;
                const status =
                    reference.status === 'definedLater'
                        ? '\n\n⚠ Defined only by a later statement.'
                        : reference.status === 'undefined'
                            ? '\n\n⚠ No assignment defines this variable.'
                            : '';

                return {
                    range: reference.range,
                    markdown: (target ? assignmentMarkdown(analysis, target) : `**Variable** ${code(reference.name)}`) + status,
                    kind: 'variable'
                };
            }

            const assignment = symbols.assignments.find((candidate) => rangeTouches(candidate.nameRange, offset));

            if (assignment) {
                return { range: assignment.nameRange, markdown: assignmentMarkdown(analysis, assignment), kind: 'variable' };
            }

            return undefined;
        }
        case 'MappingVariable':
        case 'MappingOutputPath': {
            const link = symbols.mappings.links.find((candidate) => rangeTouches(candidate.entry.range, offset));

            if (!link) {
                return undefined;
            }

            const { entry } = link;
            const lines = [`**Output mapping** ${code(entry.variableName)} → ${code(entry.outputAttributePath)}`, ''];

            if (link.assignment) {
                lines.push(`Assigned on line ${line(analysis, link.assignment.nameRange.start)}.`);
            } else if (link.status === 'missingAssignment') {
                lines.push('⚠ No assignment produces this variable.');
            }

            const readers = workspace?.readersOfOutput(analysis.uri, entry.outputAttributePath) ?? [];

            if (readers.length > 0) {
                lines.push('', 'Read by:', ...readers.map((reader) => `- ${escapeMarkdown(reader)}`));
            }

            return { range: token.range, markdown: lines.join('\n'), kind: 'mapping' };
        }
        case 'SingleQuoted': {
            const attribute = symbols.attributeReferences.find((candidate) => rangeTouches(candidate.range, offset));

            if (attribute) {
                const access = attribute.context.access === 'current' ? '' : `\n\nAccess: ${attribute.context.access}${attribute.context.functionName ? ` via ${code(attribute.context.functionName)}` : ''}.`;
                const title = attribute.kind === 'ambiguous' ? '**Single-quoted value** (time expression or attribute)' : '**AF attribute reference**';

                return { range: attribute.range, markdown: `${title} ${code(attribute.value)}\n\nResolution: ${attribute.status}.${access}`, kind: 'attribute' };
            }

            const time = symbols.timeValues.find((candidate) => rangeTouches(candidate.range, offset));

            if (time) {
                return { range: time.range, markdown: `**PI time expression** ${code(time.value)}`, kind: 'time' };
            }

            return undefined;
        }
        case 'MetadataKey':
        case 'MetadataValue': {
            const section = analysis.document.sections.find((candidate) => rangeTouches(candidate.header.range, offset));

            if (!section) {
                return undefined;
            }

            const lines = [`**${section.header.key}** _metadata_`];

            if (section.kind === 'TimeRuleConfigMetadata' && section.fields.length > 0) {
                lines.push('', ...section.fields.map((field) => `- ${code(field.key)} = ${code(field.value)}`));
            } else if (section.header.value === '') {
                lines.push('', 'No value.');
            } else {
                lines.push('', code(section.header.value));
            }

            return { range: token.range, markdown: lines.join('\n'), kind: 'metadata' };
        }
        case 'HtmlBreak':
            return { range: token.range, markdown: '**Layout marker** `<br>` from the PI Builder export.', kind: 'layout' };
        default:
            return undefined;
    }
}
