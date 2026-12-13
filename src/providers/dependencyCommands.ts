import * as vscode from 'vscode';
import { rangeTouches } from '../language/source';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { targetAt } from '../services/navigation';
import type { GraphNode, GraphNodeId, TraversalStep, WorkspaceIndex } from '../workspace/workspaceIndex';
import { attributeNodeId, variableNodeId } from '../workspace/workspaceIndex';
import { isPiAnalysisDocument, toInput, toOffset } from './convert';
import type { LocationConverter } from './navigationProvider';

interface StepItem extends vscode.QuickPickItem {
    readonly step: TraversalStep;
}

function nodeLabel(node: GraphNode): string {
    switch (node.kind) {
        case 'variable':
            return node.name;
        case 'attribute':
            return `'${node.identity.path}'`;
        case 'expression':
            return `expression #${node.index + 1}`;
    }
}

function nodeFile(node: GraphNode): string {
    return node.kind === 'attribute' ? `attribute (${node.identity.certainty})` : vscode.workspace.asRelativePath(vscode.Uri.parse(node.uri), false);
}

function startNode(cache: DocumentAnalysisCache, index: WorkspaceIndex, editor: vscode.TextEditor): GraphNodeId | undefined {
    const analysis = cache.get(toInput(editor.document));
    const offset = toOffset(analysis, editor.selection.active);
    const target = targetAt(analysis, offset);

    if (!target) {
        return undefined;
    }

    if (target.kind === 'attribute') {
        const identity = index.identityFor(analysis.uri, target.path);

        return identity ? attributeNodeId(identity) : undefined;
    }

    const reference = analysis.symbols.variableReferences.find((candidate) => rangeTouches(candidate.range, offset));
    const definition = reference?.target ?? analysis.symbols.assignmentsByKey.get(target.key)?.at(-1);

    return definition ? variableNodeId(analysis.uri, definition.name, definition.nameRange.start) : undefined;
}

async function showTraversal(
    cache: DocumentAnalysisCache,
    index: WorkspaceIndex,
    locations: LocationConverter,
    direction: 'upstream' | 'downstream'
): Promise<void> {
    const editor = vscode.window.activeTextEditor;

    if (!editor || !isPiAnalysisDocument(editor.document)) {
        void vscode.window.showInformationMessage('Open a PI Analysis document and place the cursor on a variable or attribute.');
        return;
    }

    const start = startNode(cache, index, editor);

    if (!start) {
        void vscode.window.showInformationMessage('Place the cursor on a variable, mapping or attribute reference.');
        return;
    }

    const steps = direction === 'upstream' ? index.upstream(start) : index.downstream(start);

    if (steps.length === 0) {
        void vscode.window.showInformationMessage(`No ${direction} dependencies found.`);
        return;
    }

    const items: StepItem[] = steps.map((step) => ({
        label: `${'  '.repeat(step.depth - 1)}${nodeLabel(step.node)}`,
        description: `${step.via.kind}${step.via.functionName ? ` via ${step.via.functionName}` : ''} · depth ${step.depth}`,
        detail: nodeFile(step.node),
        step
    }));

    const picked = await vscode.window.showQuickPick(items, { title: `${direction === 'upstream' ? 'Upstream' : 'Downstream'} dependencies`, matchOnDescription: true });

    if (picked) {
        const location = await locations.toVsLocation({ uri: picked.step.via.uri, range: picked.step.via.range });

        await vscode.window.showTextDocument(location.uri, { selection: location.range });
    }
}

async function showCycles(index: WorkspaceIndex): Promise<void> {
    const cycles = index.findCycles();

    if (cycles.length === 0) {
        void vscode.window.showInformationMessage('No circular dependencies found.');
        return;
    }

    await vscode.window.showQuickPick(
        cycles.map((cycle, position) => ({
            label: `Cycle ${position + 1}`,
            detail: cycle.map((id) => {
                const node = index.getNode(id);

                return node ? nodeLabel(node) : id;
            }).join(' → ')
        })),
        { title: 'Circular dependencies' }
    );
}

export function registerDependencyCommands(cache: DocumentAnalysisCache, index: WorkspaceIndex, locations: LocationConverter): vscode.Disposable[] {
    return [
        vscode.commands.registerCommand('piAnalysis.showUpstream', () => showTraversal(cache, index, locations, 'upstream')),
        vscode.commands.registerCommand('piAnalysis.showDownstream', () => showTraversal(cache, index, locations, 'downstream')),
        vscode.commands.registerCommand('piAnalysis.showCycles', () => showCycles(index))
    ];
}
