import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseExpressionText } from '../src/language/parser';
import { classifySingleQuoted, parseAttributePath, timeLikeness } from '../src/semantics/references';
import { validateFunctionDocumentation } from '../src/metadata/schema';
import { FUNCTION_REFERENCE_DIR, REPRESENTATIVE, analyze, codes, registry } from './helpers';

describe('function registry', () => {
    it('loads every function document and keeps keywords out of the function registry', () => {
        expect(registry.issues.filter((issue) => !issue.message.startsWith('Field'))).toEqual([]);
        expect(registry.has('TimeGT')).toBe(true);
        expect(registry.has('timegt')).toBe(true);
        expect(registry.has('Exit')).toBe(true);
        expect(registry.has('NoOutput')).toBe(true);

        for (const keyword of ['IF', 'THEN', 'ELSE', 'AND', 'OR', 'NOT', 'IN', 'if', 'Mod']) {
            expect(registry.has(keyword)).toBe(false);
        }

        expect(registry.operatorDocumentation('in')?.syntax).toBe('x In (y1 [, ... yn])\nx In (y1 ... yn)');
        expect(registry.operatorDocumentation('IF')).toBeDefined();
    });

    it('loads example tables with ordered columns and one cell per column', () => {
        const table = registry.get('Max')?.documentation?.examples.find((example) => example.code === 'Max(Variable1)')?.table;

        expect(table?.columns).toEqual(['Name', 'Expression', 'Value at Evaluation']);
        expect(table?.rows).toEqual([
            ['Variable1', "RecordedValues('att1', '*-10m', '*')", '[1, 3, 5, 7, 9]'],
            ['Variable2', 'Max(Variable1)', '9']
        ]);
        // A row may leave a cell empty (TimeEq's second row has no output attribute).
        expect(registry.get('TimeEq')?.documentation?.examples.find((example) => example.table)?.table?.rows[1]?.[1]).toBe('');
        expect(registry.get('Abs')?.documentation?.examples.every((example) => example.table === undefined)).toBe(true);
    });

    // Hover shows examples as pi-analysis code, so each one must be a valid expression.
    it('documents only examples that parse', () => {
        const broken = readdirSync(FUNCTION_REFERENCE_DIR)
            .filter((file) => file.toLowerCase().endsWith('.json'))
            .flatMap((file) => {
                const result = validateFunctionDocumentation(JSON.parse(readFileSync(join(FUNCTION_REFERENCE_DIR, file), 'utf8')));

                return result.ok ? result.value.examples.map((example) => `${result.value.name}: ${example.code}`) : [];
            })
            .filter((entry) => parseExpressionText(entry.slice(entry.indexOf(': ') + 2)).diagnostics.length > 0);

        expect(broken).toEqual([]);
    });

    it('tolerates malformed example tables', () => {
        const validate = (table: unknown) => validateFunctionDocumentation({ Name: 'F', Example: [{ code: 'F()', table }] });
        const ragged = validate([{ A: 'x' }, 'junk', { B: 2, A: { nested: true } }, {}]);

        expect(ragged.ok && ragged.value.examples[0]?.table).toEqual({ columns: ['A', 'B'], rows: [['x', ''], ['', '2']] });
        expect(ragged.ok && ragged.warnings).toEqual(['An entry of "table" is not an object and was ignored.', 'Field "A" is not a string and was ignored.']);

        const notArray = validate('Name Expression');

        expect(notArray.ok && notArray.value.examples[0]).toEqual({ code: 'F()', description: '' });
        expect(notArray.ok && notArray.warnings).toEqual(['Field "table" is not an array and was ignored.']);

        const empty = validate([]);

        expect(empty.ok && 'table' in (empty.value.examples[0] ?? {})).toBe(false);
    });

    it('exposes argument roles and access semantics', () => {
        expect([0, 1, 2, 3].map((index) => registry.roleOf('TimeGT', index))).toEqual(['attribute', 'time', 'time', 'value']);
        expect(registry.accessOf('TagAvg')).toBe('summary');
        expect(registry.accessOf('TimeLT')).toBe('timeRange');
        expect(registry.accessOf('PrevVal')).toBe('previousEvent');
        expect(registry.accessOf('RecordedValues')).toBe('recordedValues');
        expect(registry.accessOf('Abs')).toBe('none');
    });
});

describe('single-quoted classification', () => {
    it('recognises PI time syntax', () => {
        expect(['*', '*-24h', "-1h", '+30m', 't+8h', 'y-1d', '01-Jan-2024', '2024-01-31T10:00:00Z', '_-30s'].map(timeLikeness)).toEqual(
            Array(9).fill('strong')
        );
        expect(['t', 'today', 'Mon'].map(timeLikeness)).toEqual(['weak', 'weak', 'weak']);
        expect(['att1', 'Burner1|GasFlowError', 'Temperature'].map(timeLikeness)).toEqual(['none', 'none', 'none']);
    });

    it('classifies by path syntax, argument role and time syntax', () => {
        expect(classifySingleQuoted('Burner1|GasFlowError', 'time')).toEqual({ kind: 'attribute', reason: 'pathSyntax' });
        expect(classifySingleQuoted('att1', 'attribute')).toEqual({ kind: 'attribute', reason: 'argumentRole' });
        expect(classifySingleQuoted('*-1h', 'time')).toEqual({ kind: 'time', reason: 'argumentRole' });
        expect(classifySingleQuoted('StartAttr', 'time')).toEqual({ kind: 'ambiguous', reason: 'argumentRole' });
        expect(classifySingleQuoted('*-24h', undefined)).toEqual({ kind: 'time', reason: 'timeSyntax' });
        expect(classifySingleQuoted('t', undefined)).toEqual({ kind: 'ambiguous', reason: 'timeSyntax' });
        expect(classifySingleQuoted('att1', undefined)).toEqual({ kind: 'attribute', reason: 'defaultAttribute' });
    });

    it('parses attribute paths', () => {
        expect(parseAttributePath('Burner1|GasFlowError')).toMatchObject({
            isAbsolute: false,
            elementPath: 'Burner1',
            attributePath: 'GasFlowError',
            normalized: 'burner1|gasflowerror'
        });
        expect(parseAttributePath('\\\\Server\\DB\\Plant\\Unit1|Temp')).toMatchObject({ isAbsolute: true, server: 'Server', database: 'DB' });
        expect(parseAttributePath('..\\Sibling|Attr').parentRelative).toBe(true);
        expect(parseAttributePath('%Element%|Attr').hasSubstitution).toBe(true);
    });
});

describe('semantic model of the representative document', () => {
    const analysis = analyze(REPRESENTATIVE);
    const { symbols } = analysis;

    it('has no diagnostics', () => {
        expect([...analysis.syntaxDiagnostics, ...analysis.semanticDiagnostics]).toEqual([]);
    });

    it('links all seven mappings to their assignments', () => {
        expect(symbols.mappings.links.map((link) => [link.entry.variableName, link.status, link.assignment?.name])).toEqual([
            ['TimeMeltingSeg', 'linked', 'TimeMeltingSeg'],
            ['out1', 'linked', 'out1'],
            ['out2', 'linked', 'out2'],
            ['Variable1', 'linked', 'Variable1'],
            ['Variable2', 'linked', 'Variable2'],
            ['out3', 'linked', 'out3'],
            ['out4', 'linked', 'out4']
        ]);
    });

    it('distinguishes intermediate assignments from mapped outputs', () => {
        expect(symbols.assignments.map((a) => `${a.name}:${a.role}`)).toEqual([
            'ST:intermediate',
            'END:intermediate',
            'TimeMeltingSeg:mappedOutput',
            'out1:mappedOutput',
            'out2:mappedOutput',
            'out3:mappedOutput',
            'out4:mappedOutput',
            'Variable1:mappedOutput',
            'Variable2:mappedOutput'
        ]);
    });

    it('classifies time values and attribute references', () => {
        expect(symbols.timeValues.map((t) => t.raw)).toEqual([`'*-24h'`, `'*'`]);
        expect(new Set(symbols.attributeReferences.map((a) => `${a.value}:${a.status}:${a.context.access}`))).toEqual(
            new Set([
                'Burner1|GasFlowError:relative:timeRange',
                'Burner1|GasFlowSP:relative:current',
                'Burner2|GasFlowError:relative:timeRange',
                'Burner2|GasFlowSP:relative:current',
                'Burner1|CombAirFlowSP-PV:relative:timeRange',
                'Burner2|CombAirFlowSP-PV:relative:timeRange'
            ])
        );
    });

    it('treats references inside comments as inactive', () => {
        const names = [
            ...symbols.functionCalls.map((c) => c.name),
            ...symbols.attributeReferences.map((a) => a.value),
            ...symbols.variableReferences.map((v) => v.name)
        ];

        expect(names).not.toContain('TimeEq');
        expect(names.some((name) => name.includes('CurrentFurnacePhase'))).toBe(false);
        expect(analysis.dependencies.edges.some((edge) => edge.from.type === 'attribute' && edge.from.path.raw.includes('CurrentFurnacePhase'))).toBe(false);
    });

    it('records schedule metadata', () => {
        expect(symbols.schedule).toEqual({
            outputTime: '',
            timeRule: 'Periodic',
            timeRuleConfig: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat',
            timeRuleConfigFields: expect.any(Array) as unknown
        });
    });

    it('extracts temporal, data and output dependencies', () => {
        const out1Edges = analysis.dependencies.edges
            .filter((edge) => edge.to.type === 'variable' && edge.to.key === 'out1')
            .map((edge) => `${edge.kind}:${edge.from.type === 'attribute' ? edge.from.path.raw : edge.from.type === 'variable' ? edge.from.name : '?'}`);

        expect(out1Edges).toEqual([
            'temporal:ST',
            'temporal:END',
            'data:TimeMeltingSeg',
            'temporal:Burner1|GasFlowError',
            'data:Burner1|GasFlowSP'
        ]);

        const outputs = analysis.dependencies.edges.filter((edge) => edge.kind === 'output');

        expect(outputs).toHaveLength(7);
        expect(outputs[1]?.to.type === 'attribute' && outputs[1].to.path.raw).toBe('CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting');
    });
});

describe('semantic diagnostics', () => {
    const header = (lines: string[]): string => `// AnalysisRuleVariableMapping:\n${lines.map((l) => `// ${l}`).join('\n')}\n`;

    it('reports a mapping to a missing assignment', () => {
        const analysis = analyze(`${header(['out1||A|B;', 'ghost||A|C;'])}out1 := 1;`);

        expect(codes(analysis)).toEqual(['mapping-missing-assignment']);
        expect(analysis.mappings.links.map((l) => l.status)).toEqual(['linked', 'missingAssignment']);
    });

    it('reports duplicate mappings, variables mapped twice and shared outputs', () => {
        const analysis = analyze(`${header(['a||X|Y;', 'a||X|Y;', 'a||X|Z;', 'b||X|Z;'])}a := 1;\nb := 2;`);

        expect(codes(analysis)).toEqual(['duplicate-mapping', 'variable-mapped-multiple-times', 'output-targeted-multiple-times']);
    });

    it('allows intermediate variables without mappings and multiple mapped outputs', () => {
        const analysis = analyze(`${header(['o1||P|One;', 'o2||P|Two;'])}tmp := 2;\no1 := tmp * 2;\no2 := tmp * 3;`);

        expect(codes(analysis)).toEqual([]);
        expect(analysis.symbols.assignments.map((a) => a.role)).toEqual(['intermediate', 'mappedOutput', 'mappedOutput']);
    });

    it('reports references to variables defined later, self references and unknown variables', () => {
        const analysis = analyze('a := b + 1;\nb := 2;\nc := c + 1;\nd := missing;');

        expect(codes(analysis)).toEqual(['variable-defined-later', 'self-reference', 'undefined-variable']);
    });

    it('reports undefined functions but never keywords', () => {
        const analysis = analyze('x := IF a AND NOT b OR c IN (1, 2) THEN Foo(1) ELSE TagAvg(\'t1\', \'*-1h\', \'*\');', 'file:///a.piafexp');

        expect(codes(analysis).filter((c) => c === 'undefined-function')).toEqual(['undefined-function']);
        expect(analysis.semanticDiagnostics.find((d) => d.code === 'undefined-function')?.message).toContain('Foo');
    });

    it('requires parentheses for Exit and NoOutput', () => {
        expect(codes(analyze('x := IF a THEN 1 ELSE Exit;\na := 1;'))).toContain('missing-parentheses');
        expect(codes(analyze('x := IF 1 THEN 1 ELSE NoOutput;'))).toEqual(['missing-parentheses']);
        expect(codes(analyze('x := IF 1 THEN 1 ELSE NoOutput();'))).toEqual([]);
    });

    it('keeps the legacy invalid-operator diagnostics and the != warning', () => {
        const analysis = analyze('a := 1;\nx := IF a == 1 && a != 2 THEN 1 ELSE 0;');

        expect(codes(analysis)).toEqual(['invalid-operator', 'invalid-operator', 'bang-equals']);
        expect(analysis.syntaxDiagnostics[0]?.message).toBe('Invalid PI Analysis operator "==". Use "=" for equality.');
    });

    it('reports duplicate assignments and = used instead of :=', () => {
        expect(codes(analyze('a := 1;\na := 2;'))).toEqual(['duplicate-assignment']);
        expect(codes(analyze('a := 1;\nb = 2;'))).toContain('equals-instead-of-assign');
    });

    it('reports argument count problems from function semantics', () => {
        expect(codes(analyze(`x := TimeGT('a', '*-1h', '*');`))).toEqual(['argument-count']);
    });

    it('accepts both forms of LinRegr and gives their arguments the right roles', () => {
        const form = (call: string) => {
            const analysis = analyze(`x := ${call};`);

            return { codes: codes(analysis), attributes: analysis.symbols.attributeReferences.map((a) => a.value), times: analysis.symbols.timeValues.map((t) => t.value) };
        };

        expect(form("LinRegr('att1', 't', '+1h')")).toEqual({ codes: [], attributes: ['att1'], times: ['t', '+1h'] });
        expect(form("LinRegr('att1', 't', '+1h', 80)")).toEqual({ codes: [], attributes: ['att1'], times: ['t', '+1h'] });
        expect(form("LinRegr('att1', 'att2', 1, 't', '+1h')")).toEqual({ codes: [], attributes: ['att1', 'att2'], times: ['t', '+1h'] });
        expect(form("LinRegr('att1', 'att2', 0, 't', '+1h', 80)")).toEqual({ codes: [], attributes: ['att1', 'att2'], times: ['t', '+1h'] });
        expect(form("LinRegr('att1', 't')").codes).toContain('argument-count');
    });

    it('classifies single-quoted values in double-quoted state comparisons', () => {
        const analysis = analyze(`x := IF 'Valve|State' = "Open" THEN TimeEq('Valve|State', '*-1h', '*', "Open") ELSE 0;`);

        expect(analysis.symbols.attributeReferences.map((a) => a.context.inCondition)).toEqual([true, false]);
        expect(analysis.dependencies.edges.map((e) => e.kind)).toEqual(['control', 'temporal']);
    });
});
