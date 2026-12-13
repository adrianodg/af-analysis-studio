import type { Statement } from '../language/ast';
import type { SourceRange } from '../language/source';
import { isHistoricalAccess } from '../metadata/functionMetadata';
import type { AccessKind } from '../metadata/functionMetadata';
import { parseAttributePath } from './references';
import type { AttributePath, ResolutionStatus } from './references';
import type { AttributeReference, ReferenceContext, SymbolTable } from './symbols';

/**
 * Dependency kinds are modelled separately:
 * - data: a value flows into an expression
 * - control: the value decides an IF branch
 * - temporal: historical/summary data access, or a value used as a time bound
 * - output: an assignment is written to an output attribute by a mapping
 */
export type DependencyKind = 'data' | 'control' | 'temporal' | 'output';

export interface VariableEndpoint {
    readonly type: 'variable';
    readonly key: string;
    readonly name: string;
    /** Definition site of the variable. */
    readonly range: SourceRange;
}

export interface AttributeEndpoint {
    readonly type: 'attribute';
    readonly path: AttributePath;
    readonly status: ResolutionStatus;
    readonly range: SourceRange;
}

/** A bare expression statement (single-expression analysis) has no name. */
export interface ExpressionEndpoint {
    readonly type: 'expression';
    readonly index: number;
    readonly range: SourceRange;
}

export type DependencyEndpoint = VariableEndpoint | AttributeEndpoint | ExpressionEndpoint;

export interface DependencyEdge {
    readonly kind: DependencyKind;
    /** Upstream end: the value that is read. */
    readonly from: DependencyEndpoint;
    /** Downstream end: the assignment or output that depends on it. */
    readonly to: DependencyEndpoint;
    /** Source location of the reference or mapping that creates the edge. */
    readonly range: SourceRange;
    readonly access: AccessKind;
    readonly functionName?: string;
    readonly inCondition: boolean;
}

export interface DocumentDependencies {
    readonly edges: readonly DependencyEdge[];
    /** Ambiguous single-quoted values, kept out of the graph on purpose. */
    readonly uncertain: readonly AttributeReference[];
}

function consumerOf(statement: Statement): DependencyEndpoint {
    if (statement.kind === 'AssignmentStatement') {
        return { type: 'variable', key: statement.name.toLowerCase(), name: statement.name, range: statement.nameRange };
    }

    return { type: 'expression', index: statement.index, range: statement.range };
}

function kindFor(context: ReferenceContext, access: AccessKind): DependencyKind {
    if (isHistoricalAccess(access) || context.role === 'time' || context.role === 'interval') {
        return 'temporal';
    }

    return context.inCondition ? 'control' : 'data';
}

export function extractDependencies(symbols: SymbolTable): DocumentDependencies {
    const edges: DependencyEdge[] = [];
    const uncertain: AttributeReference[] = [];

    for (const reference of symbols.variableReferences) {
        if (!reference.target) {
            continue;
        }

        edges.push({
            kind: kindFor(reference.context, reference.context.access),
            from: { type: 'variable', key: reference.target.key, name: reference.target.name, range: reference.target.nameRange },
            to: consumerOf(reference.context.statement),
            range: reference.range,
            access: reference.context.access,
            ...(reference.context.functionName ? { functionName: reference.context.functionName } : {}),
            inCondition: reference.context.inCondition
        });
    }

    for (const reference of symbols.attributeReferences) {
        if (reference.kind === 'ambiguous') {
            uncertain.push(reference);
            continue;
        }

        if (reference.status === 'unresolved') {
            continue;
        }

        edges.push({
            kind: kindFor(reference.context, reference.context.access),
            from: { type: 'attribute', path: reference.path, status: reference.status, range: reference.range },
            to: consumerOf(reference.context.statement),
            range: reference.range,
            access: reference.context.access,
            ...(reference.context.functionName ? { functionName: reference.context.functionName } : {}),
            inCondition: reference.context.inCondition
        });
    }

    for (const link of symbols.mappings.links) {
        if (link.status !== 'linked' || !link.assignment) {
            continue;
        }

        const path = parseAttributePath(link.entry.outputAttributePath);

        edges.push({
            kind: 'output',
            from: { type: 'variable', key: link.assignment.name.toLowerCase(), name: link.assignment.name, range: link.assignment.nameRange },
            to: {
                type: 'attribute',
                path,
                status: path.isAbsolute && !path.hasSubstitution ? 'resolved' : 'relative',
                range: link.entry.outputAttributeRange
            },
            range: link.entry.range,
            access: 'current',
            inCondition: false
        });
    }

    return { edges, uncertain };
}
