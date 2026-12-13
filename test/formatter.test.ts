import { describe, expect, it } from 'vitest';
import { applyFormatEdits, formatDocument, formatParsed, formatRanges } from '../src/formatter/formatter';
import type { FormatterOptions } from '../src/formatter/formatter';
import { LineMap } from '../src/language/source';
import { parseDocument } from '../src/language/parser';
import { toSExpression } from '../src/language/serializer';
import { tokenize } from '../src/language/tokenizer';
import { REPRESENTATIVE, analyze, readFixture } from './helpers';

const FIXTURES = ['representative.piafexp', 'nested-if.piafexp', 'malformed.piafexp'];

function quotedTokens(text: string): string[] {
    return tokenize(text)
        .filter((t) => t.kind === 'SingleQuoted' || t.kind === 'DoubleQuoted' || t.kind === 'LineComment' || t.kind === 'BlockComment' || t.kind === 'HtmlBreak')
        .map((t) => t.text);
}

function structure(text: string): string[] {
    return parseDocument(text).document.statements.map((s) => `${s.kind === 'AssignmentStatement' ? s.name : '_'}=${toSExpression(s.expression)}${s.semicolonRange ? ';' : ''}`);
}

describe('formatter: ported legacy cases (quotes preserved)', () => {
    it('keeps a short IF inline', () => {
        const input = "if FireOn = 1 then TagMax('Burner2|CombAirFlowOut', '*-40s', '*-6s') else NoOutput()";

        expect(formatDocument(input)).toBe(input);
    });

    it('keeps a short nested IF chain inline', () => {
        const input = 'if out1Aux > 100 then 100 else if out1Aux < 0 then 0 else out1Aux';

        expect(formatDocument(input)).toBe(input);
    });

    it('joins a short IF chain that was split across lines', () => {
        expect(formatDocument('x := if a > 1\nthen 1\nelse if a < 0\nthen 0\nelse a;')).toBe('x := if a > 1 then 1 else if a < 0 then 0 else a;');
    });

    it('breaks a nested IF chain only when it exceeds maxLineLength', () => {
        const input = 'if out1Aux > 100 then 100 else if out1Aux < 0 then 0 else out1Aux';

        expect(formatDocument(input, { maxLineLength: input.length })).toBe(input);
        expect(formatDocument(input, { maxLineLength: input.length - 1 })).toBe(
            'if out1Aux > 100\nthen 100\nelse if out1Aux < 0\nthen 0\nelse out1Aux'
        );
    });

    it('breaks a long IF condition at AND without converting quotes', () => {
        const input = "if A=1 and 'Burner1|CombAirCycleValvePos'<>'Open' and PrevVal('Burner1|CombAirCycleValvePos','*')='Open' and TimeEq('Burner1|CombAirCycleValvePos','*-30s','*','Open')>20 then 1 else 0";

        expect(formatDocument(input)).toBe(
            [
                'if A = 1',
                "and 'Burner1|CombAirCycleValvePos' <> 'Open'",
                "and PrevVal('Burner1|CombAirCycleValvePos', '*') = 'Open'",
                "and TimeEq('Burner1|CombAirCycleValvePos', '*-30s', '*', 'Open') > 20",
                'then 1',
                'else 0'
            ].join('\n')
        );
    });

    it('breaks nested long IF chains and their conditions', () => {
        const input = "if out1Aux > 100 then 100 else if A=1 and 'Burner1|CombAirCycleValvePos'<>'Open' and PrevVal('Burner1|CombAirCycleValvePos','*')='Open' and TimeEq('Burner1|CombAirCycleValvePos','*-30s','*','Open')>20 then 1 else 0";

        expect(formatDocument(input)).toBe(
            [
                'if out1Aux > 100',
                'then 100',
                'else if A = 1',
                "and 'Burner1|CombAirCycleValvePos' <> 'Open'",
                "and PrevVal('Burner1|CombAirCycleValvePos', '*') = 'Open'",
                "and TimeEq('Burner1|CombAirCycleValvePos', '*-30s', '*', 'Open') > 20",
                'then 1',
                'else 0'
            ].join('\n')
        );
    });

    it('normalises operator spacing', () => {
        expect(formatDocument('Abs(a)+ b')).toBe('Abs(a) + b');
    });
});

describe('formatter: export format preservation', () => {
    const formatted = formatDocument(REPRESENTATIVE);

    it('preserves the header, mappings, schedule and <br> markers exactly', () => {
        const headerEnd = REPRESENTATIVE.indexOf('<br><br>');

        expect(formatted.slice(0, headerEnd)).toBe(REPRESENTATIVE.slice(0, headerEnd));
        expect(formatted.match(/<br>/g)?.length).toBe(REPRESENTATIVE.match(/<br>/g)?.length);
        expect(formatted).toContain('// TimeRuleConfigString: Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat\n<br><br>\n');
    });

    it('only normalises expression spacing in the representative document', () => {
        expect(formatted.replace(/\s+/g, '')).toBe(REPRESENTATIVE.replace(/\s+/g, ''));
        expect(formatted).toContain("out3 := TimeGT('Burner1|GasFlowError', ST, END, 0) / TimeMeltingSeg * 100;");
        expect(formatted).toContain(`TimeMeltingSeg := 86400;//TimeEq('System|CurrentFurnacePhase',ST,END,"Melting")`);
    });

    it('preserves identifier casing and assignment order', () => {
        const names = (text: string): string[] => parseDocument(text).document.statements.map((s) => (s.kind === 'AssignmentStatement' ? s.name : ''));

        expect(names(formatted)).toEqual(names(REPRESENTATIVE));
        expect(formatted).toContain('ST := ');
        expect(formatted).not.toContain('st := ');
    });

    it('keeps the semantic model identical after formatting', () => {
        const before = analyze(REPRESENTATIVE);
        const after = analyze(formatted);

        expect(after.symbols.mappings.links.map((l) => `${l.entry.variableName}|${l.entry.outputAttributePath}|${l.status}`)).toEqual(
            before.symbols.mappings.links.map((l) => `${l.entry.variableName}|${l.entry.outputAttributePath}|${l.status}`)
        );
        expect(after.symbols.functionCalls.map((c) => c.name)).toEqual(before.symbols.functionCalls.map((c) => c.name));
        expect(after.symbols.schedule).toEqual(before.symbols.schedule);
    });

    it('normalises repeated <br> markers only when the option is enabled', () => {
        expect(formatDocument('a := 1;\n<br><br>\nb := 2;')).toBe('a := 1;\n<br><br>\nb := 2;');
        expect(formatDocument('a := 1;\n<br><br>\nb := 2;', { normalizeHtmlBreaks: true })).toBe('a := 1;\n<br>\nb := 2;');
    });

    it('preserves CRLF line endings', () => {
        const crlf = REPRESENTATIVE.replace(/\n/g, '\r\n');
        const result = formatDocument(crlf);

        expect(result).toBe(formatted.replace(/\n/g, '\r\n'));
        expect(result.replace(/\r\n/g, '')).not.toContain('\n');
    });
});

describe('formatter: invariants on every fixture', () => {
    for (const name of FIXTURES) {
        const input = readFixture(name);
        const once = formatDocument(input);

        it(`${name}: is idempotent`, () => {
            expect(formatDocument(once)).toBe(once);
        });

        it(`${name}: preserves quotes, comments and <br> markers`, () => {
            expect(quotedTokens(once)).toEqual(quotedTokens(input));
        });

        it(`${name}: preserves the parsed structure`, () => {
            expect(structure(once)).toEqual(structure(input));
        });

        it(`${name}: is idempotent at narrow widths`, () => {
            for (const maxLineLength of [20, 40, 60, 80]) {
                const narrow = formatDocument(input, { maxLineLength });

                expect(formatDocument(narrow, { maxLineLength })).toBe(narrow);
                expect(structure(narrow)).toEqual(structure(input));
            }
        });
    }
});

describe('formatter: layout rules', () => {
    it('moves arguments to one indented line before wrapping each one', () => {
        const input = "out3 := TimeGT('CombustionDashboard|Daily|Burner1GasFlowMainBurnerSP-PVSmoothed', ST, END, 0) / TimeMeltingSeg * 100;";

        expect(formatDocument(input)).toBe(
            ['out3 := TimeGT(', "    'CombustionDashboard|Daily|Burner1GasFlowMainBurnerSP-PVSmoothed', ST, END, 0", ') / TimeMeltingSeg * 100;'].join('\n')
        );
    });

    it('wraps function arguments at comma boundaries when one line is not enough', () => {
        const input = "out1 := TimeLT('Burner1|GasFlowErrorVeryLongAttributeName', ST, END, 'Burner1|GasFlowSPWithLongName' * 0.01) / TimeMeltingSeg * 100;";

        expect(formatDocument(input, { maxLineLength: 80 })).toBe(
            [
                'out1 := TimeLT(',
                "    'Burner1|GasFlowErrorVeryLongAttributeName',",
                '    ST,',
                '    END,',
                "    'Burner1|GasFlowSPWithLongName' * 0.01",
                ') / TimeMeltingSeg * 100;'
            ].join('\n')
        );
    });

    it('keeps existing mixed CRLF/LF line breaks and uses the dominant ending for new ones', () => {
        const input = "// AnalysisOutputTime:\r\n// TimeRule: Periodic\r\na:=1;\nb:=2;\r\nc := TimeGT('CombustionDashboard|Daily|Burner1GasFlowMainBurnerSP-PVSmoothed', ST, END, 0) / a * 100;\n";
        const output = formatDocument(input);

        expect(output).toBe(
            "// AnalysisOutputTime:\r\n// TimeRule: Periodic\r\na := 1;\nb := 2;\r\nc := TimeGT(\r\n    'CombustionDashboard|Daily|Burner1GasFlowMainBurnerSP-PVSmoothed', ST, END, 0\r\n) / a * 100;\n"
        );
        expect(formatDocument(output)).toBe(output);
        expect(formatDocument(input, { lineEnding: '\n' })).not.toContain('\r');
    });

    it('leaves already-formatted mixed-ending documents byte-for-byte unchanged', () => {
        const input = "a := 1;\r\nb := TagVal('Unit|In');\nc := a + b;\r\n";

        expect(formatDocument(input)).toBe(input);
    });

    it('never doubles carriage returns in verbatim statements', () => {
        const input = 'a := 1 /* keep */\r\n+ 2;\r\nb := 3;\r\n';

        expect(formatDocument(input)).toBe(input);
    });

    it('starts broken IF clauses at column 0 instead of aligning under IF', () => {
        expect(formatDocument('Clamped := if a > 100 then 100 else if a < 0 then 0 else a;', { maxLineLength: 40 })).toBe(
            ['Clamped := if a > 100', 'then 100', 'else if a < 0', 'then 0', 'else a;'].join('\n')
        );
    });

    it('does not align an IF nested in a THEN branch', () => {
        expect(formatDocument('res := IF a THEN IF b THEN 1 ELSE 2 ELSE 3;', { maxLineLength: 30 })).toBe(['res := IF a', 'THEN IF b THEN 1 ELSE 2', 'ELSE 3;'].join('\n'));
    });

    it('breaks only statements over maxLineLength, keeping the rest on one line', () => {
        const input = [
            "Max1 := if TagMax(Temp, 't', '*') < 100 then Exit() else TagMax(Temp, 't', '*');",
            "v1 := if Max1>600 then TagMax('Dashboard|Daily|Burner1GasFlowInjectorSetpointSmoothed','t','*') else NoOutput();",
            'out1 := if BadVal(v1) then NoOutput() else  if v1 >= 0 then v1 else NoOutput();',
            ''
        ].join('\r\n');

        const expected = [
            "Max1 := if TagMax(Temp, 't', '*') < 100 then Exit() else TagMax(Temp, 't', '*');",
            'v1 := if Max1 > 600',
            "then TagMax('Dashboard|Daily|Burner1GasFlowInjectorSetpointSmoothed', 't', '*')",
            'else NoOutput();',
            'out1 := if BadVal(v1) then NoOutput() else if v1 >= 0 then v1 else NoOutput();',
            ''
        ].join('\r\n');

        expect(formatDocument(input, { maxLineLength: 100 })).toBe(expected);
        expect(formatDocument(expected, { maxLineLength: 100 })).toBe(expected);
    });

    it('wraps long AND/OR chains outside IF with indentation', () => {
        const input = 'x := LongConditionNumberOne AND LongConditionNumberTwo AND LongConditionNumberThree OR LongConditionNumberFour;';

        expect(formatDocument(input, { maxLineLength: 60 })).toBe(
            ['x := LongConditionNumberOne', '    AND LongConditionNumberTwo', '    AND LongConditionNumberThree', '    OR LongConditionNumberFour;'].join('\n')
        );
        expect(formatDocument('x := LongConditionNumberOne AND LongConditionNumberTwo OR LongConditionNumberFour;', { maxLineLength: 60 })).toBe(
            ['x := LongConditionNumberOne AND LongConditionNumberTwo', '    OR LongConditionNumberFour;'].join('\n')
        );
    });

    it('keeps statements with interior comments or <br> markers verbatim', () => {
        const input = 'a := 1 /* keep */ +2;\nb := 1\n<br>+2;\nc:=3;';

        expect(formatDocument(input)).toBe('a := 1 /* keep */ +2;\nb := 1\n<br>+2;\nc := 3;');
    });

    it('never activates commented-out expressions', () => {
        const input = "x := 1;\n// y := TagVal('Plant|Secret');\n/* z := Exit(); */";
        const output = formatDocument(input);

        expect(output).toBe(input);
        expect(analyze(output).symbols.functionCalls).toEqual([]);
    });

    it('keeps malformed statements verbatim and formats the rest', () => {
        const output = formatDocument(readFixture('malformed.piafexp'));

        expect(output).toContain("good := TagVal('Plant|Input', '*') + 1;");
        expect(output).toContain("broken := TagVal('Plant|Input' + ;");
        expect(output).toContain('after := good * 2;');
    });

    it('does not format documents with unclosed strings or comments', () => {
        for (const input of ["a :=   1;\nb := 'open", 'a :=   1;\n/* open']) {
            expect(formatDocument(input)).toBe(input);
        }
    });

    it('preserves blank lines, trailing newline and keyword casing', () => {
        expect(formatDocument('a:=1;\n\n\nb:=IF a THEN 1 ELSE 2;\n')).toBe('a := 1;\n\n\nb := IF a THEN 1 ELSE 2;\n');
        expect(formatDocument('x := if a then 1 else 2;')).toBe('x := if a then 1 else 2;');
    });

    it('formats IN sets, ranges, unary operators and Mod', () => {
        expect(formatDocument('x:=NOT(a In (1...10)) AND -b^2>c Mod 3;')).toBe('x := NOT (a In (1...10)) AND -b ^ 2 > c Mod 3;');
    });

    it('handles an empty document', () => {
        expect(formatDocument('')).toBe('');
    });
});

describe('formatter: selected lines only', () => {
    /** Formats lines `first..last` (zero-based, inclusive) and returns the resulting text. */
    function formatLines(text: string, first: number, last: number, options: FormatterOptions = {}): string {
        const lines = new LineMap(text);
        const result = formatRanges(parseDocument(text), [{ start: lines.lineStart(first), end: lines.lineStart(last) + 1 }], options);

        return applyFormatEdits(text, result.edits);
    }

    const UNFORMATTED = ['a:=1;', 'b:=a*2;', '   c:=b+1;   ', 'd:=if c>1 then 1 else 0;', ''].join('\n');

    it('formats only the statements on the selected lines', () => {
        expect(formatLines(UNFORMATTED, 1, 2)).toBe(['a:=1;', 'b := a * 2;', 'c := b + 1;', 'd:=if c>1 then 1 else 0;', ''].join('\n'));
        expect(formatLines(UNFORMATTED, 3, 3)).toBe(['a:=1;', 'b:=a*2;', '   c:=b+1;   ', 'd := if c > 1 then 1 else 0;', ''].join('\n'));
    });

    it('formats the cursor line when the selection is empty', () => {
        const lines = new LineMap(UNFORMATTED);
        const cursor = lines.lineStart(1) + 3;

        expect(applyFormatEdits(UNFORMATTED, formatRanges(parseDocument(UNFORMATTED), [{ start: cursor, end: cursor }]).edits)).toBe(
            ['a:=1;', 'b := a * 2;', '   c:=b+1;   ', 'd:=if c>1 then 1 else 0;', ''].join('\n')
        );
    });

    it('does not include the next line when the selection ends at its first column', () => {
        const lines = new LineMap(UNFORMATTED);
        const result = formatRanges(parseDocument(UNFORMATTED), [{ start: lines.lineStart(0), end: lines.lineStart(1) }]);

        expect(applyFormatEdits(UNFORMATTED, result.edits)).toBe(['a := 1;', 'b:=a*2;', '   c:=b+1;   ', 'd:=if c>1 then 1 else 0;', ''].join('\n'));
    });

    it('formats a whole statement that is only partly selected', () => {
        const input = ['x := 1;', 'y:=if x>1', 'then 1', 'else 0;', 'z:=2;'].join('\n');

        expect(formatLines(input, 2, 2)).toBe(['x := 1;', 'y := if x > 1 then 1 else 0;', 'z:=2;'].join('\n'));
    });

    it('equals full-document formatting when every line is selected', () => {
        for (const text of [UNFORMATTED, REPRESENTATIVE, readFixture('nested-if.piafexp'), readFixture('malformed.piafexp'), 'a:=1;\r\nb:=2;\n   c:=3;']) {
            const lines = new LineMap(text);

            expect(formatLines(text, 0, lines.lineCount - 1)).toBe(formatDocument(text));
            expect(formatLines(text, 0, lines.lineCount - 1, { lineEnding: '\n' })).toBe(formatDocument(text, { lineEnding: '\n' }));
        }
    });

    it('handles several selections, including two on the same line, without double edits', () => {
        const text = UNFORMATTED;
        const lines = new LineMap(text);
        const result = formatRanges(parseDocument(text), [
            { start: lines.lineStart(2), end: lines.lineStart(2) + 2 },
            { start: lines.lineStart(2) + 5, end: lines.lineStart(2) + 6 },
            { start: lines.lineStart(0), end: lines.lineStart(0) }
        ]);

        expect(applyFormatEdits(text, result.edits)).toBe(['a := 1;', 'b:=a*2;', 'c := b + 1;', 'd:=if c>1 then 1 else 0;', ''].join('\n'));
    });

    it('keeps headers, comments, quotes and <br> markers on the selected lines', () => {
        const lines = new LineMap(REPRESENTATIVE);

        for (let line = 0; line < lines.lineCount; line += 1) {
            const formatted = formatLines(REPRESENTATIVE, line, line);

            expect(quotedTokens(formatted)).toEqual(quotedTokens(REPRESENTATIVE));
            expect(structure(formatted)).toEqual(structure(REPRESENTATIVE));
        }
    });

    it('changes nothing when the document is severely broken', () => {
        const result = formatRanges(parseDocument("a:=1;\nb := 'open"), [{ start: 0, end: 3 }]);

        expect(result.edits).toEqual([]);
        expect(result.skippedReason).toBeDefined();
        expect(formatParsed(parseDocument("a:=1;\nb := 'open")).changed).toBe(false);
    });
});
