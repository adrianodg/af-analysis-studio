/**
 * Source text primitives shared by every layer of the language core.
 *
 * All positions are half-open UTF-16 code-unit offset ranges `[start, end)`,
 * which matches JavaScript string indexing and VS Code's `offsetAt`.
 */

export interface SourceRange {
    readonly start: number;
    readonly end: number;
}

export interface LinePosition {
    /** Zero-based line index. */
    readonly line: number;
    /** Zero-based UTF-16 column. */
    readonly character: number;
}

export type LineEnding = '\n' | '\r\n';

export function createRange(start: number, end: number): SourceRange {
    return { start, end: Math.max(start, end) };
}

export function rangeLength(range: SourceRange): number {
    return range.end - range.start;
}

export function rangeContains(range: SourceRange, offset: number): boolean {
    return offset >= range.start && offset < range.end;
}

/** Inclusive-end containment, useful for hover/cursor lookup at token ends. */
export function rangeTouches(range: SourceRange, offset: number): boolean {
    return offset >= range.start && offset <= range.end;
}

export function mergeRanges(first: SourceRange, last: SourceRange): SourceRange {
    return createRange(Math.min(first.start, last.start), Math.max(first.end, last.end));
}

export function sliceRange(text: string, range: SourceRange): string {
    return text.slice(range.start, range.end);
}

/**
 * Efficient bidirectional conversion between offsets and line/character
 * positions. Recognises `\n`, `\r\n` and lone `\r` as line terminators.
 */
export class LineMap {
    private readonly lineStarts: readonly number[];
    private readonly textLength: number;

    public constructor(text: string) {
        const starts: number[] = [0];

        for (let index = 0; index < text.length; index += 1) {
            const code = text.charCodeAt(index);

            if (code === 13 /* \r */) {
                if (text.charCodeAt(index + 1) === 10 /* \n */) {
                    index += 1;
                }

                starts.push(index + 1);
            } else if (code === 10 /* \n */) {
                starts.push(index + 1);
            }
        }

        this.lineStarts = starts;
        this.textLength = text.length;
    }

    public get lineCount(): number {
        return this.lineStarts.length;
    }

    public lineStart(line: number): number {
        const clamped = Math.min(Math.max(line, 0), this.lineStarts.length - 1);

        return this.lineStarts[clamped] ?? 0;
    }

    public positionAt(offset: number): LinePosition {
        const clamped = Math.min(Math.max(offset, 0), this.textLength);
        let low = 0;
        let high = this.lineStarts.length - 1;

        while (low < high) {
            const middle = (low + high + 1) >> 1;

            if ((this.lineStarts[middle] ?? 0) <= clamped) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }

        return { line: low, character: clamped - (this.lineStarts[low] ?? 0) };
    }

    public offsetAt(position: LinePosition): number {
        if (position.line >= this.lineStarts.length) {
            return this.textLength;
        }

        const start = this.lineStart(position.line);
        const nextStart = position.line + 1 < this.lineStarts.length
            ? this.lineStart(position.line + 1)
            : this.textLength;

        return Math.min(start + Math.max(position.character, 0), nextStart);
    }

    public lineOf(offset: number): number {
        return this.positionAt(offset).line;
    }
}

/**
 * Determines the dominant line ending of a text. Ties and texts without line
 * breaks default to `\n`.
 */
export function detectLineEnding(text: string): LineEnding {
    let crlf = 0;
    let lf = 0;

    for (let index = 0; index < text.length; index += 1) {
        if (text.charCodeAt(index) === 10) {
            if (index > 0 && text.charCodeAt(index - 1) === 13) {
                crlf += 1;
            } else {
                lf += 1;
            }
        }
    }

    return crlf > lf ? '\r\n' : '\n';
}

/** Splits text into lines, accepting any mix of `\r\n`, `\n` and `\r`. */
export function splitLines(text: string): string[] {
    return text.split(/\r\n|\n|\r/);
}
