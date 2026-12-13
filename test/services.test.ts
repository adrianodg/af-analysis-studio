import { describe, expect, it, vi } from 'vitest';
import { formatParsed } from '../src/formatter/formatter';
import { analyzeDocument } from '../src/services/documentAnalysis';
import type { DocumentInput } from '../src/services/documentAnalysis';
import { DebouncedScheduler, DocumentAnalysisCache, isCurrentAnalysis } from '../src/services/documentAnalysisCache';
import { completionsAt, functionCompletions } from '../src/services/completion';
import { exampleTableMarkdown, hoverAt } from '../src/services/hoverContent';
import { REPRESENTATIVE, analyze, registry } from './helpers';

const URI = 'file:///ws/Db/Tpl/a.piafexp';

describe('document analysis cache', () => {
    it('computes one analysis per URI and version and shares it between consumers', () => {
        const cache = new DocumentAnalysisCache(registry);
        const input: DocumentInput = { uri: URI, version: 1, text: REPRESENTATIVE };
        const first = cache.get(input);

        // Diagnostics, formatting, hover and outline all read the same object.
        const second = cache.get(input);
        const analysis = cache.get(input);

        formatParsed({ text: analysis.text, tokens: analysis.tokens, document: analysis.document, diagnostics: analysis.syntaxDiagnostics });
        hoverAt(cache.get(input), 10, registry);

        expect(second).toBe(first);
        expect(cache.computationCount).toBe(1);
    });

    it('recomputes on a new version and never lets an older version replace a newer one', () => {
        const cache = new DocumentAnalysisCache(registry);
        const v2 = cache.get({ uri: URI, version: 2, text: 'a := 2;' });
        const v1 = cache.get({ uri: URI, version: 1, text: 'a := 1;' });

        expect(cache.computationCount).toBe(2);
        expect(cache.peek(URI)).toBe(v2);
        expect(isCurrentAnalysis(v1, 2)).toBe(false);
        expect(isCurrentAnalysis(v2, 2)).toBe(true);
    });

    it('removes entries on close', () => {
        const cache = new DocumentAnalysisCache(registry);

        cache.get({ uri: URI, version: 1, text: 'a := 1;' });
        cache.delete(URI);

        expect(cache.peek(URI)).toBeUndefined();
        expect(cache.size).toBe(0);
    });

    it('uses an injected analyzer exactly once per version', () => {
        const analyzer = vi.fn(analyzeDocument);
        const cache = new DocumentAnalysisCache(registry, analyzer);

        for (let i = 0; i < 5; i += 1) {
            cache.get({ uri: URI, version: 7, text: 'a := 1;' });
        }

        expect(analyzer).toHaveBeenCalledTimes(1);
    });
});

describe('debounced scheduler', () => {
    it('runs only the latest task per key after the delay', () => {
        vi.useFakeTimers();

        try {
            const scheduler = new DebouncedScheduler();
            const runs: string[] = [];

            scheduler.schedule('a', 100, () => runs.push('a1'));
            scheduler.schedule('a', 100, () => runs.push('a2'));
            scheduler.schedule('b', 100, () => runs.push('b1'));
            vi.advanceTimersByTime(50);
            expect(runs).toEqual([]);
            scheduler.schedule('a', 100, () => runs.push('a3'));
            vi.advanceTimersByTime(60);
            expect(runs).toEqual(['b1']);
            vi.advanceTimersByTime(100);
            expect(runs).toEqual(['b1', 'a3']);
            scheduler.schedule('c', 100, () => runs.push('c1'));
            scheduler.cancel('c');
            scheduler.dispose();
            vi.advanceTimersByTime(500);
            expect(runs).toEqual(['b1', 'a3']);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('hover content', () => {
    const analysis = analyze(REPRESENTATIVE);
    const at = (needle: string, delta = 1): number => REPRESENTATIVE.indexOf(needle) + delta;

    it('shows function documentation for function calls', () => {
        const hover = hoverAt(analysis, at('TimeLT('), registry);

        expect(hover?.kind).toBe('function');
        expect(hover?.markdown).toContain('### TimeLT');
    });

    it('renders documentation example tables as Markdown tables', () => {
        const maxAnalysis = analyze('m := Max(1, 2);');
        const markdown = hoverAt(maxAnalysis, maxAnalysis.text.indexOf('Max(') + 1, registry)?.markdown ?? '';
        const lines = markdown.split('\n');
        const header = lines.indexOf('| Name | Expression | Value at Evaluation |');

        expect(header).toBeGreaterThan(-1);
        // A table needs a blank line before it, or the renderer folds it into the code block's paragraph.
        expect(lines[header - 1]).toBe('');
        expect(lines.slice(header + 1, header + 5)).toEqual([
            '| --- | --- | --- |',
            "| Variable1 | `RecordedValues('att1', '*-10m', '*')` | \\[1, 3, 5, 7, 9\\] |",
            '| Variable 2 | `Max(Variable1)` | 9 |',
            ''
        ]);
        expect(lines[header + 5]).toContain('Find the maximum of values in an array named Variable1');
    });

    it('keeps table cells on one row and escapes pipes, in code and in text', () => {
        const lines = exampleTableMarkdown({
            columns: ['Expression', 'Output | Attribute'],
            rows: [["'Burner1|GasFlow'\n+ 1", 'a|b'], ['', '']]
        });

        expect(lines).toEqual([
            '| Expression | Output \\| Attribute |',
            '| --- | --- |',
            "| `'Burner1\\|GasFlow' + 1` | a\\|b |",
            '|  |  |'
        ]);
    });

    it('shows no hover for grammar keywords in any casing', () => {
        const keywordAnalysis = analyze('x := IF a AND NOT b OR c IN (1, 2) THEN 1 ELSE 0;\na := 1; b := 1; c := 1;');

        for (const keyword of ['IF', 'AND', 'NOT', 'OR', 'IN', 'THEN', 'ELSE']) {
            expect(hoverAt(keywordAnalysis, keywordAnalysis.text.indexOf(` ${keyword} `) + 2, registry)).toBeUndefined();
        }

        const lower = analyze('y := if a and not b then 7 mod 2 else 0;\na := 1; b := 1;');

        for (const keyword of ['if', 'and', 'not', 'then', 'mod', 'else']) {
            expect(hoverAt(lower, lower.text.indexOf(` ${keyword} `) + 2, registry)).toBeUndefined();
        }
    });

    it('shows nothing for text inside comments', () => {
        expect(hoverAt(analysis, at('//TimeEq', 4), registry)).toBeUndefined();
    });

    it('describes variables, mappings, attributes, time values and metadata', () => {
        expect(hoverAt(analysis, at('/ TimeMeltingSeg * 100', 3), registry)?.markdown).toContain('CombustionDashboard|Daily|TimeMelting');
        expect(hoverAt(analysis, at('// out1||', 4), registry)?.kind).toBe('mapping');
        expect(hoverAt(analysis, at("'Burner1|GasFlowError'"), registry)?.markdown).toContain('Access: timeRange via `TimeLT`');
        expect(hoverAt(analysis, at("'*-24h'"), registry)?.kind).toBe('time');
        expect(hoverAt(analysis, at('Offset='), registry)?.markdown).toContain('`Offset` = `86340`');
        expect(hoverAt(analysis, at('<br>'), registry)?.kind).toBe('layout');
    });
});

describe('completion', () => {
    /** Analyzes text with the cursor marked by `§` (`|` is attribute path syntax) and returns the candidates there. */
    const complete = (marked: string) => {
        const offset = marked.indexOf('§');
        const text = marked.slice(0, offset) + marked.slice(offset + 1);
        const result = completionsAt(analyze(text), offset, registry);

        return { text, result, find: (label: string) => result?.entries.find((entry) => entry.label === label) };
    };
    /** Labels an editor would keep for the typed prefix (case-insensitive prefix match). */
    const matching = (marked: string): string[] => {
        const { text, result } = complete(marked);
        const prefix = result ? text.slice(result.prefixRange.start, result.prefixRange.end).toLowerCase() : '';

        return (result?.entries ?? []).filter((entry) => entry.label.toLowerCase().startsWith(prefix)).map((entry) => entry.label);
    };

    it('completes functions with both parentheses, leaving the cursor inside when there are arguments to type', () => {
        const { text, result, find } = complete('out1 := NoO§');

        expect(result && text.slice(result.prefixRange.start, result.prefixRange.end)).toBe('NoO');
        // `Noon` shares the prefix; the editor lists both and ranks them.
        expect(matching('out1 := NoO§')).toEqual(['NoOutput', 'Noon']);
        expect(find('NoOutput')).toMatchObject({ kind: 'function', insertText: 'NoOutput()', detail: 'NoOutput()' });
        expect(find('NoOutput')?.caretOffset).toBeUndefined();
        expect(find('Exit')?.insertText).toBe('Exit()');
        expect(find('Pi')?.insertText).toBe('Pi()');
        expect(matching('out1 := Bad§')).toEqual(['BadVal']);
        expect(find('BadVal')).toMatchObject({ insertText: 'BadVal()', caretOffset: 7 });
        expect(find('BadVal')?.documentation).toContain('### BadVal');
    });

    it('offers every function sharing the typed prefix, in any casing', () => {
        expect(matching("x := tag§")).toEqual(expect.arrayContaining(['TagMax', 'TagMin', 'TagAvg']));
        expect(matching("x := tag§").every((label) => label.startsWith('Tag'))).toBe(true);
        expect(complete('x := Tag§').find('TagMax')).toMatchObject({ insertText: 'TagMax()', caretOffset: 7 });
        expect(complete('x := Tag§').find('TagMin')).toMatchObject({ insertText: 'TagMin()', caretOffset: 7 });
    });

    it('lists each registered function once and never a keyword or operator', () => {
        const labels = functionCompletions(registry).map((entry) => entry.label);

        expect(labels).toHaveLength(registry.size);
        expect(new Set(labels).size).toBe(labels.length);

        for (const keyword of ['IF', 'THEN', 'ELSE', 'AND', 'OR', 'NOT', 'IN', 'Mod']) {
            expect(labels.map((label) => label.toLowerCase())).not.toContain(keyword.toLowerCase());
        }
    });

    it('does not add a second parenthesis when the word is already called', () => {
        const { result, find } = complete("x := Tag§Max('a', '*-1h', '*');");

        expect(find('TagMin')?.insertText).toBe('TagMin');
        expect(find('TagMin')?.caretOffset).toBeUndefined();
        expect(find('NoOutput')?.insertText).toBe('NoOutput');
        expect(result?.prefixRange).toEqual({ start: 5, end: 8 });
        expect(result?.wordRange).toEqual({ start: 5, end: 11 });
    });

    it('offers variables assigned by earlier statements only', () => {
        const { find } = complete('ST := 1;\n// out1||A|B;\nout1 := ST + 1;\nRes1 := o§\nLater := 2;');

        expect(find('ST')).toMatchObject({ kind: 'variable', insertText: 'ST', detail: 'Intermediate variable' });
        expect(find('out1')?.kind).toBe('variable');
        expect(find('Res1')).toBeUndefined();
        expect(find('Later')).toBeUndefined();

        const mapped = complete(`${REPRESENTATIVE}x := o§`);

        expect(mapped.find('out1')?.detail).toBe('Variable mapped to CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting');
    });

    it('offers nothing inside comments, quoted values, the header or numbers', () => {
        for (const marked of [
            'x := 1;//Tag§',
            'x := 1; /* Tag§ */',
            'x := 1; /_ Tag§',
            "x := TagMax('Tag§', '*-1h', '*');",
            "x := 'Tag§",
            'x := "Tag§";',
            '// AnalysisRuleVariableMapping:\n// ou§t1||A|B;\nout1 := 1;',
            '// TimeRule: Per§',
            'x := 12§',
            'x := 2.5§',
            'x := 1e§'
        ]) {
            expect(complete(marked).result, marked).toBeUndefined();
        }
    });

    it('resumes right after a closed string or block comment and at an empty prefix', () => {
        expect(complete("x := 'a'§").result?.prefixRange).toEqual({ start: 8, end: 8 });
        expect(complete('x := /* c */Tag§').find('TagMax')?.insertText).toBe('TagMax()');
        expect(complete('§').find('Abs')).toMatchObject({ insertText: 'Abs()', caretOffset: 4 });
        expect(complete('x := 1 + §').result?.entries.length).toBeGreaterThan(registry.size);
    });
});
