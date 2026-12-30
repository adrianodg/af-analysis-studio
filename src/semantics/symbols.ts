import type {
    AnalysisDocument,
    AssignmentStatement,
    AttributeReferenceExpression,
    Expression,
    FunctionCallExpression,
    IdentifierExpression,
    SingleQuotedValue,
    Statement,
    TimeRuleConfigField,
    VariableMappingEntry
} from '../language/ast';
import type { SourceRange } from '../language/source';
import type { AccessKind, ArgumentRole } from '../metadata/functionMetadata';
import type { FunctionInfo, FunctionRegistry } from '../metadata/functionRegistry';
import { linkMappings } from './mappings';
import type { MappingAnalysis } from './mappings';
import { attributeStatus, classifySingleQuoted, parseAttributePath } from './references';
import type { AttributePath, ClassificationReason, ResolutionStatus, SingleQuotedKind } from './references';

export interface AssignmentSymbol {
    readonly name: string;
    /** Case-insensitive lookup key. Never used for display. */
    readonly key: string;
    readonly statement: AssignmentStatement;
    readonly nameRange: SourceRange;
    /** Order among all statements of the document. */
    readonly order: number;
    /** Output mappings that target this assignment, in mapping order. */
    readonly mappings: readonly VariableMappingEntry[];
    readonly role: 'intermediate' | 'mappedOutput';
}

/** Where a reference occurs. */
export interface ReferenceContext {
    readonly statement: Statement;
    /** Inside the condition of an IF expression (control dependency). */
    readonly inCondition: boolean;
    /** Name of the function whose argument this value is, if direct. */
    readonly functionName?: string;
    readonly argumentIndex?: number;
    readonly role?: ArgumentRole;
    /** How attribute data is accessed at this position. */
    readonly access: AccessKind;
}

export type VariableReferenceStatus =
    | 'resolved'
    /** Only defined by a later statement; PI AF evaluates rows in order. */
    | 'definedLater'
    /** Refers to the statement's own assignment with no earlier definition. */
    | 'self'
    | 'undefined';

export interface VariableReference {
    readonly name: string;
    readonly key: string;
    readonly range: SourceRange;
    readonly node: IdentifierExpression;
    readonly status: VariableReferenceStatus;
    readonly target?: AssignmentSymbol;
    readonly context: ReferenceContext;
}

export interface FunctionCallSymbol {
    readonly name: string;
    readonly key: string;
    readonly range: SourceRange;
    readonly node: FunctionCallExpression;
    readonly info?: FunctionInfo;
    readonly context: ReferenceContext;
}

export interface SingleQuotedSymbol {
    readonly node: SingleQuotedValue | AttributeReferenceExpression;
    readonly raw: string;
    readonly value: string;
    readonly range: SourceRange;
    readonly kind: SingleQuotedKind;
    readonly reason: ClassificationReason;
    readonly context: ReferenceContext;
}

export interface AttributeReference extends SingleQuotedSymbol {
    readonly kind: 'attribute' | 'ambiguous';
    readonly status: ResolutionStatus;
    readonly path: AttributePath;
}

export interface TimeValue extends SingleQuotedSymbol {
    readonly kind: 'time';
}

/** A bare `Exit` / `NoOutput` without parentheses. */
export interface BareControlFunction {
    readonly name: string;
    readonly node: IdentifierExpression;
    readonly range: SourceRange;
}

export interface ScheduleMetadata {
    readonly outputTime?: string;
    readonly timeRule?: string;
    readonly timeRuleConfig?: string;
    readonly timeRuleConfigFields: readonly TimeRuleConfigField[];
}

export interface SymbolTable {
    readonly assignments: readonly AssignmentSymbol[];
    readonly assignmentsByKey: ReadonlyMap<string, readonly AssignmentSymbol[]>;
    readonly variableReferences: readonly VariableReference[];
    readonly functionCalls: readonly FunctionCallSymbol[];
    /** Attribute references, including ambiguous single-quoted values. */
    readonly attributeReferences: readonly AttributeReference[];
    readonly timeValues: readonly TimeValue[];
    readonly bareControlFunctions: readonly BareControlFunction[];
    readonly mappings: MappingAnalysis;
    readonly schedule: ScheduleMetadata;
}

export function variableKey(name: string): string {
    return name.toLowerCase();
}

export function buildSymbolTable(document: AnalysisDocument, registry: FunctionRegistry): SymbolTable {
    const assignmentStatements = document.statements.filter((s): s is AssignmentStatement => s.kind === 'AssignmentStatement');
    const preliminaryByKey = new Map<string, AssignmentStatement[]>();

    for (const statement of assignmentStatements) {
        const key = variableKey(statement.name);
        const list = preliminaryByKey.get(key) ?? [];

        list.push(statement);
        preliminaryByKey.set(key, list);
    }

    const mappings = linkMappings(document, preliminaryByKey);
    const assignments: AssignmentSymbol[] = assignmentStatements.map((statement) => {
        const entries = mappings.mappingsByAssignment.get(statement) ?? [];

        return {
            name: statement.name,
            key: variableKey(statement.name),
            statement,
            nameRange: statement.nameRange,
            order: statement.index,
            mappings: entries,
            role: entries.length > 0 ? 'mappedOutput' : 'intermediate'
        };
    });

    const assignmentsByKey = new Map<string, AssignmentSymbol[]>();

    for (const symbol of assignments) {
        const list = assignmentsByKey.get(symbol.key) ?? [];

        list.push(symbol);
        assignmentsByKey.set(symbol.key, list);
    }

    const collector = new ReferenceCollector(registry, assignmentsByKey);

    for (const statement of document.statements) {
        if (statement.expression) {
            collector.visit(statement.expression, { statement, inCondition: false, access: 'current' });
        }
    }

    return {
        assignments,
        assignmentsByKey,
        variableReferences: collector.variableReferences,
        functionCalls: collector.functionCalls,
        attributeReferences: collector.attributeReferences,
        timeValues: collector.timeValues,
        bareControlFunctions: collector.bareControlFunctions,
        mappings,
        schedule: scheduleOf(document)
    };
}

function scheduleOf(document: AnalysisDocument): ScheduleMetadata {
    let outputTime: string | undefined;
    let timeRule: string | undefined;
    let timeRuleConfig: string | undefined;
    let timeRuleConfigFields: readonly TimeRuleConfigField[] = [];

    for (const section of document.sections) {
        switch (section.kind) {
            case 'AnalysisOutputTimeSection':
                outputTime ??= section.value;
                break;
            case 'TimeRuleMetadata':
                timeRule ??= section.value;
                break;
            case 'TimeRuleConfigMetadata':
                if (timeRuleConfig === undefined) {
                    timeRuleConfig = section.value;
                    timeRuleConfigFields = section.fields;
                }

                break;
            default:
                break;
        }
    }

    return {
        ...(outputTime !== undefined ? { outputTime } : {}),
        ...(timeRule !== undefined ? { timeRule } : {}),
        ...(timeRuleConfig !== undefined ? { timeRuleConfig } : {}),
        timeRuleConfigFields
    };
}

class ReferenceCollector {
    public readonly variableReferences: VariableReference[] = [];
    public readonly functionCalls: FunctionCallSymbol[] = [];
    public readonly attributeReferences: AttributeReference[] = [];
    public readonly timeValues: TimeValue[] = [];
    public readonly bareControlFunctions: BareControlFunction[] = [];

    public constructor(
        private readonly registry: FunctionRegistry,
        private readonly assignmentsByKey: ReadonlyMap<string, readonly AssignmentSymbol[]>
    ) {}

    public visit(expression: Expression, context: ReferenceContext): void {
        switch (expression.kind) {
            case 'IfExpression':
                this.visit(expression.condition, this.nested(context, true));

                if (expression.thenBranch) {
                    this.visit(expression.thenBranch, this.nested(context, context.inCondition));
                }

                if (expression.elseBranch) {
                    this.visit(expression.elseBranch, this.nested(context, context.inCondition));
                }

                return;
            case 'BinaryExpression':
                this.visit(expression.left, this.nested(context, context.inCondition));
                this.visit(expression.right, this.nested(context, context.inCondition));
                return;
            case 'UnaryExpression':
                this.visit(expression.operand, this.nested(context, context.inCondition));
                return;
            case 'ParenthesizedExpression':
                // Parentheses keep the direct-argument role: TagVal(('att1')).
                this.visit(expression.expression, context);
                return;
            case 'FunctionCallExpression':
                this.visitCall(expression, context);
                return;
            case 'IdentifierExpression':
                this.visitIdentifier(expression, context);
                return;
            case 'SingleQuotedValue':
                this.visitSingleQuoted(expression, expression, context);
                return;
            case 'AttributeReferenceExpression':
                this.visitSingleQuoted(expression, expression.quoted, context);
                return;
            case 'TupleExpression':
                expression.elements.forEach((element) => {
                    this.visit(element, this.nested(context, context.inCondition));
                });
                return;
            case 'TupleListExpression':
                expression.tuples.forEach((tuple) => {
                    this.visit(tuple, this.nested(context, context.inCondition));
                });
                return;
            case 'InSetExpression':
                expression.elements.forEach((element) => {
                    this.visit(element, this.nested(context, context.inCondition));
                });
                return;
            case 'RangeExpression':
                this.visit(expression.low, this.nested(context, context.inCondition));
                this.visit(expression.high, this.nested(context, context.inCondition));
                return;
            case 'ErrorNode':
                expression.children.forEach((child) => {
                    this.visit(child, this.nested(context, context.inCondition));
                });
                return;
            case 'DoubleQuotedStringLiteral':
            case 'NumberLiteral':
            case 'BooleanLiteral':
                return;
        }
    }

    /** Context for a child that is not a direct function argument. */
    private nested(context: ReferenceContext, inCondition: boolean): ReferenceContext {
        return { statement: context.statement, inCondition, access: 'current' };
    }

    private visitCall(call: FunctionCallExpression, context: ReferenceContext): void {
        const info = this.registry.get(call.name);

        this.functionCalls.push({
            name: call.name,
            key: call.name.toLowerCase(),
            range: call.nameRange,
            node: call,
            ...(info ? { info } : {}),
            context
        });

        const access = this.registry.accessOf(call.name);

        call.arguments.forEach((argument, argumentIndex) => {
            const role = this.registry.roleOf(call.name, argumentIndex, call.arguments.length);

            this.visit(argument, {
                statement: context.statement,
                inCondition: context.inCondition,
                functionName: call.name,
                argumentIndex,
                role,
                access: role === 'attribute' ? access : 'current'
            });
        });
    }

    private visitIdentifier(node: IdentifierExpression, context: ReferenceContext): void {
        if (node.name.startsWith('$')) {
            // `$val` placeholders inside FilterData/MapData predicates.
            return;
        }

        const lower = node.name.toLowerCase();

        if ((lower === 'exit' || lower === 'nooutput') && !this.assignmentsByKey.has(lower)) {
            this.bareControlFunctions.push({ name: node.name, node, range: node.range });
            return;
        }

        const key = variableKey(node.name);
        const definitions = this.assignmentsByKey.get(key) ?? [];
        const order = context.statement.index;
        const earlier = definitions.filter((definition) => definition.order < order);
        const latestEarlier = earlier[earlier.length - 1];
        const self = definitions.find((definition) => definition.order === order);
        const later = definitions.find((definition) => definition.order > order);
        let status: VariableReferenceStatus;
        let target: AssignmentSymbol | undefined;

        if (latestEarlier) {
            status = 'resolved';
            target = latestEarlier;
        } else if (self) {
            status = 'self';
            target = self;
        } else if (later) {
            status = 'definedLater';
            target = later;
        } else {
            status = 'undefined';
        }

        this.variableReferences.push({
            name: node.name,
            key,
            range: node.range,
            node,
            status,
            ...(target ? { target } : {}),
            context
        });
    }

    private visitSingleQuoted(node: SingleQuotedValue | AttributeReferenceExpression, quoted: SingleQuotedValue, context: ReferenceContext): void {
        const classification = classifySingleQuoted(quoted.value, context.role);
        const base = {
            node,
            raw: quoted.raw,
            value: quoted.value,
            range: quoted.range,
            reason: classification.reason,
            context
        };

        if (classification.kind === 'time') {
            this.timeValues.push({ ...base, kind: 'time' });
            return;
        }

        const path = parseAttributePath(quoted.value);

        this.attributeReferences.push({
            ...base,
            kind: classification.kind,
            path,
            status: classification.kind === 'ambiguous' ? 'ambiguous' : attributeStatus(path, quoted.closed)
        });
    }
}
