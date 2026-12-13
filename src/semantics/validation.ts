import type { AnalysisDocument, AssignmentStatement } from '../language/ast';
import type { AnalysisDiagnostic } from '../language/diagnostics';
import { BANG_EQUALS_MESSAGE, isModOperatorName, parenthesizedOnlyFunction } from '../language/syntax';
import { visit } from '../language/visitor';
import type { SymbolTable } from './symbols';

function semantic(
    range: AnalysisDiagnostic['range'],
    severity: AnalysisDiagnostic['severity'],
    code: string,
    message: string,
    related?: AnalysisDiagnostic['related']
): AnalysisDiagnostic {
    return { range, severity, code, message, source: 'semantic', ...(related ? { related } : {}) };
}

export interface ValidationOptions {
    /**
     * Report calls to functions the registry does not know. Off when the
     * function reference is missing or empty, because then every call would
     * be unknown.
     */
    readonly reportUndefinedFunctions?: boolean;
}

/** Semantic diagnostics derived from the AST and symbol table. */
export function validateSemantics(document: AnalysisDocument, symbols: SymbolTable, options: ValidationOptions = {}): AnalysisDiagnostic[] {
    const reportUndefinedFunctions = options.reportUndefinedFunctions ?? true;
    const diagnostics: AnalysisDiagnostic[] = [...symbols.mappings.diagnostics];

    for (const call of symbols.functionCalls) {
        if (call.info) {
            const semantics = call.info.semantics;
            const count = call.node.arguments.length;

            if (semantics?.minArguments !== undefined && count < semantics.minArguments) {
                diagnostics.push(
                    semantic(call.node.range, 'warning', 'argument-count', `${call.info.name} expects at least ${semantics.minArguments} argument(s) but received ${count}.`)
                );
            } else if (semantics?.maxArguments !== undefined && count > semantics.maxArguments) {
                diagnostics.push(
                    semantic(call.node.range, 'warning', 'argument-count', `${call.info.name} expects at most ${semantics.maxArguments} argument(s) but received ${count}.`)
                );
            }

            continue;
        }

        if (!reportUndefinedFunctions) {
            continue;
        }

        const hint = isModOperatorName(call.name) ? ' Mod is an infix operator: write "x Mod y".' : '';

        diagnostics.push(semantic(call.range, 'warning', 'undefined-function', `Undefined PI Analysis function: ${call.name}.${hint}`));
    }

    for (const bare of symbols.bareControlFunctions) {
        const name = parenthesizedOnlyFunction(bare.name) ?? bare.name;

        diagnostics.push(semantic(bare.range, 'error', 'missing-parentheses', `${name} is a function and requires parentheses: use ${name}().`));
    }

    for (const reference of symbols.variableReferences) {
        switch (reference.status) {
            case 'definedLater':
                diagnostics.push(
                    semantic(
                        reference.range,
                        'warning',
                        'variable-defined-later',
                        `Variable "${reference.name}" is used before it is defined. PI AF evaluates assignments in order.`,
                        reference.target ? [{ range: reference.target.nameRange, message: 'Defined here.' }] : undefined
                    )
                );
                break;
            case 'self':
                diagnostics.push(
                    semantic(reference.range, 'warning', 'self-reference', `Variable "${reference.name}" refers to itself before it has a value.`)
                );
                break;
            case 'undefined':
                diagnostics.push(
                    semantic(
                        reference.range,
                        'warning',
                        'undefined-variable',
                        `Unknown variable "${reference.name}". Attribute references must be enclosed in single quotes.`
                    )
                );
                break;
            case 'resolved':
                break;
        }
    }

    for (const [, definitions] of symbols.assignmentsByKey) {
        const [first, ...rest] = definitions;

        if (!first) {
            continue;
        }

        for (const duplicate of rest) {
            diagnostics.push(
                semantic(duplicate.nameRange, 'warning', 'duplicate-assignment', `Variable "${duplicate.name}" is assigned more than once.`, [
                    { range: first.nameRange, message: 'First assignment.' }
                ])
            );
        }
    }

    for (const reference of symbols.attributeReferences) {
        if (reference.kind === 'ambiguous') {
            diagnostics.push(
                semantic(
                    reference.range,
                    'hint',
                    'ambiguous-single-quoted',
                    `${reference.raw} may be a PI time expression or an attribute reference.`
                )
            );
        }
    }

    for (const statement of document.statements) {
        if (statement.expression) {
            visit(statement.expression, {
                BinaryExpression(node) {
                    if (node.operator === '!=' && !node.invalidOperator) {
                        diagnostics.push(semantic(node.operatorRange, 'warning', 'bang-equals', BANG_EQUALS_MESSAGE));
                    }

                    return undefined;
                }
            });
        }

        // `x = 1;` in a multi-statement document is almost always a typo for `:=`.
        const expression = statement.expression;

        if (
            statement.kind === 'ExpressionStatement'
            && document.statements.length > 1
            && expression?.kind === 'BinaryExpression'
            && expression.operator === '='
            && expression.left.kind === 'IdentifierExpression'
        ) {
            diagnostics.push(
                semantic(expression.operatorRange, 'warning', 'equals-instead-of-assign', `"=" compares values. Use ":=" to assign "${expression.left.name}".`)
            );
        }
    }

    return diagnostics;
}

export function isMappedOutput(symbols: SymbolTable, statement: AssignmentStatement): boolean {
    return (symbols.mappings.mappingsByAssignment.get(statement)?.length ?? 0) > 0;
}
