import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Token, TokenKind } from '../src/language/token';
import { tokenize } from '../src/language/tokenizer';
import { createFunctionRegistry } from '../src/metadata/functionRegistry';
import { analyzeDocument } from '../src/services/documentAnalysis';
import type { DocumentAnalysis } from '../src/services/documentAnalysis';

export const FIXTURE_DIR = fileURLToPath(new URL('./fixtures', import.meta.url));

export function readFixture(name: string): string {
    return readFileSync(join(FIXTURE_DIR, name), 'utf8');
}

export const REPRESENTATIVE = readFixture('representative.piafexp');

/** `[kind, text]` pairs without the trailing EndOfFile token. */
export function tokenPairs(text: string): [TokenKind, string][] {
    return tokenize(text)
        .filter((token) => token.kind !== 'EndOfFile')
        .map((token): [TokenKind, string] => [token.kind, token.text]);
}

export function significantPairs(text: string): [TokenKind, string][] {
    return tokenPairs(text).filter(([kind]) => kind !== 'Whitespace' && kind !== 'Newline');
}

export function assertTokenRanges(text: string, tokens: readonly Token[]): void {
    let expectedStart = 0;

    for (const token of tokens) {
        if (token.range.start !== expectedStart) {
            throw new Error(`Gap or overlap before token ${token.kind} at ${token.range.start}; expected ${expectedStart}.`);
        }

        if (text.slice(token.range.start, token.range.end) !== token.text) {
            throw new Error(`Token ${token.kind} text does not match its range.`);
        }

        expectedStart = token.range.end;
    }

    if (expectedStart !== text.length) {
        throw new Error('Tokens do not cover the full text.');
    }
}


export const FUNCTION_REFERENCE_DIR = fileURLToPath(new URL('../function_reference', import.meta.url));

export const registry = createFunctionRegistry(FUNCTION_REFERENCE_DIR);

export function analyze(text: string, uri = 'file:///workspace/Db/Template/Analysis.piafexp', version = 1): DocumentAnalysis {
    return analyzeDocument({ uri, version, text }, registry);
}

export function codes(analysis: DocumentAnalysis): string[] {
    return [...analysis.syntaxDiagnostics, ...analysis.semanticDiagnostics].map((d) => d.code);
}
