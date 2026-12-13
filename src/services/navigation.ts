import type { SourceRange } from '../language/source';
import { rangeTouches } from '../language/source';
import type { WorkspaceIndex } from '../workspace/workspaceIndex';
import type { DocumentAnalysis } from './documentAnalysis';
import { tokenAt } from './hoverContent';

export interface Location {
    readonly uri: string;
    readonly range: SourceRange;
}

export type NavigationTarget =
    | { readonly kind: 'variable'; readonly key: string; readonly name: string }
    | { readonly kind: 'attribute'; readonly path: string };

/** Identifies the variable or attribute under the cursor. */
export function targetAt(analysis: DocumentAnalysis, offset: number): NavigationTarget | undefined {
    const token = tokenAt(analysis.tokens, offset);

    if (!token) {
        return undefined;
    }

    const { symbols } = analysis;

    switch (token.kind) {
        case 'Identifier': {
            const reference = symbols.variableReferences.find((candidate) => rangeTouches(candidate.range, offset));

            if (reference) {
                return { kind: 'variable', key: reference.key, name: reference.name };
            }

            const assignment = symbols.assignments.find((candidate) => rangeTouches(candidate.nameRange, offset));

            return assignment ? { kind: 'variable', key: assignment.key, name: assignment.name } : undefined;
        }
        case 'MappingVariable':
            return { kind: 'variable', key: token.text.toLowerCase(), name: token.text };
        case 'MappingOutputPath':
            return { kind: 'attribute', path: token.text };
        case 'SingleQuoted': {
            const attribute = symbols.attributeReferences.find((candidate) => rangeTouches(candidate.range, offset) && candidate.kind === 'attribute');

            return attribute ? { kind: 'attribute', path: attribute.value } : undefined;
        }
        default:
            return undefined;
    }
}

/**
 * Definitions: a variable resolves to its assignment; a mapping variable to
 * the mapped assignment; an attribute to the mapped outputs that write it.
 */
export function definitionsAt(analysis: DocumentAnalysis, offset: number, index?: WorkspaceIndex): Location[] {
    const target = targetAt(analysis, offset);
    const { uri, symbols } = analysis;

    if (!target) {
        return [];
    }

    if (target.kind === 'variable') {
        const reference = symbols.variableReferences.find((candidate) => rangeTouches(candidate.range, offset));

        if (reference?.target) {
            return [{ uri, range: reference.target.nameRange }];
        }

        return (symbols.assignmentsByKey.get(target.key) ?? []).map((assignment) => ({ uri, range: assignment.nameRange }));
    }

    const identity = index?.identityFor(uri, target.path);

    return identity && index ? index.writersOf(identity).map((writer) => ({ uri: writer.uri, range: writer.range })) : [];
}

/** References: every use of a variable in its document, or of an attribute in the workspace. */
export function referencesAt(analysis: DocumentAnalysis, offset: number, includeDeclaration: boolean, index?: WorkspaceIndex): Location[] {
    const target = targetAt(analysis, offset);
    const { uri, symbols } = analysis;

    if (!target) {
        return [];
    }

    if (target.kind === 'variable') {
        const locations: Location[] = symbols.variableReferences.filter((ref) => ref.key === target.key).map((ref) => ({ uri, range: ref.range }));

        if (includeDeclaration) {
            locations.push(
                ...(symbols.assignmentsByKey.get(target.key) ?? []).map((assignment) => ({ uri, range: assignment.nameRange })),
                ...symbols.mappings.links.filter((link) => link.entry.variableName.toLowerCase() === target.key).map((link) => ({ uri, range: link.entry.variableRange }))
            );
        }

        return sortLocations(locations);
    }

    const identity = index?.identityFor(uri, target.path);

    if (!identity || !index) {
        return symbols.attributeReferences
            .filter((ref) => ref.kind === 'attribute' && ref.path.normalized === target.path.trim().toLowerCase())
            .map((ref) => ({ uri, range: ref.range }));
    }

    const locations: Location[] = index.findAttributeReferences(identity).map((ref) => ({ uri: ref.uri, range: ref.range }));

    if (includeDeclaration) {
        locations.push(...index.writersOf(identity).map((writer) => ({ uri: writer.uri, range: writer.range })));
    }

    return sortLocations(locations);
}

function sortLocations(locations: Location[]): Location[] {
    return locations.sort((a, b) => a.uri.localeCompare(b.uri) || a.range.start - b.range.start);
}
