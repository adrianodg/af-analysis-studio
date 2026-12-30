import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { KEYWORDS } from '../language/syntax';
import { lookupFunctionSemantics, rolesFromSyntax, roleForArgument } from './functionMetadata';
import type { AccessKind, ArgumentRole, FunctionSemantics } from './functionMetadata';
import { validateFunctionDocumentation } from './schema';
import type { FunctionDocumentation } from './schema';

export interface FunctionInfo {
    readonly name: string;
    readonly documentation?: FunctionDocumentation;
    readonly semantics?: FunctionSemantics;
    readonly fallbackRoles: readonly ArgumentRole[];
    readonly access: AccessKind;
}

export interface RegistryLoadIssue {
    readonly file: string;
    readonly message: string;
}

/** Documentation entries that describe keywords and operators, not functions. */
const OPERATOR_DOC_NAMES: ReadonlySet<string> = new Set([...KEYWORDS.map((keyword) => keyword.toLowerCase()), 'mod']);

/**
 * Case-insensitive registry of PI AF functions, plus documentation for
 * keywords and operators. Keyword documents (IF, THEN, ELSE, AND, OR, NOT,
 * IN) and `Mod` are never registered as functions.
 */
export class FunctionRegistry {
    private readonly functions = new Map<string, FunctionInfo>();
    private readonly operatorDocs = new Map<string, FunctionDocumentation>();

    public constructor(documents: readonly FunctionDocumentation[] = [], public readonly issues: readonly RegistryLoadIssue[] = []) {
        for (const documentation of documents) {
            const key = documentation.name.toLowerCase();

            if (OPERATOR_DOC_NAMES.has(key)) {
                this.operatorDocs.set(key, documentation);
                continue;
            }

            const semantics = lookupFunctionSemantics(documentation.name);

            this.functions.set(key, {
                name: documentation.name,
                documentation,
                ...(semantics ? { semantics } : {}),
                fallbackRoles: rolesFromSyntax(documentation.syntax),
                access: semantics?.access ?? 'none'
            });
        }
    }

    public get(name: string): FunctionInfo | undefined {
        return this.functions.get(name.toLowerCase());
    }

    public has(name: string): boolean {
        return this.functions.has(name.toLowerCase());
    }

    public get size(): number {
        return this.functions.size;
    }

    public functionNames(): string[] {
        return [...this.functions.values()].map((info) => info.name).sort();
    }

    /** Documentation for a keyword or operator such as `IF` or `Mod`. */
    public operatorDocumentation(name: string): FunctionDocumentation | undefined {
        return this.operatorDocs.get(name.toLowerCase());
    }

    public roleOf(name: string, argumentIndex: number, argumentCount?: number): ArgumentRole {
        const info = this.get(name);

        return roleForArgument(info?.semantics ?? lookupFunctionSemantics(name), info?.fallbackRoles ?? [], argumentIndex, argumentCount);
    }

    public accessOf(name: string): AccessKind {
        return this.get(name)?.access ?? lookupFunctionSemantics(name)?.access ?? 'none';
    }
}

/** Loads and validates every `*.json` file in a directory. Never throws. */
export function loadFunctionDocumentation(directory: string): { documents: FunctionDocumentation[]; issues: RegistryLoadIssue[] } {
    const documents: FunctionDocumentation[] = [];
    const issues: RegistryLoadIssue[] = [];
    let files: string[];

    try {
        files = readdirSync(directory).filter((file) => file.toLowerCase().endsWith('.json')).sort();
    } catch (error: unknown) {
        issues.push({ file: directory, message: `Cannot read metadata directory: ${error instanceof Error ? error.message : String(error)}` });
        return { documents, issues };
    }

    for (const file of files) {
        try {
            const parsed: unknown = JSON.parse(readFileSync(join(directory, file), 'utf8'));
            const result = validateFunctionDocumentation(parsed);

            if (result.ok) {
                documents.push(result.value);
                issues.push(...result.warnings.map((message) => ({ file, message })));
            } else {
                issues.push({ file, message: result.error });
            }
        } catch (error: unknown) {
            issues.push({ file, message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` });
        }
    }

    return { documents, issues };
}

export function createFunctionRegistry(directory: string): FunctionRegistry {
    const { documents, issues } = loadFunctionDocumentation(directory);

    return new FunctionRegistry(documents, issues);
}
