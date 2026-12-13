import type { AnalysisDocument, AssignmentStatement, VariableMappingEntry } from '../language/ast';
import type { AnalysisDiagnostic } from '../language/diagnostics';
import { normalizeAttributePath } from './references';

export type MappingLinkStatus =
    /** The entry maps an existing assignment. */
    | 'linked'
    /** No assignment with the mapped variable name exists. */
    | 'missingAssignment'
    /** The entry is syntactically incomplete. */
    | 'invalid';

export interface MappingLink {
    readonly entry: VariableMappingEntry;
    readonly status: MappingLinkStatus;
    /** The assignment that produces the mapped value (last definition wins). */
    readonly assignment?: AssignmentStatement;
}

export interface MappingAnalysis {
    readonly links: readonly MappingLink[];
    readonly mappingsByAssignment: ReadonlyMap<AssignmentStatement, readonly VariableMappingEntry[]>;
    /** Output attribute (normalized path) to the entries that target it. */
    readonly entriesByOutput: ReadonlyMap<string, readonly VariableMappingEntry[]>;
    readonly diagnostics: readonly AnalysisDiagnostic[];
}

function warning(entry: VariableMappingEntry, code: string, message: string, related: AnalysisDiagnostic['related'] = []): AnalysisDiagnostic {
    return { range: entry.range, severity: 'warning', code, message, source: 'semantic', related };
}

/**
 * Links every `VariableMappingEntry` to its `AssignmentStatement` and reports
 * mapping-level problems. Assignments without mappings are valid
 * intermediate variables and are not reported.
 */
export function linkMappings(document: AnalysisDocument, assignmentsByKey: ReadonlyMap<string, readonly AssignmentStatement[]>): MappingAnalysis {
    const links: MappingLink[] = [];
    const mappingsByAssignment = new Map<AssignmentStatement, VariableMappingEntry[]>();
    const entriesByOutput = new Map<string, VariableMappingEntry[]>();
    const entriesByVariable = new Map<string, VariableMappingEntry[]>();
    const diagnostics: AnalysisDiagnostic[] = [];

    const entries = document.sections.flatMap((section) => (section.kind === 'VariableMappingSection' ? section.entries : []));

    for (const entry of entries) {
        if (entry.variableName === '' || entry.outputAttributePath === '' || entry.separatorRange === undefined) {
            links.push({ entry, status: 'invalid' });
            continue;
        }

        const variable = entry.variableName.toLowerCase();
        const output = normalizeAttributePath(entry.outputAttributePath);
        const sameVariable = entriesByVariable.get(variable) ?? [];
        const exactDuplicate = sameVariable.find((other) => normalizeAttributePath(other.outputAttributePath) === output);

        if (exactDuplicate) {
            diagnostics.push(
                warning(entry, 'duplicate-mapping', `Duplicate mapping of "${entry.variableName}" to "${entry.outputAttributePath}".`, [
                    { range: exactDuplicate.range, message: 'First mapping.' }
                ])
            );
        } else if (sameVariable[0]) {
            diagnostics.push(
                warning(entry, 'variable-mapped-multiple-times', `Variable "${entry.variableName}" is mapped to more than one output attribute.`, [
                    { range: sameVariable[0].range, message: 'Other mapping of this variable.' }
                ])
            );
        }

        sameVariable.push(entry);
        entriesByVariable.set(variable, sameVariable);

        const sameOutput = entriesByOutput.get(output) ?? [];
        const otherVariable = sameOutput.find((other) => other.variableName.toLowerCase() !== variable);

        if (otherVariable) {
            diagnostics.push(
                warning(
                    entry,
                    'output-targeted-multiple-times',
                    `Output attribute "${entry.outputAttributePath}" is targeted by more than one variable ("${otherVariable.variableName}" and "${entry.variableName}").`,
                    [{ range: otherVariable.range, message: 'Other mapping to this output.' }]
                )
            );
        }

        sameOutput.push(entry);
        entriesByOutput.set(output, sameOutput);

        const definitions = assignmentsByKey.get(variable) ?? [];
        const assignment = definitions[definitions.length - 1];

        if (!assignment) {
            diagnostics.push({
                range: entry.variableRange,
                severity: 'error',
                code: 'mapping-missing-assignment',
                message: `Output mapping refers to "${entry.variableName}", but no assignment "${entry.variableName} := ...;" exists.`,
                source: 'semantic'
            });
            links.push({ entry, status: 'missingAssignment' });
            continue;
        }

        const mapped = mappingsByAssignment.get(assignment) ?? [];

        mapped.push(entry);
        mappingsByAssignment.set(assignment, mapped);
        links.push({ entry, status: 'linked', assignment });
    }

    return { links, mappingsByAssignment, entriesByOutput, diagnostics };
}
