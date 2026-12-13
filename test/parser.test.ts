import { describe, expect, it } from 'vitest';
import type {
    AssignmentStatement,
    TimeRuleConfigMetadata,
    VariableMappingSection
} from '../src/language/ast';
import { parseDocument } from '../src/language/parser';
import { printLossless, toSExpression } from '../src/language/serializer';
import { REPRESENTATIVE } from './helpers';

function expr(text: string): string {
    const result = parseDocument(text);

    return toSExpression(result.document.statements[0]?.expression);
}

function errors(text: string): string[] {
    return parseDocument(text).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
}

function mappingSection(text: string): VariableMappingSection {
    const section = parseDocument(text).document.sections.find((s) => s.kind === 'VariableMappingSection');

    if (section?.kind !== 'VariableMappingSection') {
        throw new Error('No mapping section');
    }

    return section;
}

describe('parser: representative exported document', () => {
    const result = parseDocument(REPRESENTATIVE);
    const { document } = result;

    it('parses without diagnostics', () => {
        expect(result.diagnostics).toEqual([]);
    });

    it('prints back byte-for-byte', () => {
        expect(printLossless(document)).toBe(REPRESENTATIVE);
    });

    it('models the header sections in order', () => {
        expect(document.sections.map((s) => s.kind)).toEqual([
            'VariableMappingSection',
            'AnalysisOutputTimeSection',
            'TimeRuleMetadata',
            'TimeRuleConfigMetadata'
        ]);
    });

    it('parses all seven mappings in order with exact ranges', () => {
        const section = mappingSection(REPRESENTATIVE);

        expect(section.entries.map((e) => [e.variableName, e.outputAttributePath])).toEqual([
            ['TimeMeltingSeg', 'CombustionDashboard|Daily|TimeMelting'],
            ['out1', 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting'],
            ['out2', 'CombustionDashboard|Daily|Burner2GasFlowMainBurnerOvershooting'],
            ['Variable1', 'CombustionDashboard|Daily|Burner1CombAirFlowMainBurnerSP-PVUnderRange'],
            ['Variable2', 'CombustionDashboard|Daily|Burner2CombAirFlowMainBurnerSP-PVUnderRange'],
            ['out3', 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerSP-PVUnderRange'],
            ['out4', 'CombustionDashboard|Daily|Burner2GasFlowMainBurnerSP-PVUnderRange']
        ]);

        for (const entry of section.entries) {
            expect(REPRESENTATIVE.slice(entry.variableRange.start, entry.variableRange.end)).toBe(entry.variableName);
            expect(REPRESENTATIVE.slice(entry.outputAttributeRange.start, entry.outputAttributeRange.end)).toBe(entry.outputAttributePath);
            expect(entry.separatorRange && REPRESENTATIVE.slice(entry.separatorRange.start, entry.separatorRange.end)).toBe('||');
            expect(entry.semicolonRange && REPRESENTATIVE.slice(entry.semicolonRange.start, entry.semicolonRange.end)).toBe(';');
        }

        expect(section.entries.map((e) => e.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it('keeps an empty AnalysisOutputTime, the TimeRule value and the raw config string', () => {
        const [, outputTime, timeRule, config] = document.sections;

        expect(outputTime).toMatchObject({ kind: 'AnalysisOutputTimeSection', value: '' });
        expect(timeRule).toMatchObject({ kind: 'TimeRuleMetadata', value: 'Periodic' });
        expect(config).toMatchObject({
            kind: 'TimeRuleConfigMetadata',
            value: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat'
        });
        expect((config as TimeRuleConfigMetadata).fields.map((f) => [f.key, f.value])).toEqual([
            ['Offset', '86340'],
            ['Day', 'Sun, Mon, Tue, Wed, Thu, Fri, Sat']
        ]);
    });

    it('keeps <br> markers as HtmlBreakTrivia', () => {
        expect(document.htmlBreaks.map((b) => [b.raw, b.markers.length])).toEqual([
            ['<br><br>', 2],
            ['<br><br>', 2],
            ['<br><br>', 2],
            ['<br>', 1]
        ]);
    });

    it('parses assignments in source order and attaches the trailing comment', () => {
        const names = document.statements.map((s) => (s.kind === 'AssignmentStatement' ? s.name : '?'));

        expect(names).toEqual(['ST', 'END', 'TimeMeltingSeg', 'out1', 'out2', 'out3', 'out4', 'Variable1', 'Variable2']);
        expect(document.statements.every((s) => s.semicolonRange !== undefined)).toBe(true);

        const trailing = document.comments.find((c) => c.trailingOf !== undefined);

        expect(trailing?.raw).toBe(`//TimeEq('System|CurrentFurnacePhase',ST,END,"Melting")`);
        expect((trailing?.trailingOf as AssignmentStatement).name).toBe('TimeMeltingSeg');
    });

    it('preserves quote kinds in expressions', () => {
        const st = document.statements[0];

        expect(toSExpression(st?.expression)).toBe(`'*-24h'`);
        expect(toSExpression(document.statements[3]?.expression)).toBe(
            `(* (/ (call TimeLT (attr 'Burner1|GasFlowError') ST END (* (attr 'Burner1|GasFlowSP') 0.01)) TimeMeltingSeg) 100)`
        );
    });
});

describe('parser: metadata', () => {
    it('parses a populated AnalysisOutputTime', () => {
        const doc = parseDocument('// AnalysisOutputTime: EndOfPeriod\nA := 1;').document;

        expect(doc.sections[0]).toMatchObject({ kind: 'AnalysisOutputTimeSection', value: 'EndOfPeriod' });
    });

    it('reports malformed mapping entries without losing text', () => {
        const text = '// AnalysisRuleVariableMapping:\n// first||A; broken;\n// ||Path;\n// out1||;\n// ok||A|B\nok := 1;';
        const result = parseDocument(text);
        const section = mappingSection(text);

        expect(section.entries.map((e) => [e.variableName, e.outputAttributePath])).toEqual([
            ['first', 'A'],
            ['broken', ''],
            ['', 'Path'],
            ['out1', ''],
            ['ok', 'A|B']
        ]);
        expect(result.diagnostics.map((d) => d.code)).toEqual([
            'malformed-mapping',
            'mapping-missing-variable',
            'mapping-missing-output',
            'mapping-missing-semicolon'
        ]);
        expect(printLossless(result.document)).toBe(text);
    });

    it('keeps mapping-section lines without || as ordinary comments', () => {
        const section = mappingSection('// AnalysisRuleVariableMapping:\n// a||X;\n// a note\n// b||Y;\na := 1; b := 2;');

        expect(section.entries.map((e) => e.variableName)).toEqual(['a', 'b']);
        expect(section.comments.map((c) => c.raw)).toEqual(['// a note']);
    });

    it('supports several mappings on one line', () => {
        const section = mappingSection('// AnalysisRuleVariableMapping:\n// a||X|Y; b||Z;\na := 1; b := 2;');

        expect(section.entries.map((e) => `${e.variableName}->${e.outputAttributePath}`)).toEqual(['a->X|Y', 'b->Z']);
    });

    it('warns about duplicate and out-of-order header sections', () => {
        const codes = parseDocument('// TimeRule: Periodic\n// AnalysisOutputTime:\n// TimeRule: Natural\n').diagnostics.map((d) => d.code);

        expect(codes).toContain('duplicate-metadata-section');
        expect(codes).toContain('metadata-order');
    });

    it('accepts a document without a header', () => {
        const result = parseDocument('A := 1;');

        expect(result.document.sections).toEqual([]);
        expect(result.diagnostics).toEqual([]);
    });

    it('accepts an empty and a header-only document', () => {
        expect(parseDocument('').document.items).toEqual([]);
        expect(parseDocument('// AnalysisOutputTime:\n// TimeRule: Periodic').diagnostics).toEqual([]);
    });
});

describe('parser: expressions and precedence', () => {
    it('applies OR < AND < comparison < additive < multiplicative < power', () => {
        expect(expr('a OR b AND c = d + e * f ^ g')).toBe('(OR a (AND b (= c (+ d (* e (^ f g))))))');
    });

    it('treats ^ as right-associative', () => {
        expect(expr('2 ^ 3 ^ 2')).toBe('(^ 2 (^ 3 2))');
    });

    it('binds unary minus and NOT tighter than ^ and comparisons', () => {
        expect(expr('-2 ^ 2')).toBe('(^ (neg 2) 2)');
        expect(expr('NOT a = b')).toBe('(= (NOT a) b)');
        expect(expr('NOT a AND b')).toBe('(AND (NOT a) b)');
        expect(expr('NOT (a = b)')).toBe('(NOT (paren (= a b)))');
    });

    it('parses left-associative arithmetic', () => {
        expect(expr('a - b - c')).toBe('(- (- a b) c)');
        expect(expr('a / b * c')).toBe('(* (/ a b) c)');
    });

    it('parses Mod as an infix multiplicative operator', () => {
        expect(expr('x Mod 3 + 1')).toBe('(+ (MOD x 3) 1)');
    });

    it('parses IN sets and ranges with a dedicated node', () => {
        expect(expr('1 In (9, 10)')).toBe('(IN 1 (set 9 10))');
        expect(expr('2 In (1...10)')).toBe('(IN 2 (set (range 1 ... 10)))');
        expect(expr('2 In (1.5..10)')).toBe('(IN 2 (set (range 1.5 .. 10)))');
        expect(expr('x IN (1, 2) AND y')).toBe('(AND (IN x (set 1 2)) y)');
        expect(expr('NOT (1 In (1...10))')).toBe('(NOT (paren (IN 1 (set (range 1 ... 10)))))');
    });

    it('parses keywords case-insensitively', () => {
        expect(expr('if a and b then 1 else 0')).toBe('(if (AND a b) 1 0)');
        expect(expr('If a Or b Then 1 Else 0')).toBe('(if (OR a b) 1 0)');
    });

    it('parses nested IF expressions as right-nested ELSE IF chains', () => {
        expect(expr('if a > 100 then 100 else if a < 0 then 0 else a')).toBe('(if (> a 100) 100 (if (< a 0) 0 a))');
        expect(expr('1 + IF a THEN 2 ELSE 3')).toBe('(+ 1 (if a 2 3))');
        expect(expr('Max(IF a THEN 1 ELSE 2, 3)')).toBe('(call Max (if a 1 2) 3)');
    });

    it('distinguishes Exit() from NoOutput() as function calls', () => {
        expect(expr(`IF 'att1' < 100 THEN 'att1' ELSE Exit()`)).toBe(`(if (< 'att1' 100) 'att1' (call Exit))`);
        expect(expr(`IF 'att1' < 100 THEN 'att1' ELSE NoOutput()`)).toBe(`(if (< 'att1' 100) 'att1' (call NoOutput))`);
    });

    it('keeps single-quoted values, attribute paths and double-quoted strings distinct', () => {
        expect(expr(`TimeEq('att1', '*-30s', '*', "Normal")`)).toBe(`(call TimeEq 'att1' '*-30s' '*' "Normal")`);
        expect(expr(`'Burner1|GasFlowError' > 0`)).toBe(`(> (attr 'Burner1|GasFlowError') 0)`);
        expect(expr(`'\\\\Server\\DB\\Element|Attr'`)).toBe(`(attr '\\\\Server\\DB\\Element|Attr')`);
    });

    it('parses boolean literals and $val placeholders', () => {
        expect(expr('IF TRUE THEN false ELSE x')).toBe('(if TRUE false x)');
        expect(expr('FilterData(a1, $val > 5)')).toBe('(call FilterData a1 (> $val 5))');
    });

    it('parses Curve pairs as tuple lists', () => {
        expect(expr('Curve(x, (1,2) (3,4))')).toBe('(call Curve x (tuples (tuple 1 2) (tuple 3 4)))');
    });

    it('recovers from operators borrowed from other languages', () => {
        const result = parseDocument('IF a == 1 && b THEN 1 ELSE 0');

        expect(toSExpression(result.document.statements[0]?.expression)).toBe('(if (AND (= a 1) b) 1 0)');
        expect(result.diagnostics.map((d) => [d.code, d.severity])).toEqual([
            ['invalid-operator', 'warning'],
            ['invalid-operator', 'warning']
        ]);
    });
});

describe('parser: statements and recovery', () => {
    it('parses ordered assignments terminated by semicolons', () => {
        const doc = parseDocument('a := 1;\nb := a + 1;\nc := b * 2;').document;

        expect(doc.statements.map((s) => [s.kind, s.index, s.raw])).toEqual([
            ['AssignmentStatement', 0, 'a := 1;'],
            ['AssignmentStatement', 1, 'b := a + 1;'],
            ['AssignmentStatement', 2, 'c := b * 2;']
        ]);
    });

    it('reports a missing semicolon between statements and continues', () => {
        const result = parseDocument('a := 1\nb := 2;');

        expect(result.document.statements.map((s) => s.raw)).toEqual(['a := 1', 'b := 2;']);
        expect(result.diagnostics.map((d) => [d.code, d.severity])).toEqual([['missing-semicolon', 'error']]);
    });

    it('only warns when the final statement lacks a semicolon', () => {
        expect(parseDocument('a := 1;\nb := 2').diagnostics.map((d) => [d.code, d.severity])).toEqual([['missing-semicolon', 'warning']]);
    });

    it('recovers from malformed assignments and keeps partial nodes', () => {
        const text = 'a := ;\nb := 1 +;\nc := (1 + 2;\nd := f(1, 2;\ne := 1 2 3;\nok := 5;';
        const result = parseDocument(text);
        const names = result.document.statements.map((s) => (s.kind === 'AssignmentStatement' ? s.name : s.kind));

        expect(names).toEqual(['a', 'b', 'c', 'd', 'e', 'ok']);
        expect(result.document.statements.map((s) => s.hasSyntaxErrors)).toEqual([true, true, true, true, true, false]);
        expect(toSExpression(result.document.statements[1]?.expression)).toBe('(+ 1 <error>)');
        expect(toSExpression(result.document.statements[3]?.expression)).toBe('(call f 1 2)');
        expect(result.document.statements[4]?.recovered?.raw).toBe('2 3');
        expect(printLossless(result.document)).toBe(text);
    });

    it('reports incomplete IF expressions', () => {
        expect(errors('x := IF a THEN 1;')).toEqual(['missing-else']);
        expect(errors('x := IF a 1 ELSE 2;')).toContain('missing-then');
    });

    it('reports unclosed strings and comments', () => {
        expect(errors(`x := 'abc;`)).toContain('unclosed-string');
        expect(errors('x := "abc;')).toContain('unclosed-string');
        expect(errors('x := 1; /* never closed')).toContain('unclosed-comment');
    });

    it('never throws on arbitrary input', () => {
        const samples = [')))', ';;;', ':= :=', '((((((((', 'IF IF IF', '<br', '//', '/_', `'`, '"', 'a := b := c;', '@#$%', '1...', 'x In', 'x In (', '(1,'];

        for (const sample of samples) {
            const result = parseDocument(sample);

            expect(printLossless(result.document)).toBe(sample);
        }

        const deep = '('.repeat(2000) + '1' + ')'.repeat(2000);

        expect(() => parseDocument(deep)).not.toThrow();
    });

    it('marks statements with interior comments or <br> markers', () => {
        const doc = parseDocument('a := 1 /* c */ + 2;\nb := 1\n<br>+ 2;\nc := 3; // trailing').document;

        expect(doc.statements.map((s) => s.hasInteriorTrivia)).toEqual([true, true, false]);
    });

    it('round-trips CRLF documents losslessly', () => {
        const text = REPRESENTATIVE.replace(/\n/g, '\r\n');
        const result = parseDocument(text);

        expect(result.diagnostics).toEqual([]);
        expect(printLossless(result.document)).toBe(text);
        expect(mappingSection(text).entries).toHaveLength(7);
    });
});
