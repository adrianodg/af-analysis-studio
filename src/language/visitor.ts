import type {
    AttributeReferenceExpression,
    AstNode,
    BinaryExpression,
    BooleanLiteral,
    DoubleQuotedStringLiteral,
    ErrorNode,
    FunctionCallExpression,
    IdentifierExpression,
    IfExpression,
    InSetExpression,
    NumberLiteral,
    ParenthesizedExpression,
    RangeExpression,
    SingleQuotedValue,
    TupleExpression,
    TupleListExpression,
    UnaryExpression
} from './ast';
import { walk } from './traversal';
import type { WalkContext } from './traversal';

/**
 * Typed visitor. Implement only the callbacks you need; return `false` to
 * skip the children of a node.
 */
export interface ExpressionVisitor {
    IfExpression?(node: IfExpression, context: WalkContext): boolean | undefined;
    BinaryExpression?(node: BinaryExpression, context: WalkContext): boolean | undefined;
    UnaryExpression?(node: UnaryExpression, context: WalkContext): boolean | undefined;
    FunctionCallExpression?(node: FunctionCallExpression, context: WalkContext): boolean | undefined;
    IdentifierExpression?(node: IdentifierExpression, context: WalkContext): boolean | undefined;
    SingleQuotedValue?(node: SingleQuotedValue, context: WalkContext): boolean | undefined;
    AttributeReferenceExpression?(node: AttributeReferenceExpression, context: WalkContext): boolean | undefined;
    DoubleQuotedStringLiteral?(node: DoubleQuotedStringLiteral, context: WalkContext): boolean | undefined;
    NumberLiteral?(node: NumberLiteral, context: WalkContext): boolean | undefined;
    BooleanLiteral?(node: BooleanLiteral, context: WalkContext): boolean | undefined;
    ParenthesizedExpression?(node: ParenthesizedExpression, context: WalkContext): boolean | undefined;
    TupleExpression?(node: TupleExpression, context: WalkContext): boolean | undefined;
    TupleListExpression?(node: TupleListExpression, context: WalkContext): boolean | undefined;
    InSetExpression?(node: InSetExpression, context: WalkContext): boolean | undefined;
    RangeExpression?(node: RangeExpression, context: WalkContext): boolean | undefined;
    ErrorNode?(node: ErrorNode, context: WalkContext): boolean | undefined;
}

export function visit(root: AstNode, visitor: ExpressionVisitor): void {
    walk(root, (node, context) => {
        switch (node.kind) {
            case 'IfExpression':
                return visitor.IfExpression?.(node, context);
            case 'BinaryExpression':
                return visitor.BinaryExpression?.(node, context);
            case 'UnaryExpression':
                return visitor.UnaryExpression?.(node, context);
            case 'FunctionCallExpression':
                return visitor.FunctionCallExpression?.(node, context);
            case 'IdentifierExpression':
                return visitor.IdentifierExpression?.(node, context);
            case 'SingleQuotedValue':
                return visitor.SingleQuotedValue?.(node, context);
            case 'AttributeReferenceExpression':
                return visitor.AttributeReferenceExpression?.(node, context);
            case 'DoubleQuotedStringLiteral':
                return visitor.DoubleQuotedStringLiteral?.(node, context);
            case 'NumberLiteral':
                return visitor.NumberLiteral?.(node, context);
            case 'BooleanLiteral':
                return visitor.BooleanLiteral?.(node, context);
            case 'ParenthesizedExpression':
                return visitor.ParenthesizedExpression?.(node, context);
            case 'TupleExpression':
                return visitor.TupleExpression?.(node, context);
            case 'TupleListExpression':
                return visitor.TupleListExpression?.(node, context);
            case 'InSetExpression':
                return visitor.InSetExpression?.(node, context);
            case 'RangeExpression':
                return visitor.RangeExpression?.(node, context);
            case 'ErrorNode':
                return visitor.ErrorNode?.(node, context);
            default:
                return undefined;
        }
    });
}
