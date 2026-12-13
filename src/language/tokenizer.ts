import { createRange } from './source';
import { toKeyword, toMetadataKey } from './syntax';
import type { MetadataKey } from './syntax';
import type { CommentStyle, Token, TokenKind } from './token';

/**
 * Deterministic single-pass tokenizer for complete `.piafexp` documents.
 *
 * The tokenizer never throws for user input. Every source character belongs
 * to exactly one token, so concatenating token texts reproduces the input.
 *
 * Header handling: while no statement token has been seen, `//` comment
 * lines that start with a known metadata key (`AnalysisRuleVariableMapping`,
 * `AnalysisOutputTime`, `TimeRule`, `TimeRuleConfigString`) are split into
 * metadata tokens. After the mapping header, lines containing `||` are split
 * into mapping tokens, so `||` is a separator there and never a logical OR.
 */
export function tokenize(text: string): Token[] {
    return new Tokenizer(text).run();
}

const THREE_CHAR_OPERATORS: ReadonlyMap<string, TokenKind> = new Map<string, TokenKind>([
    ['===', 'InvalidOperator'],
    ['!==', 'InvalidOperator'],
    ['...', 'Range']
]);

const TWO_CHAR_OPERATORS: ReadonlyMap<string, TokenKind> = new Map<string, TokenKind>([
    [':=', 'Assign'],
    ['<>', 'NotEquals'],
    ['!=', 'BangEquals'],
    ['<=', 'LessEqual'],
    ['>=', 'GreaterEqual'],
    ['==', 'InvalidOperator'],
    ['=>', 'InvalidOperator'],
    ['=<', 'InvalidOperator'],
    ['&&', 'InvalidOperator'],
    ['||', 'InvalidOperator'],
    ['..', 'Range']
]);

const ONE_CHAR_TOKENS: ReadonlyMap<string, TokenKind> = new Map<string, TokenKind>([
    ['=', 'Equals'],
    ['<', 'Less'],
    ['>', 'Greater'],
    ['+', 'Plus'],
    ['-', 'Minus'],
    ['*', 'Star'],
    ['/', 'Slash'],
    ['^', 'Caret'],
    ['(', 'LeftParen'],
    [')', 'RightParen'],
    [',', 'Comma'],
    [';', 'Semicolon'],
    ['&', 'InvalidOperator'],
    ['|', 'InvalidOperator'],
    ['!', 'InvalidOperator']
]);

const HTML_BREAK = /<br\s*\/?>/iy;
const METADATA_KEY_LINE = /([ \t]*)([A-Za-z]+)([ \t]*):/y;

class Tokenizer {
    private readonly tokens: Token[] = [];
    private index = 0;
    private headerOpen = true;
    private mappingMode = false;
    private atLineStart = true;

    public constructor(private readonly text: string) {}

    public run(): Token[] {
        const { text } = this;

        while (this.index < text.length) {
            const char = text.charAt(this.index);

            if (char === '\r' || char === '\n') {
                this.readNewline();
                continue;
            }

            if (isInlineWhitespace(char)) {
                this.readWhile('Whitespace', isInlineWhitespace);
                continue;
            }

            if (text.startsWith('//', this.index)) {
                if (this.headerOpen && this.atLineStart && this.tryReadMetadataLine()) {
                    continue;
                }

                this.readLineComment();
                continue;
            }

            if (text.startsWith('/_', this.index) || text.startsWith('/*', this.index)) {
                this.readBlockComment();
                continue;
            }

            if (char === '<' && this.tryReadHtmlBreak()) {
                continue;
            }

            this.closeHeader();

            if (char === "'" || char === '"') {
                this.readQuoted(char);
                continue;
            }

            if (isDigit(char) || (char === '.' && isDigit(text.charAt(this.index + 1)))) {
                this.readNumber();
                continue;
            }

            if (isIdentifierStart(char)) {
                this.readIdentifier();
                continue;
            }

            this.readOperatorOrPunctuation();
        }

        this.tokens.push({ kind: 'EndOfFile', range: createRange(text.length, text.length), text: '' });

        return this.tokens;
    }

    private push(kind: TokenKind, start: number, end: number, extra?: Partial<Token>): void {
        this.tokens.push({
            kind,
            range: createRange(start, end),
            text: this.text.slice(start, end),
            ...extra
        });

        if (kind !== 'Whitespace') {
            this.atLineStart = kind === 'Newline';
        }
    }

    private closeHeader(): void {
        this.headerOpen = false;
        this.mappingMode = false;
    }

    private readNewline(): void {
        const start = this.index;
        const end = this.text.startsWith('\r\n', start) ? start + 2 : start + 1;

        this.index = end;
        this.push('Newline', start, end);
    }

    private readWhile(kind: TokenKind, predicate: (char: string) => boolean): void {
        const start = this.index;

        while (this.index < this.text.length && predicate(this.text.charAt(this.index))) {
            this.index += 1;
        }

        this.push(kind, start, this.index);
    }

    private lineEnd(from: number): number {
        let end = from;

        while (end < this.text.length) {
            const char = this.text.charAt(end);

            if (char === '\n' || char === '\r') {
                break;
            }

            end += 1;
        }

        return end;
    }

    private readLineComment(): void {
        const start = this.index;
        const end = this.lineEnd(start);

        this.index = end;
        this.push('LineComment', start, end, { closed: true, commentStyle: 'line' });
    }

    private readBlockComment(): void {
        const start = this.index;
        const style: CommentStyle = this.text.startsWith('/_', start) ? 'underscoreBlock' : 'starBlock';
        const terminator = style === 'underscoreBlock' ? '_/' : '*/';
        const terminatorIndex = this.text.indexOf(terminator, start + 2);
        const closed = terminatorIndex !== -1;
        const end = closed ? terminatorIndex + terminator.length : this.text.length;

        this.index = end;
        this.push('BlockComment', start, end, { closed, commentStyle: style });
    }

    private tryReadHtmlBreak(): boolean {
        HTML_BREAK.lastIndex = this.index;
        const match = HTML_BREAK.exec(this.text);

        if (!match) {
            return false;
        }

        const start = this.index;

        this.index = start + match[0].length;
        this.push('HtmlBreak', start, this.index);

        return true;
    }

    private readQuoted(quote: string): void {
        const start = this.index;
        let index = start + 1;

        while (index < this.text.length) {
            const char = this.text.charAt(index);

            if (char === quote || char === '\n' || char === '\r') {
                break;
            }

            index += 1;
        }

        const closed = this.text.charAt(index) === quote;
        const end = closed ? index + 1 : index;

        this.index = end;
        this.push(quote === "'" ? 'SingleQuoted' : 'DoubleQuoted', start, end, { closed });
    }

    private readNumber(): void {
        const { text } = this;
        const start = this.index;
        let index = start;

        while (isDigit(text.charAt(index))) {
            index += 1;
        }

        // A decimal point belongs to the number unless it starts a range
        // operator (`1..10`, `1...10`).
        if (text.charAt(index) === '.' && text.charAt(index + 1) !== '.') {
            index += 1;

            while (isDigit(text.charAt(index))) {
                index += 1;
            }
        }

        const exponent = text.charAt(index);

        if (exponent === 'e' || exponent === 'E') {
            let lookahead = index + 1;
            const sign = text.charAt(lookahead);

            if (sign === '+' || sign === '-') {
                lookahead += 1;
            }

            if (isDigit(text.charAt(lookahead))) {
                index = lookahead;

                while (isDigit(text.charAt(index))) {
                    index += 1;
                }
            }
        }

        this.index = index;
        this.push('Number', start, index);
    }

    private readIdentifier(): void {
        const start = this.index;
        let index = start + 1;

        while (index < this.text.length && isIdentifierPart(this.text.charAt(index))) {
            index += 1;
        }

        this.index = index;
        const keyword = toKeyword(this.text.slice(start, index));

        if (keyword) {
            this.push('Keyword', start, index, { keyword });
        } else {
            this.push('Identifier', start, index);
        }
    }

    private readOperatorOrPunctuation(): void {
        const start = this.index;
        const three = this.text.slice(start, start + 3);
        const threeKind = THREE_CHAR_OPERATORS.get(three);

        if (threeKind) {
            this.index = start + 3;
            this.push(threeKind, start, this.index);
            return;
        }

        const two = this.text.slice(start, start + 2);
        const twoKind = TWO_CHAR_OPERATORS.get(two);

        if (twoKind) {
            this.index = start + 2;
            this.push(twoKind, start, this.index);
            return;
        }

        const one = this.text.charAt(start);
        const oneKind = ONE_CHAR_TOKENS.get(one) ?? 'Unknown';
        // Keep surrogate pairs together in unknown tokens.
        const width = oneKind === 'Unknown' && isHighSurrogate(one) ? 2 : 1;

        this.index = start + width;
        this.push(oneKind, start, this.index);
    }

    /**
     * Attempts to read a header metadata line or a variable mapping line.
     * Returns false, without consuming input, when the comment is ordinary.
     */
    private tryReadMetadataLine(): boolean {
        const start = this.index;
        const end = this.lineEnd(start);

        METADATA_KEY_LINE.lastIndex = start + 2;
        const keyMatch = METADATA_KEY_LINE.exec(this.text);

        if (keyMatch && keyMatch.index === start + 2 && keyMatch.index + keyMatch[0].length <= end) {
            const key = toMetadataKey(keyMatch[2] ?? '');

            if (key) {
                this.readMetadataKeyLine(start, end, key, keyMatch[1] ?? '', keyMatch[2] ?? '', keyMatch[3] ?? '');
                return true;
            }
        }

        if (this.mappingMode && this.text.slice(start, end).includes('||')) {
            this.readMappingLine(start, end);
            return true;
        }

        return false;
    }

    private readMetadataKeyLine(
        start: number,
        end: number,
        key: MetadataKey,
        leading: string,
        rawKey: string,
        beforeColon: string
    ): void {
        let cursor = start;

        this.push('MetadataPrefix', cursor, cursor + 2);
        cursor += 2;
        cursor = this.pushIfNonEmpty('Whitespace', cursor, leading.length);
        this.push('MetadataKey', cursor, cursor + rawKey.length, { metadataKey: key });
        cursor += rawKey.length;
        cursor = this.pushIfNonEmpty('Whitespace', cursor, beforeColon.length);
        this.push('MetadataColon', cursor, cursor + 1);
        cursor += 1;
        this.pushValueWithTrivia('MetadataValue', cursor, end);
        this.index = end;
        this.mappingMode = key === 'AnalysisRuleVariableMapping';
    }

    /**
     * Splits `// var||Output|Path; other||Path2;` into mapping tokens. The
     * output path runs to the next `;` or end of line.
     */
    private readMappingLine(start: number, end: number): void {
        this.push('MetadataPrefix', start, start + 2);
        let cursor = start + 2;

        while (cursor < end) {
            cursor = this.skipInlineWhitespace(cursor, end);

            if (cursor >= end) {
                break;
            }

            const separator = this.text.indexOf('||', cursor);
            const semicolon = this.text.indexOf(';', cursor);
            const segmentEnd = semicolon !== -1 && semicolon < end ? semicolon : end;

            if (separator !== -1 && separator < segmentEnd) {
                this.pushValueWithTrivia('MappingVariable', cursor, separator);
                this.push('MappingSeparator', separator, separator + 2);
                this.pushValueWithTrivia('MappingOutputPath', separator + 2, segmentEnd);
            } else {
                // Malformed segment: no separator. Keep it as a variable so the
                // parser can report it without losing text.
                this.pushValueWithTrivia('MappingVariable', cursor, segmentEnd);
            }

            if (segmentEnd < end) {
                this.push('MappingTerminator', segmentEnd, segmentEnd + 1);
                cursor = segmentEnd + 1;
            } else {
                cursor = end;
            }
        }

        this.index = end;
    }

    private skipInlineWhitespace(from: number, end: number): number {
        let cursor = from;

        while (cursor < end && isInlineWhitespace(this.text.charAt(cursor))) {
            cursor += 1;
        }

        if (cursor > from) {
            this.push('Whitespace', from, cursor);
        }

        return cursor;
    }

    private pushIfNonEmpty(kind: TokenKind, cursor: number, length: number): number {
        if (length > 0) {
            this.push(kind, cursor, cursor + length);
        }

        return cursor + length;
    }

    /** Pushes leading whitespace, the trimmed value, and trailing whitespace. */
    private pushValueWithTrivia(kind: TokenKind, from: number, to: number): void {
        let valueStart = from;
        let valueEnd = to;

        while (valueStart < valueEnd && isInlineWhitespace(this.text.charAt(valueStart))) {
            valueStart += 1;
        }

        while (valueEnd > valueStart && isInlineWhitespace(this.text.charAt(valueEnd - 1))) {
            valueEnd -= 1;
        }

        if (valueStart > from) {
            this.push('Whitespace', from, valueStart);
        }

        if (valueEnd > valueStart) {
            this.push(kind, valueStart, valueEnd);
        }

        if (to > valueEnd) {
            this.push('Whitespace', valueEnd, to);
        }
    }
}

function isInlineWhitespace(char: string): boolean {
    return char !== '\n' && char !== '\r' && /\s/u.test(char);
}

function isDigit(char: string): boolean {
    return char >= '0' && char <= '9';
}

function isIdentifierStart(char: string): boolean {
    return char === '_' || char === '$' || /\p{L}/u.test(char);
}

function isIdentifierPart(char: string): boolean {
    return char === '_' || /[\p{L}\p{N}]/u.test(char);
}

function isHighSurrogate(char: string): boolean {
    const code = char.charCodeAt(0);

    return code >= 0xd800 && code <= 0xdbff;
}
