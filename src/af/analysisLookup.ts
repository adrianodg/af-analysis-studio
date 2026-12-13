/**
 * "Go to Analysis" for an attribute in the PI AF Attributes view: finds the
 * extracted analyses in the workspace that write the attribute (an output
 * mapping) or read it (an attribute reference), from the workspace index.
 *
 * Relative references only mean the same attribute inside analyses of the
 * same database and element template, so the lookup builds the identity the
 * index gives a reference in `<Database>/<ElementTemplate>/<Analysis>.piafexp`
 * for each candidate template. Absolute references are matched by their full
 * path.
 */
import type { SourceRange } from '../language/source';
import { parseAttributePath } from '../semantics/references';
import { attributeIdentity } from '../workspace/context';
import type { AttributeIdentity } from '../workspace/context';
import type { WorkspaceIndex } from '../workspace/workspaceIndex';
import { absoluteAttributeReference } from './afPaths';
import { sanitizeFileName } from './exportFormat';

export interface AttributeUseQuery {
    readonly database: string;
    /**
     * Element templates whose analyses can refer to the attribute with a
     * relative path: the template of the selected element or the selected
     * template, and the template that defines the attribute. Blank entries are ignored.
     */
    readonly elementTemplates: readonly string[];
    /** `Parent|Child`, below the element or template. */
    readonly attributePath: string;
    /** With an element selected: also match absolute references to the attribute of that element. */
    readonly absolute?: { readonly system: string; readonly elementPath: string };
}

export type AttributeUseRole = 'output' | 'input';

/** One analysis document and what it does with the attribute. */
export interface AttributeUse {
    readonly uri: string;
    readonly role: AttributeUseRole;
    /** Where to open the analysis: the assignment of the first mapped variable, or the first reference. */
    readonly range: SourceRange;
    /** For outputs: the mapped variables, in mapping order. */
    readonly variables: readonly string[];
    /** Number of mappings (outputs) or references (inputs) in the document. */
    readonly count: number;
}

/** The names a folder of an extracted analysis can have: sanitised by extraction, or as typed. */
function folderNames(name: string): string[] {
    const trimmed = name.trim();

    return trimmed === '' ? [] : [...new Set([trimmed, sanitizeFileName(trimmed)])];
}

/** Identities, without duplicates, that a reference to the attribute can have in the index. */
export function attributeUseIdentities(query: AttributeUseQuery): AttributeIdentity[] {
    const path = parseAttributePath(query.attributePath);
    const identities = new Map<string, AttributeIdentity>();

    for (const database of folderNames(query.database)) {
        for (const elementTemplate of query.elementTemplates.flatMap(folderNames)) {
            const identity = attributeIdentity(path, { database, elementTemplate, analysisTemplate: '', certainty: 'pathInferred', scope: '' });

            identities.set(identity.key, identity);
        }
    }

    if (query.absolute) {
        // The reference text without its quotes: `\\System\Database\Element|Attribute`.
        const reference = absoluteAttributeReference(query.absolute.system, query.database, query.absolute.elementPath, query.attributePath).slice(1, -1);
        const identity = attributeIdentity(parseAttributePath(reference), { analysisTemplate: '', certainty: 'pathInferred', scope: '' });

        identities.set(identity.key, identity);
    }

    return [...identities.values()];
}

function compareUses(a: AttributeUse, b: AttributeUse): number {
    if (a.role !== b.role) {
        return a.role === 'output' ? -1 : 1;
    }

    return a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : a.range.start - b.range.start;
}

/**
 * Analyses that use the attribute: writers (output mappings) first, then
 * readers, each in document order. A document that both writes and reads the
 * attribute appears once for each role.
 */
export function findAttributeUses(index: WorkspaceIndex, query: AttributeUseQuery): AttributeUse[] {
    const identities = attributeUseIdentities(query);
    const outputs = new Map<string, { range: SourceRange; variables: string[]; count: number }>();
    const inputs = new Map<string, { range: SourceRange; count: number }>();

    for (const identity of identities) {
        for (const output of index.writersOf(identity)) {
            const definition = index.getNode(output.variableNodeId);
            // Open the assignment that computes the value; a mapping without one opens at the mapping.
            const range = definition?.kind === 'variable' ? definition.range : output.range;
            const entry = outputs.get(output.uri);

            if (!entry) {
                outputs.set(output.uri, { range, variables: [output.variable], count: 1 });
                continue;
            }

            entry.count += 1;

            if (!entry.variables.some((name) => name.toLowerCase() === output.variable.toLowerCase())) {
                entry.variables.push(output.variable);
            }

            if (range.start < entry.range.start) {
                entry.range = range;
            }
        }

        for (const reference of index.findAttributeReferences(identity)) {
            const entry = inputs.get(reference.uri);

            if (!entry) {
                inputs.set(reference.uri, { range: reference.range, count: 1 });
            } else {
                entry.count += 1;

                if (reference.range.start < entry.range.start) {
                    entry.range = reference.range;
                }
            }
        }
    }

    return [
        ...[...outputs].map(([uri, entry]): AttributeUse => ({ uri, role: 'output', ...entry })),
        ...[...inputs].map(([uri, entry]): AttributeUse => ({ uri, role: 'input', variables: [], ...entry }))
    ].sort(compareUses);
}

/** `writes out1, out2` or `reads 3 times`. */
export function describeAttributeUse(use: AttributeUse): string {
    if (use.role === 'output') {
        return `writes ${use.variables.join(', ')}`;
    }

    return use.count === 1 ? 'reads it' : `reads it ${use.count} times`;
}
