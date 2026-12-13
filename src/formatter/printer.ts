import type { BinaryExpression, Expression, IfExpression, Statement } from '../language/ast';
import { concat, group, indent, join, line, softline } from './doc';
import type { Doc } from './doc';

/**
 * Converts expressions and statements to layout documents.
 *
 * Invariants:
 * - Every leaf prints its exact source text, so quote kinds, number
 *   spelling, identifier casing and keyword casing never change.
 * - Parentheses come only from `ParenthesizedExpression` nodes, so the
 *   printed tree is the parsed tree and semantics are preserved.
 */

export function printStatementDoc(statement: Statement): Doc {
    const terminator = statement.semicolonRange ? ';' : '';
    const expression = statement.expression;

    if (statement.kind === 'AssignmentStatement') {
        const prefix = `${statement.name} := `;

        if (!expression) {
            return concat(statement.name, ' :=', terminator);
        }

        // A broken IF chain starts THEN/ELSE at the statement's own column,
        // not aligned under IF: PI System Explorer shows few lines, so
        // continuation lines stay as short and flat as possible.
        return concat(prefix, printExpression(expression), terminator);
    }

    return concat(expression ? printExpression(expression) : '', terminator);
}

export function printExpression(expression: Expression): Doc {
    switch (expression.kind) {
        case 'IdentifierExpression':
            return expression.name;
        case 'NumberLiteral':
        case 'BooleanLiteral':
        case 'SingleQuotedValue':
        case 'DoubleQuotedStringLiteral':
            return expression.raw;
        case 'AttributeReferenceExpression':
            return expression.quoted.raw;
        case 'ErrorNode':
            return expression.raw;
        case 'UnaryExpression': {
            const operand = printExpression(expression.operand);

            return expression.operator === 'NOT' && !expression.invalidOperator
                ? concat(expression.operatorText, ' ', operand)
                : concat(expression.operatorText, operand);
        }
        case 'BinaryExpression':
            return printBinary(expression);
        case 'IfExpression':
            return printIf(expression);
        case 'FunctionCallExpression':
            if (expression.arguments.length === 0) {
                return `${expression.name}()`;
            }

            return concat(expression.name, printDelimitedList(expression.arguments.map(printExpression)));
        case 'ParenthesizedExpression':
            return group(concat('(', indent(concat(softline, printExpression(expression.expression))), softline, ')'));
        case 'TupleExpression':
            return group(concat('(', indent(concat(softline, join(concat(',', line), expression.elements.map(printExpression)))), softline, ')'));
        case 'TupleListExpression':
            return join(' ', expression.tuples.map(printExpression));
        case 'InSetExpression':
            return printDelimitedList(expression.elements.map(printExpression));
        case 'RangeExpression':
            return concat(printExpression(expression.low), expression.operatorText, printExpression(expression.high));
    }
}

/**
 * Parenthesized, comma-separated list. When it does not fit, the items move
 * to one indented line together; only if that line is still too long does
 * each item get its own line:
 *
 *     TimeGT(                         TimeGT(
 *         'Long|Path', ST, END, 0         'Very|Long|Path',
 *     )                                   ...
 */
function printDelimitedList(items: readonly Doc[]): Doc {
    return group(concat('(', indent(concat(softline, group(join(concat(',', line), items)))), softline, ')'));
}

function isLogical(expression: Expression): expression is BinaryExpression {
    return expression.kind === 'BinaryExpression' && (expression.operator === 'AND' || expression.operator === 'OR');
}

/** Flattens a left-nested chain of the same logical operator. */
function flattenLogical(expression: BinaryExpression): { first: Expression; rest: { operatorText: string; operand: Expression }[] } {
    const rest: { operatorText: string; operand: Expression }[] = [];
    let current: Expression = expression;

    while (current.kind === 'BinaryExpression' && current.operator === expression.operator) {
        rest.unshift({ operatorText: current.operatorText, operand: current.right });
        current = current.left;
    }

    return { first: current, rest };
}

/**
 * Logical chains wrap before each operator. Inside an IF condition the
 * continuation lines align with IF/THEN/ELSE; elsewhere they are indented.
 */
function printLogical(expression: BinaryExpression, inCondition: boolean): Doc {
    const { first, rest } = flattenLogical(expression);
    const continuation = rest.map(({ operatorText, operand }) => concat(line, operatorText, ' ', printExpression(operand)));
    const tail = concat(...continuation);

    return group(concat(printExpression(first), inCondition ? tail : indent(tail)));
}

function printBinary(expression: BinaryExpression): Doc {
    if (expression.operator === 'AND' || expression.operator === 'OR') {
        return printLogical(expression, false);
    }

    // Arithmetic and comparisons stay on one line; long statements break at
    // function arguments, parentheses, logical operators and IF clauses.
    return concat(printExpression(expression.left), ' ', expression.operatorText, ' ', printExpression(expression.right));
}

function printCondition(condition: Expression): Doc {
    return isLogical(condition) ? printLogical(condition, true) : printExpression(condition);
}

/** A branch value. Nested IFs are not aligned under their IF keyword. */
function printBranch(keywordText: string, branch: Expression | undefined): Doc {
    return branch ? concat(keywordText, ' ', printExpression(branch)) : keywordText;
}

/**
 * IF chains print inline when they fit within maxLineLength, nested or not.
 * Only when the line would be too long does each clause start a line, at the
 * statement's column rather than aligned under IF:
 *
 *     v1 := if MaxBath > 600
 *     then TagMax('Some|Long|Attribute|Path', 't', '*')
 *     else NoOutput();
 */
function printIf(expression: IfExpression): Doc {
    const parts: Doc[] = [];
    let current: IfExpression = expression;

    for (;;) {
        parts.push(current.ifKeywordText, ' ', group(printCondition(current.condition)));
        parts.push(line, printBranch(current.thenKeywordText ?? 'THEN', current.thenBranch));

        const elseBranch = current.elseBranch;
        const elseKeyword = current.elseKeywordText ?? 'ELSE';

        if (elseBranch?.kind === 'IfExpression') {
            parts.push(line, elseKeyword, ' ');
            current = elseBranch;
            continue;
        }

        parts.push(line, printBranch(elseKeyword, elseBranch));
        break;
    }

    return group(concat(...parts));
}
