/**
 * A small Wadler/Prettier-style document IR. The printer lays out groups flat
 * when they fit in the remaining width and breaks them otherwise. Layout is a
 * pure function of the document and the width, which makes formatting
 * deterministic and idempotent.
 */

export type Doc = string | Concat | Group | Line | Indent | Align;

export interface Concat {
    readonly type: 'concat';
    readonly parts: readonly Doc[];
}

export interface Group {
    readonly type: 'group';
    readonly contents: Doc;
    /** Always break this group (for example nested IF chains). */
    readonly shouldBreak: boolean;
}

export interface Line {
    readonly type: 'line';
    /** Soft lines print nothing in flat mode instead of a space. */
    readonly soft: boolean;
    /** Hard lines always break and force enclosing groups to break. */
    readonly hard: boolean;
}

export interface Indent {
    readonly type: 'indent';
    readonly contents: Doc;
}

/** Adds a fixed number of spaces to the current indentation. */
export interface Align {
    readonly type: 'align';
    readonly width: number;
    readonly contents: Doc;
}

export function concat(...parts: Doc[]): Doc {
    return { type: 'concat', parts };
}

export function group(contents: Doc, shouldBreak = false): Doc {
    return { type: 'group', contents, shouldBreak };
}

export const line: Line = { type: 'line', soft: false, hard: false };
export const softline: Line = { type: 'line', soft: true, hard: false };
export const hardline: Line = { type: 'line', soft: false, hard: true };

export function indent(contents: Doc): Doc {
    return { type: 'indent', contents };
}

export function align(width: number, contents: Doc): Doc {
    return width > 0 ? { type: 'align', width, contents } : contents;
}

export function join(separator: Doc, docs: readonly Doc[]): Doc {
    const parts: Doc[] = [];

    docs.forEach((doc, index) => {
        if (index > 0) {
            parts.push(separator);
        }

        parts.push(doc);
    });

    return { type: 'concat', parts };
}

type Mode = 'flat' | 'break';

interface Command {
    readonly indentation: string;
    readonly mode: Mode;
    readonly doc: Doc;
}

function containsHardline(doc: Doc): boolean {
    if (typeof doc === 'string') {
        return false;
    }

    switch (doc.type) {
        case 'line':
            return doc.hard;
        case 'concat':
            return doc.parts.some(containsHardline);
        case 'group':
        case 'indent':
        case 'align':
            return containsHardline(doc.contents);
    }
}

/**
 * Measures whether `next` fits in `width` columns, continuing into `rest`
 * until the first line break in break mode.
 */
function fits(next: Command, rest: readonly Command[], width: number): boolean {
    let remaining = width;
    let restIndex = rest.length;
    const stack: Command[] = [next];

    while (remaining >= 0) {
        let command = stack.pop();

        if (!command) {
            if (restIndex === 0) {
                return true;
            }

            restIndex -= 1;
            command = rest[restIndex];

            if (!command) {
                return true;
            }
        }

        const { doc, mode, indentation } = command;

        if (typeof doc === 'string') {
            remaining -= doc.length;
            continue;
        }

        switch (doc.type) {
            case 'concat':
                for (let index = doc.parts.length - 1; index >= 0; index -= 1) {
                    const part = doc.parts[index];

                    if (part !== undefined) {
                        stack.push({ indentation, mode, doc: part });
                    }
                }

                break;
            case 'group':
                stack.push({ indentation, mode: doc.shouldBreak ? 'break' : mode, doc: doc.contents });
                break;
            case 'indent':
            case 'align':
                stack.push({ indentation, mode, doc: doc.contents });
                break;
            case 'line':
                if (mode === 'break' || doc.hard) {
                    return true;
                }

                remaining -= doc.soft ? 0 : 1;
                break;
        }
    }

    return false;
}

export interface PrintOptions {
    readonly width: number;
    readonly indentUnit: string;
}

/** Lays out a document. Uses `\n`; callers convert line endings. */
export function printDoc(root: Doc, options: PrintOptions): string {
    const output: string[] = [];
    let column = 0;
    const commands: Command[] = [{ indentation: '', mode: 'break', doc: root }];

    while (commands.length > 0) {
        const command = commands.pop();

        if (!command) {
            break;
        }

        const { doc, mode, indentation } = command;

        if (typeof doc === 'string') {
            output.push(doc);
            column += doc.length;
            continue;
        }

        switch (doc.type) {
            case 'concat':
                for (let index = doc.parts.length - 1; index >= 0; index -= 1) {
                    const part = doc.parts[index];

                    if (part !== undefined) {
                        commands.push({ indentation, mode, doc: part });
                    }
                }

                break;
            case 'indent':
                commands.push({ indentation: indentation + options.indentUnit, mode, doc: doc.contents });
                break;
            case 'align':
                commands.push({ indentation: indentation + ' '.repeat(doc.width), mode, doc: doc.contents });
                break;
            case 'group': {
                const shouldBreak = doc.shouldBreak || containsHardline(doc.contents);

                if (!shouldBreak && mode === 'flat') {
                    commands.push({ indentation, mode: 'flat', doc: doc.contents });
                    break;
                }

                const flat: Command = { indentation, mode: 'flat', doc: doc.contents };

                commands.push(!shouldBreak && fits(flat, commands, options.width - column) ? flat : { indentation, mode: 'break', doc: doc.contents });
                break;
            }
            case 'line':
                if (mode === 'flat' && !doc.hard) {
                    if (!doc.soft) {
                        output.push(' ');
                        column += 1;
                    }

                    break;
                }

                trimTrailingSpaces(output);
                output.push('\n', indentation);
                column = indentation.length;
                break;
        }
    }

    return output.join('');
}

function trimTrailingSpaces(output: string[]): void {
    while (output.length > 0) {
        const last = output[output.length - 1] ?? '';
        const trimmed = last.replace(/[ \t]+$/, '');

        if (trimmed.length > 0) {
            output[output.length - 1] = trimmed;
            return;
        }

        output.pop();

        if (last.length === 0) {
            continue;
        }
    }
}
