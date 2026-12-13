import type { AnalysisDocument, AstNode, DocumentItem, Expression, Statement } from './ast';
import { rangeTouches } from './source';

/** Returns the direct children of a node in source order. */
export function childrenOf(node: AstNode): AstNode[] {
    switch (node.kind) {
        case 'AnalysisDocument':
            return [...node.items];
        case 'VariableMappingSection':
            return [...node.entries];
        case 'AssignmentStatement':
        case 'ExpressionStatement':
            return node.expression ? [node.expression] : [];
        case 'IfExpression':
            return compact([node.condition, node.thenBranch, node.elseBranch]);
        case 'BinaryExpression':
            return [node.left, node.right];
        case 'UnaryExpression':
            return [node.operand];
        case 'FunctionCallExpression':
            return [...node.arguments];
        case 'AttributeReferenceExpression':
            return [node.quoted];
        case 'ParenthesizedExpression':
            return [node.expression];
        case 'TupleExpression':
            return [...node.elements];
        case 'TupleListExpression':
            return [...node.tuples];
        case 'InSetExpression':
            return [...node.elements];
        case 'RangeExpression':
            return [node.low, node.high];
        case 'ErrorNode':
            return [...node.children];
        default:
            return [];
    }
}

function compact<T>(values: readonly (T | undefined)[]): T[] {
    return values.filter((value): value is T => value !== undefined);
}

export interface WalkContext {
    /** Ancestors from the root down to (excluding) the current node. */
    readonly ancestors: readonly AstNode[];
}

/**
 * Depth-first pre-order traversal. Return `false` from the callback to skip
 * the children of the current node.
 */
export function walk(root: AstNode, visit: (node: AstNode, context: WalkContext) => boolean | undefined): void {
    const ancestors: AstNode[] = [];

    const visitNode = (node: AstNode): void => {
        const descend = visit(node, { ancestors });

        if (descend === false) {
            return;
        }

        ancestors.push(node);

        for (const child of childrenOf(node)) {
            visitNode(child);
        }

        ancestors.pop();
    };

    visitNode(root);
}

/** All expression nodes under a statement, in pre-order. */
export function expressionsOf(statement: Statement): Expression[] {
    const result: Expression[] = [];

    if (!statement.expression) {
        return result;
    }

    walk(statement.expression, (node) => {
        if (isExpression(node)) {
            result.push(node);
        }

        return undefined;
    });

    return result;
}

const EXPRESSION_KINDS: ReadonlySet<string> = new Set([
    'IfExpression',
    'BinaryExpression',
    'UnaryExpression',
    'FunctionCallExpression',
    'IdentifierExpression',
    'SingleQuotedValue',
    'AttributeReferenceExpression',
    'DoubleQuotedStringLiteral',
    'NumberLiteral',
    'BooleanLiteral',
    'ParenthesizedExpression',
    'TupleExpression',
    'TupleListExpression',
    'InSetExpression',
    'RangeExpression',
    'ErrorNode'
]);

export function isExpression(node: AstNode): node is Expression {
    return EXPRESSION_KINDS.has(node.kind);
}

export function isStatement(node: AstNode): node is Statement {
    return node.kind === 'AssignmentStatement' || node.kind === 'ExpressionStatement';
}

/** Path from the document to the innermost node touching `offset`. */
export function nodePathAt(document: AnalysisDocument, offset: number): AstNode[] {
    const path: AstNode[] = [document];
    let current: AstNode = document;

    for (;;) {
        const next: AstNode | undefined = childrenOf(current).find((child) => rangeTouches(child.range, offset));

        if (!next) {
            return path;
        }

        path.push(next);
        current = next;
    }
}

export function itemAt(document: AnalysisDocument, offset: number): DocumentItem | undefined {
    return document.items.find((item) => rangeTouches(item.range, offset) && item.kind !== 'WhitespaceTrivia');
}

export function statementAt(document: AnalysisDocument, offset: number): Statement | undefined {
    return document.statements.find((statement) => rangeTouches(statement.range, offset));
}
