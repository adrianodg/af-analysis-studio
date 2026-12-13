/**
 * Validation of `function_reference/*.json`. The files are scraped from AVEVA
 * documentation and contain noise (duplicated notes, odd argument names), so
 * validation is tolerant: optional fields fall back to defaults, and only a
 * missing or empty `Name` rejects a file.
 */

export interface FunctionArgumentDoc {
    readonly name: string;
    readonly description: string;
}

/**
 * A worked-example table from the documentation, such as the variable rows
 * (`Name`, `Expression`, `Value at Evaluation`) shown under `Max(Variable1)`.
 * Every row has one cell per column; a cell the source row lacks is empty.
 */
export interface FunctionExampleTable {
    readonly columns: readonly string[];
    readonly rows: readonly (readonly string[])[];
}

export interface FunctionExampleDoc {
    readonly code: string;
    readonly description: string;
    readonly table?: FunctionExampleTable;
}

export interface FunctionDocumentation {
    readonly name: string;
    readonly description: string;
    readonly syntax: string;
    readonly arguments: readonly FunctionArgumentDoc[];
    readonly returns: string;
    readonly exceptions: string;
    readonly notes: string;
    readonly examples: readonly FunctionExampleDoc[];
}

export type ValidationResult<T> =
    | { readonly ok: true; readonly value: T; readonly warnings: readonly string[] }
    | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(source: Record<string, unknown>, key: string, warnings: string[]): string {
    const value = source[key];

    if (value === undefined || value === null) {
        return '';
    }

    if (typeof value === 'string') {
        return value.trim();
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }

    warnings.push(`Field "${key}" is not a string and was ignored.`);

    return '';
}

/** Treats the scraped placeholder "None" as an empty value. */
function meaningful(text: string): string {
    return text.toLowerCase() === 'none' ? '' : text;
}

function readArray<T>(
    source: Record<string, unknown>,
    key: string,
    warnings: string[],
    read: (item: Record<string, unknown>) => T | undefined
): T[] {
    const value = source[key];

    if (value === undefined || value === null) {
        return [];
    }

    if (!Array.isArray(value)) {
        warnings.push(`Field "${key}" is not an array and was ignored.`);
        return [];
    }

    const result: T[] = [];

    for (const item of value as unknown[]) {
        if (!isRecord(item)) {
            warnings.push(`An entry of "${key}" is not an object and was ignored.`);
            continue;
        }

        const parsed = read(item);

        if (parsed !== undefined) {
            result.push(parsed);
        }
    }

    return result;
}

/**
 * Reads the optional `table` of an example: an array of row objects whose keys
 * are the column titles. Columns keep first-seen order across all rows.
 */
function readExampleTable(source: Record<string, unknown>, warnings: string[]): FunctionExampleTable | undefined {
    const value = source['table'];

    if (value === undefined || value === null) {
        return undefined;
    }

    if (!Array.isArray(value)) {
        warnings.push('Field "table" is not an array and was ignored.');
        return undefined;
    }

    const columns: string[] = [];
    const records: Record<string, unknown>[] = [];

    for (const item of value as unknown[]) {
        if (!isRecord(item)) {
            warnings.push('An entry of "table" is not an object and was ignored.');
            continue;
        }

        for (const key of Object.keys(item)) {
            if (key.trim() && !columns.includes(key)) {
                columns.push(key);
            }
        }

        records.push(item);
    }

    const rows = records
        .map((record) => columns.map((column) => optionalString(record, column, warnings)))
        .filter((row) => row.some((cell) => cell !== ''));

    return columns.length > 0 && rows.length > 0 ? { columns: columns.map((column) => column.trim()), rows } : undefined;
}

export function validateFunctionDocumentation(input: unknown): ValidationResult<FunctionDocumentation> {
    if (!isRecord(input)) {
        return { ok: false, error: 'Function metadata must be a JSON object.' };
    }

    const warnings: string[] = [];
    const name = optionalString(input, 'Name', warnings);

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        return { ok: false, error: `Function metadata has an invalid or missing "Name": "${name}".` };
    }

    const args = readArray(input, 'Arguments', warnings, (item) => {
        const argName = optionalString(item, 'name', warnings).replace(/,+$/, '').trim();
        const description = meaningful(optionalString(item, 'description', warnings));

        return argName || description ? { name: argName, description } : undefined;
    });

    const examples = readArray(input, 'Example', warnings, (item) => {
        const code = optionalString(item, 'code', warnings);
        const description = meaningful(optionalString(item, 'description', warnings));

        const table = readExampleTable(item, warnings);

        return code || description || table ? { code, description, ...(table ? { table } : {}) } : undefined;
    });

    return {
        ok: true,
        value: {
            name,
            description: meaningful(optionalString(input, 'Description', warnings)),
            syntax: meaningful(optionalString(input, 'Syntax', warnings)),
            arguments: args,
            returns: meaningful(optionalString(input, 'Returns', warnings)),
            exceptions: meaningful(optionalString(input, 'Exceptions', warnings)),
            notes: meaningful(optionalString(input, 'Notes', warnings)),
            examples
        },
        warnings
    };
}
