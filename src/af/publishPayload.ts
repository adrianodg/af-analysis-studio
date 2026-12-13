import { createHash } from 'node:crypto';
import type { AnalysisDocument, DocumentItem, MetadataSection } from '../language/ast';
import { parseDocument } from '../language/parser';
import { renderAnalysisDocument } from './exportFormat';
import type { PublishItem, RawAnalysisTemplate } from './protocol';

/** The fields of an analysis template that a `.piafexp` document carries, and that Publish writes. */
export interface PublishFields {
    /** The expression text: everything in the document that is not header metadata. */
    readonly configString: string;
    /** `variable||output path;` entries, concatenated in mapping order. */
    readonly variableMapping: string;
    readonly outputTime: string;
    readonly timeRule: string;
    readonly timeRuleConfigString: string;
}

export const PUBLISH_FIELD_NAMES = ['configString', 'variableMapping', 'outputTime', 'timeRule', 'timeRuleConfigString'] as const;

export type PublishFieldName = (typeof PUBLISH_FIELD_NAMES)[number];

function isSection(item: DocumentItem): item is MetadataSection {
    return (
        item.kind === 'VariableMappingSection' ||
        item.kind === 'AnalysisOutputTimeSection' ||
        item.kind === 'TimeRuleMetadata' ||
        item.kind === 'TimeRuleConfigMetadata'
    );
}

function commentText(raw: string): string {
    return raw.replace(/^\/\/\s?/, '').trim();
}

/**
 * Splits a parsed document into the fields AF stores. Comments between the
 * header sections are header text, not expression text; the one directly
 * under an empty `// AnalysisOutputTime:` line is the output time, which is
 * where the original exporter wrote it.
 */
export function fieldsOfParsedDocument(document: AnalysisDocument): PublishFields {
    const items = document.items;
    const lastSection = items.reduce((last, item, index) => (isSection(item) ? index : last), -1);
    const mappings: string[] = [];
    const body: string[] = [];
    let outputTime = '';
    let timeRule = '';
    let timeRuleConfigString = '';
    let pendingOutputTime = false;

    items.forEach((item, index) => {
        switch (item.kind) {
            case 'VariableMappingSection':
                mappings.push(...item.entries.map((entry) => `${entry.variableName}||${entry.outputAttributePath};`));
                pendingOutputTime = false;
                break;
            case 'AnalysisOutputTimeSection':
                outputTime = item.value.trim();
                pendingOutputTime = outputTime === '';
                break;
            case 'TimeRuleMetadata':
                timeRule = item.value.trim();
                pendingOutputTime = false;
                break;
            case 'TimeRuleConfigMetadata':
                timeRuleConfigString = item.value.trim();
                pendingOutputTime = false;
                break;
            case 'CommentTrivia':
                if (index > lastSection) {
                    body.push(item.raw);
                } else if (pendingOutputTime && item.style === 'line') {
                    outputTime = commentText(item.raw);
                    pendingOutputTime = false;
                }

                break;
            case 'WhitespaceTrivia':
                if (index > lastSection) {
                    body.push(item.raw);
                }

                break;
            default:
                // Statements, <br> markers and unparsed text are expression text wherever they stand.
                body.push(item.raw);
                pendingOutputTime = false;
        }
    });

    return {
        configString: body.join('').trim(),
        variableMapping: mappings.join(''),
        outputTime,
        timeRule,
        timeRuleConfigString
    };
}

export function fieldsOfDocument(text: string): PublishFields {
    return fieldsOfParsedDocument(parseDocument(text).document);
}

/**
 * The same fields for a template as AF stores it. Going through the rendered
 * document guarantees that an untouched extracted file compares equal to the
 * server version it came from. Throws `ExportError` like the renderer.
 */
export function fieldsOfRaw(template: RawAnalysisTemplate): PublishFields {
    return fieldsOfDocument(renderAnalysisDocument(template));
}

/** Line endings and surrounding whitespace never count as a difference. */
function normalized(fields: PublishFields): PublishFields {
    return {
        configString: fields.configString.replace(/\r\n?/g, '\n').trim(),
        variableMapping: fields.variableMapping.replace(/\s*(\|\||;)\s*/g, '$1').trim(),
        outputTime: fields.outputTime.trim(),
        timeRule: fields.timeRule.trim(),
        timeRuleConfigString: fields.timeRuleConfigString.trim()
    };
}

/** The names of the fields in which two versions differ. */
export function changedFields(left: PublishFields, right: PublishFields): PublishFieldName[] {
    const a = normalized(left);
    const b = normalized(right);

    return PUBLISH_FIELD_NAMES.filter((name) => a[name] !== b[name]);
}

export function sameFields(left: PublishFields, right: PublishFields): boolean {
    return changedFields(left, right).length === 0;
}

/** Content identity of a version: equal hashes mean nothing publishable differs. */
export function fieldsHash(fields: PublishFields): string {
    const value = normalized(fields);

    return createHash('sha256')
        .update(JSON.stringify(PUBLISH_FIELD_NAMES.map((name) => value[name])))
        .digest('hex');
}

export function toPublishItem(elementTemplate: string, name: string, fields: PublishFields): PublishItem {
    return { elementTemplate, name, ...fields };
}

/** A publish item that writes a template's stored values back unchanged, to undo a publish. */
export function restoreItem(template: RawAnalysisTemplate): PublishItem {
    return {
        elementTemplate: template.elementTemplate,
        name: template.name,
        configString: template.configString,
        variableMapping: template.variableMapping,
        outputTime: template.outputTime,
        timeRule: template.timeRule,
        timeRuleConfigString: template.timeRuleConfigString
    };
}
