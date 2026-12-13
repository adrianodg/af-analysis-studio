import type { AnalysisDocument, DocumentItem, Expression } from './ast';

/**
 * Lossless printer. Document items cover the full source without gaps, so
 * concatenating their exact text reproduces the original document
 * byte-for-byte, including line endings, comments and `<br>` markers.
 */
export function printLossless(document: AnalysisDocument): string {
    return document.items.map(itemText).join('');
}

export function itemText(item: DocumentItem): string {
    return item.raw;
}

/**
 * Compact structural rendering of an expression, used by tests and debug
 * output to make precedence visible: `(+ a (* b c))`.
 */
export function toSExpression(expression: Expression | undefined): string {
    if (!expression) {
        return '<missing>';
    }

    switch (expression.kind) {
        case 'IfExpression':
            return `(if ${toSExpression(expression.condition)} ${toSExpression(expression.thenBranch)} ${toSExpression(expression.elseBranch)})`;
        case 'BinaryExpression':
            return `(${expression.operator} ${toSExpression(expression.left)} ${toSExpression(expression.right)})`;
        case 'UnaryExpression':
            return `(${expression.operator === '-' ? 'neg' : expression.operator === '+' ? 'pos' : 'NOT'} ${toSExpression(expression.operand)})`;
        case 'FunctionCallExpression':
            return `(call ${expression.name}${expression.arguments.map((arg) => ` ${toSExpression(arg)}`).join('')})`;
        case 'IdentifierExpression':
            return expression.name;
        case 'SingleQuotedValue':
            return expression.raw;
        case 'AttributeReferenceExpression':
            return `(attr ${expression.quoted.raw})`;
        case 'DoubleQuotedStringLiteral':
        case 'NumberLiteral':
        case 'BooleanLiteral':
            return expression.raw;
        case 'ParenthesizedExpression':
            return `(paren ${toSExpression(expression.expression)})`;
        case 'TupleExpression':
            return `(tuple${expression.elements.map((element) => ` ${toSExpression(element)}`).join('')})`;
        case 'TupleListExpression':
            return `(tuples${expression.tuples.map((tuple) => ` ${toSExpression(tuple)}`).join('')})`;
        case 'InSetExpression':
            return `(set${expression.elements.map((element) => ` ${toSExpression(element)}`).join('')})`;
        case 'RangeExpression':
            return `(range ${toSExpression(expression.low)} ${expression.operatorText} ${toSExpression(expression.high)})`;
        case 'ErrorNode':
            return '<error>';
    }
}
