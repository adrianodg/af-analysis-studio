import type {
    AnalysisDocument,
    AnalysisOutputTimeSection,
    AssignmentStatement,
    BinaryOperator,
    CommentTrivia,
    DocumentItem,
    ErrorNode,
    Expression,
    ExpressionStatement,
    FunctionCallExpression,
    HtmlBreakTrivia,
    IfExpression,
    InSetExpression,
    MetadataHeaderLine,
    MetadataSection,
    RangeExpression,
    Statement,
    TimeRuleConfigField,
    TimeRuleConfigMetadata,
    TimeRuleMetadata,
    TupleExpression,
    UnaryOperator,
    VariableMappingEntry,
    VariableMappingSection,
    WhitespaceTrivia
} from './ast';
import { syntaxError, syntaxWarning } from './diagnostics';
import type { AnalysisDiagnostic } from './diagnostics';
import { createRange } from './source';
import type { SourceRange } from './source';
import { invalidOperatorInfo, isModOperatorName, metadataKeyOrder, toBooleanLiteral } from './syntax';
import { isComment, isTrivia } from './token';
import type { Token, TokenKind } from './token';
import { tokenize } from './tokenizer';

export interface ParseResult {
    readonly text: string;
    readonly tokens: readonly Token[];
    readonly document: AnalysisDocument;
    readonly diagnostics: readonly AnalysisDiagnostic[];
}

/**
 * Parses a complete `.piafexp` document. Never throws for user input:
 * malformed text produces `ErrorNode`s and diagnostics.
 */
export function parseDocument(text: string, tokens: readonly Token[] = tokenize(text)): ParseResult {
    const parser = new Parser(text, tokens);

    try {
        return parser.parse();
    } catch (error: unknown) {
        // Defensive: an internal defect must not break editor features.
        const message = error instanceof Error ? error.message : String(error);
        const range = createRange(0, text.length);
        const errorNode: ErrorNode = { kind: 'ErrorNode', range, message, raw: text, children: [] };

        return {
            text,
            tokens,
            document: {
                kind: 'AnalysisDocument',
                range,
                items: text.length > 0 ? [errorNode] : [],
                sections: [],
                statements: [],
                comments: [],
                htmlBreaks: []
            },
            diagnostics: [syntaxError(range, 'internal-parser-error', `Internal parser error: ${message}`)]
        };
    }
}

/** Parses a single expression (no statements or metadata). */
export function parseExpressionText(text: string): { expression: Expression | undefined; diagnostics: readonly AnalysisDiagnostic[] } {
    const result = parseDocument(text);
    const statement = result.document.statements[0];

    return { expression: statement?.expression, diagnostics: result.diagnostics };
}

interface InfixInfo {
    readonly operator: BinaryOperator;
    readonly bindingPower: number;
    readonly rightAssociative: boolean;
    readonly invalid: boolean;
}

/**
 * Binding powers, lowest to highest, as required by the specification:
 * OR < AND < comparison/IN < additive < multiplicative < `^` < unary.
 */
const BP_OR = 10;
const BP_AND = 20;
const BP_COMPARISON = 30;
const BP_ADDITIVE = 40;
const BP_MULTIPLICATIVE = 50;
const BP_POWER = 60;
const BP_UNARY = 70;
const MAX_DEPTH = 400;

const INFIX_BY_KIND: Partial<Record<TokenKind, InfixInfo>> = {
    Equals: { operator: '=', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    NotEquals: { operator: '<>', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    BangEquals: { operator: '!=', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    Less: { operator: '<', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    Greater: { operator: '>', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    LessEqual: { operator: '<=', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    GreaterEqual: { operator: '>=', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false },
    Plus: { operator: '+', bindingPower: BP_ADDITIVE, rightAssociative: false, invalid: false },
    Minus: { operator: '-', bindingPower: BP_ADDITIVE, rightAssociative: false, invalid: false },
    Star: { operator: '*', bindingPower: BP_MULTIPLICATIVE, rightAssociative: false, invalid: false },
    Slash: { operator: '/', bindingPower: BP_MULTIPLICATIVE, rightAssociative: false, invalid: false },
    Caret: { operator: '^', bindingPower: BP_POWER, rightAssociative: true, invalid: false }
};

const INFIX_BY_KEYWORD: Readonly<Record<string, InfixInfo>> = {
    OR: { operator: 'OR', bindingPower: BP_OR, rightAssociative: false, invalid: false },
    AND: { operator: 'AND', bindingPower: BP_AND, rightAssociative: false, invalid: false },
    IN: { operator: 'IN', bindingPower: BP_COMPARISON, rightAssociative: false, invalid: false }
};

const MOD_INFIX: InfixInfo = { operator: 'MOD', bindingPower: BP_MULTIPLICATIVE, rightAssociative: false, invalid: false };

function bindingPowerOf(operator: BinaryOperator): number {
    switch (operator) {
        case 'OR':
            return BP_OR;
        case 'AND':
            return BP_AND;
        case '+':
        case '-':
            return BP_ADDITIVE;
        case '*':
        case '/':
        case 'MOD':
            return BP_MULTIPLICATIVE;
        case '^':
            return BP_POWER;
        default:
            return BP_COMPARISON;
    }
}

class Parser {
    private pos = 0;
    private readonly diagnostics: AnalysisDiagnostic[] = [];
    private readonly items: DocumentItem[] = [];
    private readonly sections: MetadataSection[] = [];
    private readonly statements: Statement[] = [];
    private readonly comments: CommentTrivia[] = [];
    private readonly htmlBreaks: HtmlBreakTrivia[] = [];

    // Per-statement state.
    private statementTokensConsumed = 0;
    private interiorTrivia = false;
    private lastConsumedEnd = 0;
    private depth = 0;
    private lastStatement: Statement | undefined;
    private lastStatementEnd = -1;

    public constructor(private readonly text: string, private readonly tokens: readonly Token[]) {}

    public parse(): ParseResult {
        while (this.current().kind !== 'EndOfFile') {
            const token = this.current();

            switch (token.kind) {
                case 'Whitespace':
                case 'Newline':
                    this.parseWhitespace();
                    break;
                case 'LineComment':
                case 'BlockComment':
                    this.parseComment();
                    break;
                case 'HtmlBreak':
                    this.parseHtmlBreaks();
                    break;
                case 'MetadataPrefix':
                    this.parseMetadataLine();
                    break;
                default:
                    this.parseStatement();
                    break;
            }
        }

        this.validateSectionOrder();

        return {
            text: this.text,
            tokens: this.tokens,
            document: {
                kind: 'AnalysisDocument',
                range: createRange(0, this.text.length),
                items: this.items,
                sections: this.sections,
                statements: this.statements,
                comments: this.comments,
                htmlBreaks: this.htmlBreaks
            },
            diagnostics: this.diagnostics
        };
    }

    // -----------------------------------------------------------------------
    // Token navigation
    // -----------------------------------------------------------------------

    private current(): Token {
        return this.tokenAt(this.pos);
    }

    private tokenAt(index: number): Token {
        const token = this.tokens[Math.min(index, this.tokens.length - 1)];

        if (!token) {
            throw new Error('Token stream is empty; tokenize() always appends EndOfFile.');
        }

        return token;
    }

    private significantIndex(from: number): number {
        let index = from;

        while (index < this.tokens.length - 1 && isTrivia(this.tokenAt(index))) {
            index += 1;
        }

        return index;
    }

    /** Next significant token in statement context (trivia skipped). */
    private peek(offset = 0): Token {
        let index = this.significantIndex(this.pos);

        for (let step = 0; step < offset; step += 1) {
            index = this.significantIndex(index + 1);
        }

        return this.tokenAt(index);
    }

    /** Consumes the next significant token, recording interior trivia. */
    private consume(): Token {
        const index = this.significantIndex(this.pos);

        if (this.statementTokensConsumed > 0) {
            for (let skipped = this.pos; skipped < index; skipped += 1) {
                const trivia = this.tokenAt(skipped);

                if (isComment(trivia) || trivia.kind === 'HtmlBreak') {
                    this.interiorTrivia = true;

                    if (isComment(trivia)) {
                        this.comments.push(this.commentNode(trivia));
                    }
                }
            }
        }

        const token = this.tokenAt(index);

        if (token.kind !== 'EndOfFile') {
            this.pos = index + 1;
            this.statementTokensConsumed += 1;
            this.lastConsumedEnd = token.range.end;
        }

        return token;
    }

    private isKeyword(token: Token, keyword: string): boolean {
        return token.kind === 'Keyword' && token.keyword === keyword;
    }

    private startsStatement(index: number): boolean {
        const token = this.tokenAt(index);

        return token.kind === 'Identifier' && this.tokenAt(this.significantIndex(index + 1)).kind === 'Assign';
    }

    /** Whether a newline or `<br>` separates the current position from the next significant token. */
    private lineBreakBeforeNext(): boolean {
        const index = this.significantIndex(this.pos);

        for (let scan = this.pos; scan < index; scan += 1) {
            const kind = this.tokenAt(scan).kind;

            if (kind === 'Newline' || kind === 'HtmlBreak') {
                return true;
            }
        }

        return false;
    }

    // -----------------------------------------------------------------------
    // Trivia items
    // -----------------------------------------------------------------------

    private parseWhitespace(): void {
        const start = this.current().range.start;
        let lineBreaks = 0;

        while (this.current().kind === 'Whitespace' || this.current().kind === 'Newline') {
            if (this.current().kind === 'Newline') {
                lineBreaks += 1;
            }

            this.pos += 1;
        }

        const end = this.current().range.start;
        const node: WhitespaceTrivia = {
            kind: 'WhitespaceTrivia',
            range: createRange(start, end),
            raw: this.text.slice(start, end),
            lineBreaks
        };

        this.items.push(node);
    }

    private commentNode(token: Token, trailingOf?: Statement): CommentTrivia {
        const closed = token.closed ?? true;

        if (!closed) {
            this.diagnostics.push(syntaxError(token.range, 'unclosed-comment', 'Unclosed block comment.'));
        }

        return {
            kind: 'CommentTrivia',
            range: token.range,
            raw: token.text,
            style: token.commentStyle ?? 'line',
            closed,
            ...(trailingOf ? { trailingOf } : {})
        };
    }

    private parseComment(): void {
        const token = this.current();
        const trailingOf = this.lastStatement && this.onSameLineAfter(this.lastStatementEnd, token.range.start)
            ? this.lastStatement
            : undefined;
        const node = this.commentNode(token, trailingOf);

        this.pos += 1;
        this.items.push(node);
        this.comments.push(node);
    }

    private onSameLineAfter(end: number, start: number): boolean {
        if (end < 0 || start < end) {
            return false;
        }

        const between = this.text.slice(end, start);

        return !/[\r\n]/.test(between) && between.trim() === '';
    }

    private parseHtmlBreaks(): void {
        const markers: SourceRange[] = [];
        const start = this.current().range.start;

        while (this.current().kind === 'HtmlBreak') {
            markers.push(this.current().range);
            this.pos += 1;
        }

        const end = markers[markers.length - 1]?.end ?? start;
        const node: HtmlBreakTrivia = {
            kind: 'HtmlBreakTrivia',
            range: createRange(start, end),
            raw: this.text.slice(start, end),
            markers
        };

        this.items.push(node);
        this.htmlBreaks.push(node);
    }

    // -----------------------------------------------------------------------
    // Metadata
    // -----------------------------------------------------------------------

    /** Index just past the last token of the line that starts at `from`. */
    private lineTokenEnd(from: number): number {
        let index = from;

        while (index < this.tokens.length - 1) {
            const kind = this.tokenAt(index).kind;

            if (kind === 'Newline' || kind === 'EndOfFile') {
                break;
            }

            index += 1;
        }

        return index;
    }

    private parseMetadataLine(): void {
        const lineStart = this.pos;
        const lineEnd = this.lineTokenEnd(lineStart);
        const keyToken = this.tokens.slice(lineStart, lineEnd).find((token) => token.kind === 'MetadataKey');

        if (!keyToken?.metadataKey) {
            // A mapping line without a preceding section header. The tokenizer
            // only produces these after a mapping header, so this is defensive.
            const entryTokens = this.tokens.slice(lineStart, lineEnd);
            const range = createRange(this.tokenAt(lineStart).range.start, this.tokenAt(lineEnd).range.start);
            const errorNode: ErrorNode = {
                kind: 'ErrorNode',
                range,
                message: 'Variable mapping entry outside of an AnalysisRuleVariableMapping section.',
                raw: entryTokens.map((token) => token.text).join(''),
                children: []
            };

            this.diagnostics.push(syntaxError(range, 'orphan-mapping', errorNode.message));
            this.items.push(errorNode);
            this.pos = lineEnd;
            return;
        }

        const header = this.headerLine(lineStart, lineEnd);

        this.pos = lineEnd;

        switch (header.key) {
            case 'AnalysisRuleVariableMapping':
                this.addSection(this.parseMappingSection(header));
                break;
            case 'AnalysisOutputTime': {
                const node: AnalysisOutputTimeSection = {
                    kind: 'AnalysisOutputTimeSection',
                    range: header.range,
                    header,
                    value: header.value,
                    raw: header.raw
                };

                this.addSection(node);
                break;
            }
            case 'TimeRule': {
                const node: TimeRuleMetadata = {
                    kind: 'TimeRuleMetadata',
                    range: header.range,
                    header,
                    value: header.value,
                    raw: header.raw
                };

                if (header.value === '') {
                    this.diagnostics.push(syntaxWarning(header.range, 'empty-time-rule', 'TimeRule has no value.'));
                }

                this.addSection(node);
                break;
            }
            case 'TimeRuleConfigString': {
                const node: TimeRuleConfigMetadata = {
                    kind: 'TimeRuleConfigMetadata',
                    range: header.range,
                    header,
                    value: header.value,
                    fields: parseTimeRuleConfigFields(header.value, header.valueRange?.start ?? header.range.end),
                    raw: header.raw
                };

                this.addSection(node);
                break;
            }
        }
    }

    private headerLine(lineStart: number, lineEnd: number): MetadataHeaderLine {
        const lineTokens = this.tokens.slice(lineStart, lineEnd);
        const keyToken = lineTokens.find((token) => token.kind === 'MetadataKey');
        const colonToken = lineTokens.find((token) => token.kind === 'MetadataColon');
        const valueToken = lineTokens.find((token) => token.kind === 'MetadataValue');
        const start = this.tokenAt(lineStart).range.start;
        const end = this.tokenAt(lineEnd).range.start;

        if (!keyToken?.metadataKey || !colonToken) {
            throw new Error('Metadata header line without key or colon.');
        }

        return {
            key: keyToken.metadataKey,
            rawKey: keyToken.text,
            keyRange: keyToken.range,
            colonRange: colonToken.range,
            value: valueToken?.text ?? '',
            ...(valueToken ? { valueRange: valueToken.range } : {}),
            raw: this.text.slice(start, end),
            range: createRange(start, end)
        };
    }

    private addSection(section: MetadataSection): void {
        const duplicate = this.sections.find((existing) => existing.kind === section.kind);

        if (duplicate) {
            this.diagnostics.push({
                ...syntaxWarning(section.header.keyRange, 'duplicate-metadata-section', `Duplicate ${section.header.key} metadata section.`),
                related: [{ range: duplicate.header.keyRange, message: 'First declared here.' }]
            });
        }

        this.sections.push(section);
        this.items.push(section);
    }

    private validateSectionOrder(): void {
        let highest = -1;
        let highestSection: MetadataSection | undefined;

        for (const section of this.sections) {
            const order = metadataKeyOrder(section.header.key);

            if (order < highest && highestSection) {
                this.diagnostics.push(
                    syntaxWarning(
                        section.header.keyRange,
                        'metadata-order',
                        `${section.header.key} should appear before ${highestSection.header.key} to match the exporter layout.`
                    )
                );
            } else {
                highest = order;
                highestSection = section;
            }
        }
    }

    private parseMappingSection(header: MetadataHeaderLine): VariableMappingSection {
        const entries: VariableMappingEntry[] = [];
        const comments: CommentTrivia[] = [];
        let sectionEnd = header.range.end;
        let committedPos = this.pos;

        for (;;) {
            let scan = committedPos;
            const pendingComments: CommentTrivia[] = [];

            for (;;) {
                const kind = this.tokenAt(scan).kind;

                if (kind === 'Whitespace' || kind === 'Newline') {
                    scan += 1;
                } else if (kind === 'LineComment') {
                    pendingComments.push(this.commentNode(this.tokenAt(scan)));
                    scan += 1;
                } else {
                    break;
                }
            }

            const next = this.tokenAt(scan);
            const lineEnd = this.lineTokenEnd(scan);
            const isMappingLine = next.kind === 'MetadataPrefix'
                && this.tokens.slice(scan, lineEnd).some((token) => token.kind === 'MappingVariable' || token.kind === 'MappingSeparator');

            if (!isMappingLine) {
                break;
            }

            comments.push(...pendingComments);
            entries.push(...this.parseMappingLine(scan, lineEnd, entries.length));
            sectionEnd = this.tokenAt(lineEnd).range.start;
            committedPos = lineEnd;
        }

        this.pos = committedPos;
        this.comments.push(...comments);

        const range = createRange(header.range.start, sectionEnd);

        return {
            kind: 'VariableMappingSection',
            range,
            header,
            entries,
            comments,
            raw: this.text.slice(range.start, range.end)
        };
    }

    private parseMappingLine(lineStart: number, lineEnd: number, firstIndex: number): VariableMappingEntry[] {
        const entries: VariableMappingEntry[] = [];
        let variable: Token | undefined;
        let separator: Token | undefined;
        let path: Token | undefined;
        let segmentStart: number | undefined;

        const finish = (terminator: Token | undefined): void => {
            if (!variable && !separator && !path) {
                if (terminator) {
                    this.diagnostics.push(syntaxWarning(terminator.range, 'empty-mapping', 'Empty variable mapping entry.'));
                }

                return;
            }

            const start = segmentStart ?? terminator?.range.start ?? 0;
            const end = terminator?.range.end ?? path?.range.end ?? separator?.range.end ?? variable?.range.end ?? start;
            const anchor = separator?.range.start ?? variable?.range.end ?? start;
            const variableRange = variable?.range ?? createRange(anchor, anchor);
            const pathAnchor = separator?.range.end ?? variable?.range.end ?? start;
            const outputAttributeRange = path?.range ?? createRange(pathAnchor, pathAnchor);
            const range = createRange(start, end);

            if (!separator) {
                this.diagnostics.push(
                    syntaxError(range, 'malformed-mapping', 'Malformed variable mapping. Expected "variable||output attribute path;".')
                );
            } else if (!variable) {
                this.diagnostics.push(syntaxError(range, 'mapping-missing-variable', 'Variable mapping is missing the source variable name.'));
            } else if (!path) {
                this.diagnostics.push(syntaxError(range, 'mapping-missing-output', `Variable mapping for "${variable.text}" is missing the output attribute path.`));
            }

            if (!terminator && separator) {
                this.diagnostics.push(syntaxWarning(range, 'mapping-missing-semicolon', 'Variable mapping entry should end with ";".'));
            }

            entries.push({
                kind: 'VariableMappingEntry',
                range,
                variableName: variable?.text ?? '',
                variableRange,
                ...(separator ? { separatorRange: separator.range } : {}),
                outputAttributePath: path?.text ?? '',
                outputAttributeRange,
                ...(terminator ? { semicolonRange: terminator.range } : {}),
                index: firstIndex + entries.length
            });
        };

        for (let index = lineStart; index < lineEnd; index += 1) {
            const token = this.tokenAt(index);

            switch (token.kind) {
                case 'MappingVariable':
                    if (variable || separator || path) {
                        finish(undefined);
                        separator = undefined;
                        path = undefined;
                    }

                    variable = token;
                    segmentStart = token.range.start;
                    break;
                case 'MappingSeparator':
                    separator = token;
                    segmentStart ??= token.range.start;
                    break;
                case 'MappingOutputPath':
                    path = token;
                    segmentStart ??= token.range.start;
                    break;
                case 'MappingTerminator':
                    finish(token);
                    variable = undefined;
                    separator = undefined;
                    path = undefined;
                    segmentStart = undefined;
                    break;
                default:
                    break;
            }
        }

        finish(undefined);

        return entries;
    }

    // -----------------------------------------------------------------------
    // Statements
    // -----------------------------------------------------------------------

    private parseStatement(): void {
        this.statementTokensConsumed = 0;
        this.interiorTrivia = false;
        this.depth = 0;

        const errorsBefore = this.diagnostics.filter((d) => d.severity === 'error').length;
        const first = this.peek();
        const start = first.range.start;
        let statement: Statement;
        let expression: Expression | undefined;
        let semicolonRange: SourceRange | undefined;
        let recovered: ErrorNode | undefined;

        if (first.kind === 'Identifier' && this.peek(1).kind === 'Assign') {
            const nameToken = this.consume();
            const operatorToken = this.consume();

            if (this.atExpressionEnd()) {
                this.diagnostics.push(
                    syntaxError(operatorToken.range, 'missing-expression', `Expected an expression after ":=" in the assignment to "${nameToken.text}".`)
                );
            } else {
                expression = this.parseExpression(0);
            }

            ({ semicolonRange, recovered } = this.parseTerminator(false));

            const end = Math.max(this.lastConsumedEnd, start);
            const node: AssignmentStatement = {
                kind: 'AssignmentStatement',
                range: createRange(start, end),
                name: nameToken.text,
                nameRange: nameToken.range,
                operatorRange: operatorToken.range,
                ...(expression ? { expression } : {}),
                ...(semicolonRange ? { semicolonRange } : {}),
                raw: this.text.slice(start, end),
                index: this.statements.length,
                hasInteriorTrivia: this.interiorTrivia,
                hasSyntaxErrors: false,
                ...(recovered ? { recovered } : {})
            };

            statement = node;
        } else {
            expression = this.parseExpression(0);
            // A document consisting of one bare expression (a single-expression
            // analysis) does not need a terminating semicolon.
            ({ semicolonRange, recovered } = this.parseTerminator(this.statements.length === 0));

            const end = Math.max(this.lastConsumedEnd, start);
            const node: ExpressionStatement = {
                kind: 'ExpressionStatement',
                range: createRange(start, end),
                expression,
                ...(semicolonRange ? { semicolonRange } : {}),
                raw: this.text.slice(start, end),
                index: this.statements.length,
                hasInteriorTrivia: this.interiorTrivia,
                hasSyntaxErrors: false,
                ...(recovered ? { recovered } : {})
            };

            statement = node;
        }

        const errorsAfter = this.diagnostics.filter((d) => d.severity === 'error').length;
        const finalStatement: Statement = { ...statement, hasSyntaxErrors: errorsAfter > errorsBefore };

        // Guarantee progress even when nothing could be consumed.
        if (this.statementTokensConsumed === 0) {
            const token = this.current();

            this.pos += 1;
            this.lastConsumedEnd = token.range.end;
        }

        this.statements.push(finalStatement);
        this.items.push(finalStatement);
        this.lastStatement = finalStatement;
        this.lastStatementEnd = finalStatement.range.end;
    }

    private atExpressionEnd(): boolean {
        const next = this.peek();

        return next.kind === 'Semicolon'
            || next.kind === 'EndOfFile'
            || this.startsStatement(this.significantIndex(this.pos));
    }

    private parseTerminator(allowBareFinalExpression: boolean): { semicolonRange?: SourceRange; recovered?: ErrorNode } {
        const next = this.peek();

        if (next.kind === 'Semicolon') {
            return { semicolonRange: this.consume().range };
        }

        if (next.kind === 'EndOfFile' || this.startsStatement(this.significantIndex(this.pos)) || this.lineBreakBeforeNext()) {
            const anchor = createRange(this.lastConsumedEnd, this.lastConsumedEnd);
            const isLastStatement = next.kind === 'EndOfFile';

            if (isLastStatement && allowBareFinalExpression) {
                return {};
            }

            this.diagnostics.push(
                isLastStatement
                    ? syntaxWarning(anchor, 'missing-semicolon', 'Statement is not terminated by ";".')
                    : syntaxError(anchor, 'missing-semicolon', 'Expected ";" to terminate the statement.')
            );

            return {};
        }

        // Unexpected tokens on the same line: synchronise at ';', the start of
        // the next assignment, a <br> marker, or end of file.
        const skipped: Token[] = [];

        for (;;) {
            const token = this.peek();

            if (token.kind === 'EndOfFile' || this.startsStatement(this.significantIndex(this.pos))) {
                break;
            }

            if (skipped.length > 0 && this.lineBreakBeforeNext()) {
                break;
            }

            if (token.kind === 'Semicolon') {
                break;
            }

            skipped.push(this.consume());
        }

        const firstSkipped = skipped[0];
        const lastSkipped = skipped[skipped.length - 1];
        let recovered: ErrorNode | undefined;

        if (firstSkipped && lastSkipped) {
            const range = createRange(firstSkipped.range.start, lastSkipped.range.end);

            recovered = {
                kind: 'ErrorNode',
                range,
                message: `Unexpected "${firstSkipped.text}".`,
                raw: this.text.slice(range.start, range.end),
                children: []
            };
            this.diagnostics.push(syntaxError(range, 'unexpected-token', `Unexpected "${firstSkipped.text}". Expected an operator or ";".`));
        }

        if (this.peek().kind === 'Semicolon') {
            return { semicolonRange: this.consume().range, ...(recovered ? { recovered } : {}) };
        }

        return recovered ? { recovered } : {};
    }

    // -----------------------------------------------------------------------
    // Expressions (Pratt parser)
    // -----------------------------------------------------------------------

    private parseExpression(minBindingPower: number): Expression {
        this.depth += 1;

        try {
            if (this.depth > MAX_DEPTH) {
                return this.errorAtNext('Expression is nested too deeply.', true);
            }

            let left = this.parsePrefix();

            for (;;) {
                const infix = this.infixInfo();

                if (!infix || infix.bindingPower <= minBindingPower) {
                    break;
                }

                const operatorToken = this.consume();
                let right: Expression;

                if (infix.operator === 'IN') {
                    right = this.parseInSet();
                } else {
                    const nextMin = infix.rightAssociative ? infix.bindingPower - 1 : infix.bindingPower;

                    right = this.atOperandEnd()
                        ? this.errorAtNext(`Expected an expression after "${operatorToken.text}".`, false)
                        : this.parseExpression(nextMin);
                }

                if (infix.invalid) {
                    const info = invalidOperatorInfo(operatorToken.text);

                    if (info) {
                        this.diagnostics.push(syntaxWarning(operatorToken.range, 'invalid-operator', info.message));
                    }
                }

                left = {
                    kind: 'BinaryExpression',
                    range: createRange(left.range.start, Math.max(right.range.end, operatorToken.range.end)),
                    operator: infix.operator,
                    operatorText: operatorToken.text,
                    operatorRange: operatorToken.range,
                    ...(infix.invalid ? { invalidOperator: true } : {}),
                    left,
                    right
                };
            }

            return left;
        } finally {
            this.depth -= 1;
        }
    }

    private infixInfo(): InfixInfo | undefined {
        const token = this.peek();
        const byKind = INFIX_BY_KIND[token.kind];

        if (byKind) {
            return byKind;
        }

        if (token.kind === 'Keyword' && token.keyword) {
            return INFIX_BY_KEYWORD[token.keyword];
        }

        if (token.kind === 'Identifier' && isModOperatorName(token.text) && this.peek(1).kind !== 'Assign') {
            return MOD_INFIX;
        }

        if (token.kind === 'InvalidOperator' && token.text !== '!') {
            const info = invalidOperatorInfo(token.text);

            if (info) {
                const operator = intendedBinaryOperator(info.intended);

                return { operator, bindingPower: bindingPowerOf(operator), rightAssociative: false, invalid: true };
            }
        }

        return undefined;
    }

    /** True when no operand can start at the next token. */
    private atOperandEnd(): boolean {
        const next = this.peek();

        return next.kind === 'Semicolon'
            || next.kind === 'EndOfFile'
            || next.kind === 'RightParen'
            || next.kind === 'Comma'
            || this.isKeyword(next, 'THEN')
            || this.isKeyword(next, 'ELSE')
            || this.startsStatement(this.significantIndex(this.pos));
    }

    private errorAtNext(message: string, consumeToken: boolean): ErrorNode {
        const next = this.peek();

        if (consumeToken && next.kind !== 'EndOfFile') {
            const token = this.consume();

            this.diagnostics.push(syntaxError(token.range, 'unexpected-token', message));

            return { kind: 'ErrorNode', range: token.range, message, raw: token.text, children: [] };
        }

        const anchor = createRange(this.lastConsumedEnd, this.lastConsumedEnd);
        const range = next.kind === 'EndOfFile' ? anchor : createRange(next.range.start, next.range.start);

        this.diagnostics.push(syntaxError(next.kind === 'EndOfFile' ? anchor : next.range, 'missing-expression', message));

        return { kind: 'ErrorNode', range, message, raw: '', children: [] };
    }

    private parsePrefix(): Expression {
        const token = this.peek();

        switch (token.kind) {
            case 'Number': {
                this.consume();

                return { kind: 'NumberLiteral', range: token.range, raw: token.text, value: Number.parseFloat(token.text) };
            }
            case 'SingleQuoted':
                return this.parseSingleQuoted();
            case 'DoubleQuoted': {
                this.consume();
                const closed = token.closed ?? true;

                if (!closed) {
                    this.diagnostics.push(syntaxError(token.range, 'unclosed-string', 'Unclosed double-quoted string.'));
                }

                return {
                    kind: 'DoubleQuotedStringLiteral',
                    range: token.range,
                    raw: token.text,
                    value: unquote(token.text, closed),
                    closed
                };
            }
            case 'Identifier':
                return this.parseIdentifierOrCall();
            case 'Keyword':
                if (token.keyword === 'IF') {
                    return this.parseIf();
                }

                if (token.keyword === 'NOT') {
                    return this.parseUnary('NOT', false);
                }

                break;
            case 'Minus':
                return this.parseUnary('-', false);
            case 'Plus':
                return this.parseUnary('+', false);
            case 'InvalidOperator':
                if (token.text === '!') {
                    return this.parseUnary('NOT', true);
                }

                break;
            case 'LeftParen':
                return this.parseParenthesized();
            default:
                break;
        }

        if (this.atOperandEnd()) {
            return this.errorAtNext('Expected an expression.', false);
        }

        if (token.kind === 'Unknown') {
            return this.errorAtNext(`Unexpected character "${token.text}".`, true);
        }

        return this.errorAtNext(`Unexpected "${token.text}". Expected an expression.`, true);
    }

    private parseSingleQuoted(): Expression {
        const token = this.consume();
        const closed = token.closed ?? true;

        if (!closed) {
            this.diagnostics.push(syntaxError(token.range, 'unclosed-string', 'Unclosed single-quoted value.'));
        }

        const quoted = {
            kind: 'SingleQuotedValue' as const,
            range: token.range,
            raw: token.text,
            value: unquote(token.text, closed),
            closed
        };

        if (quoted.value.includes('|') || quoted.value.includes('\\')) {
            return { kind: 'AttributeReferenceExpression', range: token.range, quoted, path: quoted.value };
        }

        return quoted;
    }

    private parseIdentifierOrCall(): Expression {
        const token = this.consume();

        if (this.peek().kind === 'LeftParen') {
            return this.parseCall(token);
        }

        const booleanValue = toBooleanLiteral(token.text);

        if (booleanValue !== undefined) {
            return { kind: 'BooleanLiteral', range: token.range, raw: token.text, value: booleanValue };
        }

        return { kind: 'IdentifierExpression', range: token.range, name: token.text };
    }

    private parseCall(nameToken: Token): FunctionCallExpression {
        const open = this.consume();
        const args: Expression[] = [];
        let close: Token | undefined;

        if (this.peek().kind === 'RightParen') {
            close = this.consume();
        } else {
            for (;;) {
                args.push(this.parseArgument());

                const next = this.peek();

                if (next.kind === 'Comma') {
                    this.consume();
                    continue;
                }

                if (next.kind === 'RightParen') {
                    close = this.consume();
                    break;
                }

                const anchor = createRange(this.lastConsumedEnd, this.lastConsumedEnd);

                this.diagnostics.push(
                    syntaxError(
                        next.kind === 'EndOfFile' || next.kind === 'Semicolon' ? anchor : next.range,
                        'missing-close-paren',
                        `Expected "," or ")" in the argument list of ${nameToken.text}.`
                    )
                );
                break;
            }
        }

        const end = close?.range.end ?? Math.max(this.lastConsumedEnd, open.range.end);

        return {
            kind: 'FunctionCallExpression',
            range: createRange(nameToken.range.start, end),
            name: nameToken.text,
            nameRange: nameToken.range,
            openParenRange: open.range,
            arguments: args,
            ...(close ? { closeParenRange: close.range } : {})
        };
    }

    private parseArgument(): Expression {
        const first = this.parseExpression(0);

        if (first.kind !== 'TupleExpression' || this.peek().kind !== 'LeftParen') {
            return first;
        }

        const tuples: TupleExpression[] = [first];

        while (this.peek().kind === 'LeftParen') {
            const next = this.parseParenthesized();

            if (next.kind !== 'TupleExpression') {
                this.diagnostics.push(syntaxError(next.range, 'expected-tuple', 'Expected a "(x, y)" pair.'));
                break;
            }

            tuples.push(next);
        }

        const last = tuples[tuples.length - 1] ?? first;

        return { kind: 'TupleListExpression', range: createRange(first.range.start, last.range.end), tuples };
    }

    private parseParenthesized(): Expression {
        const open = this.consume();
        const first = this.parseExpression(0);
        const elements: Expression[] = [first];

        while (this.peek().kind === 'Comma') {
            this.consume();
            elements.push(this.parseExpression(0));
        }

        let close: Token | undefined;

        if (this.peek().kind === 'RightParen') {
            close = this.consume();
        } else {
            this.diagnostics.push(syntaxError(createRange(this.lastConsumedEnd, this.lastConsumedEnd), 'missing-close-paren', 'Expected ")".'));
        }

        const end = close?.range.end ?? Math.max(this.lastConsumedEnd, open.range.end);
        const range = createRange(open.range.start, end);

        if (elements.length > 1) {
            return {
                kind: 'TupleExpression',
                range,
                openParenRange: open.range,
                elements,
                ...(close ? { closeParenRange: close.range } : {})
            };
        }

        return {
            kind: 'ParenthesizedExpression',
            range,
            openParenRange: open.range,
            expression: first,
            ...(close ? { closeParenRange: close.range } : {})
        };
    }

    private parseInSet(): Expression {
        if (this.peek().kind !== 'LeftParen') {
            return this.errorAtNext('Expected "(" after IN.', false);
        }

        const open = this.consume();
        const elements: (Expression | RangeExpression)[] = [];
        let close: Token | undefined;

        if (this.peek().kind !== 'RightParen') {
            for (;;) {
                const low = this.parseExpression(0);

                if (this.peek().kind === 'Range') {
                    const operator = this.consume();
                    const high = this.atOperandEnd()
                        ? this.errorAtNext(`Expected the upper bound after "${operator.text}".`, false)
                        : this.parseExpression(0);

                    elements.push({
                        kind: 'RangeExpression',
                        range: createRange(low.range.start, Math.max(high.range.end, operator.range.end)),
                        low,
                        operatorText: operator.text,
                        operatorRange: operator.range,
                        high
                    });
                } else {
                    elements.push(low);
                }

                if (this.peek().kind === 'Comma') {
                    this.consume();
                    continue;
                }

                break;
            }
        } else {
            this.diagnostics.push(syntaxError(this.peek().range, 'empty-in-set', 'IN requires at least one value or range.'));
        }

        if (this.peek().kind === 'RightParen') {
            close = this.consume();
        } else {
            this.diagnostics.push(
                syntaxError(createRange(this.lastConsumedEnd, this.lastConsumedEnd), 'missing-close-paren', 'Expected ")" to close the IN set.')
            );
        }

        const end = close?.range.end ?? Math.max(this.lastConsumedEnd, open.range.end);
        const node: InSetExpression = {
            kind: 'InSetExpression',
            range: createRange(open.range.start, end),
            openParenRange: open.range,
            elements,
            ...(close ? { closeParenRange: close.range } : {})
        };

        return node;
    }

    private parseUnary(operator: UnaryOperator, invalid: boolean): Expression {
        const operatorToken = this.consume();

        if (invalid) {
            const info = invalidOperatorInfo(operatorToken.text);

            if (info) {
                this.diagnostics.push(syntaxWarning(operatorToken.range, 'invalid-operator', info.message));
            }
        }

        const operand = this.atOperandEnd()
            ? this.errorAtNext(`Expected an operand after "${operatorToken.text}".`, false)
            : this.parseExpression(BP_UNARY);

        return {
            kind: 'UnaryExpression',
            range: createRange(operatorToken.range.start, Math.max(operand.range.end, operatorToken.range.end)),
            operator,
            operatorText: operatorToken.text,
            operatorRange: operatorToken.range,
            ...(invalid ? { invalidOperator: true } : {}),
            operand
        };
    }

    private parseIf(): IfExpression {
        const ifToken = this.consume();
        const condition = this.atOperandEnd()
            ? this.errorAtNext('Expected a condition after IF.', false)
            : this.parseExpression(0);
        const base = {
            kind: 'IfExpression' as const,
            ifKeywordRange: ifToken.range,
            ifKeywordText: ifToken.text,
            condition
        };

        if (!this.isKeyword(this.peek(), 'THEN')) {
            this.diagnostics.push(syntaxError(this.missingAnchor(), 'missing-then', 'Expected THEN after the IF condition.'));

            return { ...base, range: createRange(ifToken.range.start, condition.range.end) };
        }

        const thenToken = this.consume();
        const thenBranch = this.atOperandEnd()
            ? this.errorAtNext('Expected an expression after THEN.', false)
            : this.parseExpression(0);
        const withThen = {
            ...base,
            thenKeywordRange: thenToken.range,
            thenKeywordText: thenToken.text,
            thenBranch
        };

        if (!this.isKeyword(this.peek(), 'ELSE')) {
            this.diagnostics.push(syntaxError(this.missingAnchor(), 'missing-else', 'Expected ELSE after the THEN branch. PI AF IF expressions require an ELSE branch.'));

            return { ...withThen, range: createRange(ifToken.range.start, Math.max(thenBranch.range.end, thenToken.range.end)) };
        }

        const elseToken = this.consume();
        const elseBranch = this.atOperandEnd()
            ? this.errorAtNext('Expected an expression after ELSE.', false)
            : this.parseExpression(0);

        return {
            ...withThen,
            elseKeywordRange: elseToken.range,
            elseKeywordText: elseToken.text,
            elseBranch,
            range: createRange(ifToken.range.start, Math.max(elseBranch.range.end, elseToken.range.end))
        };
    }

    private missingAnchor(): SourceRange {
        const next = this.peek();

        if (next.kind === 'EndOfFile' || next.kind === 'Semicolon' || this.lineBreakBeforeNext()) {
            return createRange(this.lastConsumedEnd, this.lastConsumedEnd);
        }

        return next.range;
    }
}

function intendedBinaryOperator(intended: string): BinaryOperator {
    switch (intended) {
        case 'AND':
            return 'AND';
        case 'OR':
            return 'OR';
        case '<>':
            return '<>';
        case '>=':
            return '>=';
        case '<=':
            return '<=';
        default:
            return '=';
    }
}

function unquote(raw: string, closed: boolean): string {
    return raw.slice(1, closed ? raw.length - 1 : raw.length);
}

/** Splits `Offset=86340;Day=Sun, Mon` into fields without altering the raw value. */
export function parseTimeRuleConfigFields(value: string, valueOffset: number): TimeRuleConfigField[] {
    const fields: TimeRuleConfigField[] = [];
    let segmentStart = 0;

    for (let index = 0; index <= value.length; index += 1) {
        if (index === value.length || value.charAt(index) === ';') {
            const segment = value.slice(segmentStart, index);
            const equals = segment.indexOf('=');

            if (segment.trim() !== '') {
                fields.push({
                    key: (equals === -1 ? segment : segment.slice(0, equals)).trim(),
                    value: equals === -1 ? '' : segment.slice(equals + 1).trim(),
                    range: createRange(valueOffset + segmentStart, valueOffset + index)
                });
            }

            segmentStart = index + 1;
        }
    }

    return fields;
}
