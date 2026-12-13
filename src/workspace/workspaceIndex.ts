import type { SourceRange } from '../language/source';
import type { AccessKind } from '../metadata/functionMetadata';
import type { DependencyEndpoint, DependencyKind } from '../semantics/dependencies';
import { parseAttributePath } from '../semantics/references';
import type { ResolutionStatus } from '../semantics/references';
import type { DocumentAnalysis } from '../services/documentAnalysis';
import { attributeIdentity } from './context';
import type { AnalysisContext, AttributeIdentity } from './context';

export type GraphNodeId = string;

export interface VariableNode {
    readonly id: GraphNodeId;
    readonly kind: 'variable';
    readonly uri: string;
    readonly name: string;
    readonly range: SourceRange;
    readonly mappedOutputs: readonly string[];
}

export interface ExpressionNode {
    readonly id: GraphNodeId;
    readonly kind: 'expression';
    readonly uri: string;
    readonly index: number;
    readonly range: SourceRange;
}

export interface AttributeNode {
    readonly id: GraphNodeId;
    readonly kind: 'attribute';
    readonly identity: AttributeIdentity;
}

export type GraphNode = VariableNode | ExpressionNode | AttributeNode;

export interface GraphEdge {
    readonly id: string;
    readonly kind: DependencyKind;
    readonly from: GraphNodeId;
    readonly to: GraphNodeId;
    /** Document and range of the reference or mapping that created the edge. */
    readonly uri: string;
    readonly range: SourceRange;
    readonly access: AccessKind;
    readonly functionName?: string;
    readonly inCondition: boolean;
}

export interface AttributeReferenceLocation {
    readonly identity: AttributeIdentity;
    readonly uri: string;
    readonly range: SourceRange;
    readonly raw: string;
    readonly status: ResolutionStatus;
    readonly access: AccessKind;
    readonly readerNodeId: GraphNodeId;
}

export interface OutputLocation {
    readonly identity: AttributeIdentity;
    readonly uri: string;
    readonly variable: string;
    readonly variableNodeId: GraphNodeId;
    readonly range: SourceRange;
}

/** Single-quoted values that might be attributes; never merged into the graph. */
export interface UncertainReferenceLocation {
    readonly uri: string;
    readonly range: SourceRange;
    readonly raw: string;
}

export interface TraversalStep {
    readonly node: GraphNode;
    readonly depth: number;
    /** The edge that reached this node. */
    readonly via: GraphEdge;
}

export interface TraversalOptions {
    /** Follow edges beyond the first hop. Default true. */
    readonly transitive?: boolean;
    /** Restrict to these dependency kinds. Default: all. */
    readonly kinds?: readonly DependencyKind[];
}

interface DocumentContribution {
    readonly uri: string;
    readonly version: number;
    readonly context: AnalysisContext;
    readonly ownNodes: readonly GraphNode[];
    readonly edges: readonly GraphEdge[];
    readonly attributeReferences: readonly AttributeReferenceLocation[];
    readonly outputs: readonly OutputLocation[];
    readonly uncertain: readonly UncertainReferenceLocation[];
}

export function variableNodeId(uri: string, name: string, definitionStart: number): GraphNodeId {
    return `var:${uri}#${name.toLowerCase()}@${definitionStart}`;
}

export function attributeNodeId(identity: AttributeIdentity): GraphNodeId {
    return `attr:${identity.key}`;
}

/**
 * Workspace-wide semantic index over per-document analyses.
 *
 * Each document contributes nodes and edges; updating or removing a
 * document replaces only its own contribution. Attribute nodes are shared
 * between documents and disappear when no edge refers to them anymore, so
 * renamed or deleted analyses leave no stale references.
 */
export class WorkspaceIndex {
    private readonly contributions = new Map<string, DocumentContribution>();
    private readonly nodes = new Map<GraphNodeId, GraphNode>();
    private readonly edges = new Map<string, GraphEdge>();
    private readonly outgoing = new Map<GraphNodeId, Set<string>>();
    private readonly incoming = new Map<GraphNodeId, Set<string>>();
    private readonly attributeRefCount = new Map<GraphNodeId, number>();

    public update(analysis: DocumentAnalysis, context: AnalysisContext): void {
        this.remove(analysis.uri);

        const contribution = this.contributionOf(analysis, context);

        this.contributions.set(analysis.uri, contribution);

        for (const node of contribution.ownNodes) {
            this.nodes.set(node.id, node);
        }

        for (const edge of contribution.edges) {
            this.addEdge(edge);
        }
    }

    public remove(uri: string): boolean {
        const contribution = this.contributions.get(uri);

        if (!contribution) {
            return false;
        }

        for (const edge of contribution.edges) {
            this.removeEdge(edge);
        }

        for (const node of contribution.ownNodes) {
            this.nodes.delete(node.id);
            this.outgoing.delete(node.id);
            this.incoming.delete(node.id);
        }

        this.contributions.delete(uri);

        return true;
    }

    /** Moves a document to a new URI (file rename), re-indexing its content. */
    public rename(oldUri: string, analysis: DocumentAnalysis, context: AnalysisContext): void {
        this.remove(oldUri);
        this.update(analysis, context);
    }

    public has(uri: string): boolean {
        return this.contributions.has(uri);
    }

    public documents(): string[] {
        return [...this.contributions.keys()].sort();
    }

    public contextOf(uri: string): AnalysisContext | undefined {
        return this.contributions.get(uri)?.context;
    }

    public getNode(id: GraphNodeId): GraphNode | undefined {
        return this.nodes.get(id);
    }

    public allNodes(): GraphNode[] {
        return [...this.nodes.values()];
    }

    public allEdges(): GraphEdge[] {
        return [...this.edges.values()];
    }

    public identityFor(uri: string, attributePath: string): AttributeIdentity | undefined {
        const context = this.contributions.get(uri)?.context;

        return context ? attributeIdentity(parseAttributePath(attributePath), context) : undefined;
    }

    /** Every active (non-comment, non-ambiguous) reference to an attribute. */
    public findAttributeReferences(identity: AttributeIdentity): AttributeReferenceLocation[] {
        return [...this.contributions.values()].flatMap((c) => c.attributeReferences.filter((ref) => ref.identity.key === identity.key));
    }

    /** Analyses (document URIs) that read an attribute. */
    public analysesReading(identity: AttributeIdentity): string[] {
        return [...new Set(this.findAttributeReferences(identity).map((ref) => ref.uri))].sort();
    }

    /** Assignments that are mapped to an output attribute. */
    public writersOf(identity: AttributeIdentity): OutputLocation[] {
        return [...this.contributions.values()].flatMap((c) => c.outputs.filter((output) => output.identity.key === identity.key));
    }

    /** Downstream analyses that read the output attribute written by a mapping. */
    public readersOfOutput(uri: string, outputPath: string): string[] {
        const identity = this.identityFor(uri, outputPath);

        return identity ? this.analysesReading(identity) : [];
    }

    public uncertainReferences(uri?: string): UncertainReferenceLocation[] {
        const sources = uri ? [this.contributions.get(uri)].filter((c): c is DocumentContribution => c !== undefined) : [...this.contributions.values()];

        return sources.flatMap((c) => c.uncertain);
    }

    /** Variable nodes for a name in a document, in definition order. */
    public variableNodes(uri: string, name: string): VariableNode[] {
        const contribution = this.contributions.get(uri);
        const key = name.toLowerCase();

        return (contribution?.ownNodes ?? []).filter((node): node is VariableNode => node.kind === 'variable' && node.name.toLowerCase() === key);
    }

    public upstream(start: GraphNodeId, options: TraversalOptions = {}): TraversalStep[] {
        return this.traverse(start, 'upstream', options);
    }

    public downstream(start: GraphNodeId, options: TraversalOptions = {}): TraversalStep[] {
        return this.traverse(start, 'downstream', options);
    }

    /**
     * Strongly connected components with more than one node, or with a
     * self-loop. Each cycle lists node IDs in a stable order.
     */
    public findCycles(): GraphNodeId[][] {
        const indexOf = new Map<GraphNodeId, number>();
        const lowLink = new Map<GraphNodeId, number>();
        const onStack = new Set<GraphNodeId>();
        const stack: GraphNodeId[] = [];
        const cycles: GraphNodeId[][] = [];
        let counter = 0;

        const successors = (id: GraphNodeId): GraphNodeId[] =>
            [...(this.outgoing.get(id) ?? [])].map((edgeId) => this.edges.get(edgeId)?.to).filter((to): to is GraphNodeId => to !== undefined);

        // Iterative Tarjan to stay safe on large graphs.
        for (const root of [...this.nodes.keys()].sort()) {
            if (indexOf.has(root)) {
                continue;
            }

            const work: { id: GraphNodeId; next: GraphNodeId[]; position: number }[] = [];
            const open = (id: GraphNodeId): void => {
                indexOf.set(id, counter);
                lowLink.set(id, counter);
                counter += 1;
                stack.push(id);
                onStack.add(id);
                work.push({ id, next: successors(id), position: 0 });
            };

            open(root);

            while (work.length > 0) {
                const frame = work[work.length - 1];

                if (!frame) {
                    break;
                }

                if (frame.position < frame.next.length) {
                    const successor = frame.next[frame.position];

                    frame.position += 1;

                    if (successor === undefined) {
                        continue;
                    }

                    if (!indexOf.has(successor)) {
                        open(successor);
                    } else if (onStack.has(successor)) {
                        lowLink.set(frame.id, Math.min(lowLink.get(frame.id) ?? 0, indexOf.get(successor) ?? 0));
                    }

                    continue;
                }

                work.pop();

                const parent = work[work.length - 1];

                if (parent) {
                    lowLink.set(parent.id, Math.min(lowLink.get(parent.id) ?? 0, lowLink.get(frame.id) ?? 0));
                }

                if (lowLink.get(frame.id) === indexOf.get(frame.id)) {
                    const component: GraphNodeId[] = [];
                    let member: GraphNodeId | undefined;

                    do {
                        member = stack.pop();

                        if (member !== undefined) {
                            onStack.delete(member);
                            component.push(member);
                        }
                    } while (member !== undefined && member !== frame.id);

                    const selfLoop = component.length === 1 && successors(frame.id).includes(frame.id);

                    if (component.length > 1 || selfLoop) {
                        cycles.push(component.sort());
                    }
                }
            }
        }

        return cycles.sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
    }

    // -----------------------------------------------------------------------

    private traverse(start: GraphNodeId, direction: 'upstream' | 'downstream', options: TraversalOptions): TraversalStep[] {
        const transitive = options.transitive ?? true;
        const kinds = options.kinds ? new Set(options.kinds) : undefined;
        const visited = new Set<GraphNodeId>([start]);
        const result: TraversalStep[] = [];
        let frontier: GraphNodeId[] = [start];
        let depth = 0;

        while (frontier.length > 0 && (transitive || depth === 0)) {
            depth += 1;

            const next: GraphNodeId[] = [];

            for (const id of frontier) {
                const edgeIds = (direction === 'upstream' ? this.incoming : this.outgoing).get(id) ?? new Set<string>();

                for (const edgeId of [...edgeIds].sort()) {
                    const edge = this.edges.get(edgeId);

                    if (!edge || (kinds && !kinds.has(edge.kind))) {
                        continue;
                    }

                    const neighbour = direction === 'upstream' ? edge.from : edge.to;

                    if (visited.has(neighbour)) {
                        continue;
                    }

                    visited.add(neighbour);

                    const node = this.nodes.get(neighbour);

                    if (node) {
                        result.push({ node, depth, via: edge });
                        next.push(neighbour);
                    }
                }
            }

            frontier = next;
        }

        return result;
    }

    private addEdge(edge: GraphEdge): void {
        this.edges.set(edge.id, edge);
        setOf(this.outgoing, edge.from).add(edge.id);
        setOf(this.incoming, edge.to).add(edge.id);

        for (const endpoint of [edge.from, edge.to]) {
            if (endpoint.startsWith('attr:')) {
                this.attributeRefCount.set(endpoint, (this.attributeRefCount.get(endpoint) ?? 0) + 1);
            }
        }
    }

    private removeEdge(edge: GraphEdge): void {
        this.edges.delete(edge.id);
        this.outgoing.get(edge.from)?.delete(edge.id);
        this.incoming.get(edge.to)?.delete(edge.id);

        for (const endpoint of [edge.from, edge.to]) {
            if (!endpoint.startsWith('attr:')) {
                continue;
            }

            const remaining = (this.attributeRefCount.get(endpoint) ?? 1) - 1;

            if (remaining <= 0) {
                this.attributeRefCount.delete(endpoint);
                this.nodes.delete(endpoint);
                this.outgoing.delete(endpoint);
                this.incoming.delete(endpoint);
            } else {
                this.attributeRefCount.set(endpoint, remaining);
            }
        }
    }

    private contributionOf(analysis: DocumentAnalysis, context: AnalysisContext): DocumentContribution {
        const { uri, symbols, dependencies } = analysis;
        const ownNodes: GraphNode[] = [];
        const edges: GraphEdge[] = [];

        for (const assignment of symbols.assignments) {
            ownNodes.push({
                id: variableNodeId(uri, assignment.name, assignment.nameRange.start),
                kind: 'variable',
                uri,
                name: assignment.name,
                range: assignment.nameRange,
                mappedOutputs: assignment.mappings.map((mapping) => mapping.outputAttributePath)
            });
        }

        for (const statement of analysis.document.statements) {
            if (statement.kind === 'ExpressionStatement') {
                ownNodes.push({ id: `expr:${uri}#${statement.index}`, kind: 'expression', uri, index: statement.index, range: statement.range });
            }
        }

        const nodeIdOf = (endpoint: DependencyEndpoint): GraphNodeId => {
            switch (endpoint.type) {
                case 'variable':
                    return variableNodeId(uri, endpoint.name, endpoint.range.start);
                case 'expression':
                    return `expr:${uri}#${endpoint.index}`;
                case 'attribute': {
                    const identity = attributeIdentity(endpoint.path, context);
                    const id = attributeNodeId(identity);

                    if (!this.nodes.has(id)) {
                        this.nodes.set(id, { id, kind: 'attribute', identity });
                    }

                    return id;
                }
            }
        };

        dependencies.edges.forEach((edge, index) => {
            edges.push({
                id: `${uri}#${index}`,
                kind: edge.kind,
                from: nodeIdOf(edge.from),
                to: nodeIdOf(edge.to),
                uri,
                range: edge.range,
                access: edge.access,
                ...(edge.functionName ? { functionName: edge.functionName } : {}),
                inCondition: edge.inCondition
            });
        });

        const attributeReferences: AttributeReferenceLocation[] = symbols.attributeReferences
            .filter((ref) => ref.kind === 'attribute' && ref.status !== 'unresolved')
            .map((ref) => {
                const statement = ref.context.statement;
                const readerNodeId =
                    statement.kind === 'AssignmentStatement'
                        ? variableNodeId(uri, statement.name, statement.nameRange.start)
                        : `expr:${uri}#${statement.index}`;

                return {
                    identity: attributeIdentity(ref.path, context),
                    uri,
                    range: ref.range,
                    raw: ref.raw,
                    status: ref.status,
                    access: ref.context.access,
                    readerNodeId
                };
            });

        const outputs: OutputLocation[] = symbols.mappings.links.flatMap((link) => {
            if (link.status !== 'linked' || !link.assignment) {
                return [];
            }

            return [
                {
                    identity: attributeIdentity(parseAttributePath(link.entry.outputAttributePath), context),
                    uri,
                    variable: link.assignment.name,
                    variableNodeId: variableNodeId(uri, link.assignment.name, link.assignment.nameRange.start),
                    range: link.entry.outputAttributeRange
                }
            ];
        });

        return {
            uri,
            version: analysis.version,
            context,
            ownNodes,
            edges,
            attributeReferences,
            outputs,
            uncertain: dependencies.uncertain.map((ref) => ({ uri, range: ref.range, raw: ref.raw }))
        };
    }
}

function setOf(map: Map<GraphNodeId, Set<string>>, key: GraphNodeId): Set<string> {
    let set = map.get(key);

    if (!set) {
        set = new Set<string>();
        map.set(key, set);
    }

    return set;
}
