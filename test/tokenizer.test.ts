import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/language/tokenizer';
import { REPRESENTATIVE, assertTokenRanges, significantPairs, tokenPairs } from './helpers';

describe('tokenizer: ported legacy cases', () => {
    it('tokenizes a simple IF expression with exact positions', () => {
        const tokens = tokenize('IF A = 1 THEN 100 ELSE 0');

        expect(tokens.filter((t) => t.kind !== 'EndOfFile').map((t) => [t.kind, t.text, t.range.start, t.range.end])).toEqual([
            ['Keyword', 'IF', 0, 2],
            ['Whitespace', ' ', 2, 3],
            ['Identifier', 'A', 3, 4],
            ['Whitespace', ' ', 4, 5],
            ['Equals', '=', 5, 6],
            ['Whitespace', ' ', 6, 7],
            ['Number', '1', 7, 8],
            ['Whitespace', ' ', 8, 9],
            ['Keyword', 'THEN', 9, 13],
            ['Whitespace', ' ', 13, 14],
            ['Number', '100', 14, 17],
            ['Whitespace', ' ', 17, 18],
            ['Keyword', 'ELSE', 18, 22],
            ['Whitespace', ' ', 22, 23],
            ['Number', '0', 23, 24]
        ]);
    });

    it('tokenizes keywords case-insensitively and keeps their raw text', () => {
        const tokens = tokenize('if a then b else c AnD Or nOt In');
        const keywords = tokens.filter((t) => t.kind === 'Keyword');

        expect(keywords.map((t) => [t.text, t.keyword])).toEqual([
            ['if', 'IF'],
            ['then', 'THEN'],
            ['else', 'ELSE'],
            ['AnD', 'AND'],
            ['Or', 'OR'],
            ['nOt', 'NOT'],
            ['In', 'IN']
        ]);
    });

    it('tokenizes Exit and EXIT as identifiers because Exit() is a function', () => {
        expect(tokenPairs('Exit()')).toEqual([
            ['Identifier', 'Exit'],
            ['LeftParen', '('],
            ['RightParen', ')']
        ]);
        expect(tokenPairs('EXIT()')[0]).toEqual(['Identifier', 'EXIT']);
        expect(tokenPairs('NoOutput()')[0]).toEqual(['Identifier', 'NoOutput']);
    });

    it('distinguishes single-quoted values from double-quoted strings', () => {
        const tokens = tokenize(`'_-30s' "Normal"`);

        expect(tokens.map((t) => [t.kind, t.text, t.closed])).toEqual([
            ['SingleQuoted', "'_-30s'", true],
            ['Whitespace', ' ', undefined],
            ['DoubleQuoted', '"Normal"', true],
            ['EndOfFile', '', undefined]
        ]);
    });

    it('tokenizes function calls with mixed PI AF quote semantics', () => {
        expect(significantPairs(`TimeEq('att1', '_-30s', '*', "Normal")`)).toEqual([
            ['Identifier', 'TimeEq'],
            ['LeftParen', '('],
            ['SingleQuoted', "'att1'"],
            ['Comma', ','],
            ['SingleQuoted', "'_-30s'"],
            ['Comma', ','],
            ['SingleQuoted', "'*'"],
            ['Comma', ','],
            ['DoubleQuoted', '"Normal"'],
            ['RightParen', ')']
        ]);
    });

    it('keeps attribute paths containing | inside a single token', () => {
        expect(tokenPairs(`'Burner2|CombAirFlowOut'`)).toEqual([['SingleQuoted', `'Burner2|CombAirFlowOut'`]]);
    });

    it('marks unclosed strings and stops them at the end of the line', () => {
        const single = tokenize(`'att1\nB`);

        expect(single[0]).toMatchObject({ kind: 'SingleQuoted', text: `'att1`, closed: false });
        expect(single[2]).toMatchObject({ kind: 'Identifier', text: 'B' });
        expect(tokenize('"Normal')[0]).toMatchObject({ kind: 'DoubleQuoted', closed: false });
    });

    it('tokenizes comparison operators', () => {
        expect(significantPairs('A <= 1 AND B >= 2 AND C <> 3 AND D != 4 AND E < 5 AND F > 6 AND G = 7').filter(([k]) => k !== 'Identifier' && k !== 'Number' && k !== 'Keyword')).toEqual([
            ['LessEqual', '<='],
            ['GreaterEqual', '>='],
            ['NotEquals', '<>'],
            ['BangEquals', '!='],
            ['Less', '<'],
            ['Greater', '>'],
            ['Equals', '=']
        ]);
    });

    it('tokenizes arithmetic operators', () => {
        expect(significantPairs('A + B - C * D / E ^ F').filter(([k]) => k !== 'Identifier')).toEqual([
            ['Plus', '+'],
            ['Minus', '-'],
            ['Star', '*'],
            ['Slash', '/'],
            ['Caret', '^']
        ]);
    });

    it('tokenizes integer, decimal, leading-dot and exponent numbers', () => {
        expect(significantPairs('1 12.34 .5 10 1.5E-3 2e10')).toEqual([
            ['Number', '1'],
            ['Number', '12.34'],
            ['Number', '.5'],
            ['Number', '10'],
            ['Number', '1.5E-3'],
            ['Number', '2e10']
        ]);
    });

    it('keeps minus as an operator before numbers', () => {
        expect(significantPairs('-10 - .5')).toEqual([
            ['Minus', '-'],
            ['Number', '10'],
            ['Minus', '-'],
            ['Number', '.5']
        ]);
    });

    it('tokenizes all three comment styles and marks unclosed block comments', () => {
        expect(tokenize('A // comment')[2]).toMatchObject({ kind: 'LineComment', text: '// comment', commentStyle: 'line' });
        expect(tokenize('A /_ comment _/ B')[2]).toMatchObject({ kind: 'BlockComment', text: '/_ comment _/', closed: true, commentStyle: 'underscoreBlock' });
        expect(tokenize('A /* comment */ B')[2]).toMatchObject({ kind: 'BlockComment', text: '/* comment */', closed: true, commentStyle: 'starBlock' });
        expect(tokenize('A /_ comment')[2]).toMatchObject({ kind: 'BlockComment', closed: false });
        expect(tokenize('A /* comment')[2]).toMatchObject({ kind: 'BlockComment', closed: false });
        expect(tokenize('/_ comment _/')[0]?.range).toEqual({ start: 0, end: 13 });
    });

    it('tokenizes punctuation and unknown characters', () => {
        expect(significantPairs('(A, B)')).toEqual([
            ['LeftParen', '('],
            ['Identifier', 'A'],
            ['Comma', ','],
            ['Identifier', 'B'],
            ['RightParen', ')']
        ]);
        expect(significantPairs('A ? B')[1]).toEqual(['Unknown', '?']);
        expect(significantPairs('A @ B')[1]).toEqual(['Unknown', '@']);
    });
});

describe('tokenizer: full document', () => {
    it('covers every character of the representative document exactly once', () => {
        const tokens = tokenize(REPRESENTATIVE);

        assertTokenRanges(REPRESENTATIVE, tokens);
        expect(tokens.map((t) => t.text).join('')).toBe(REPRESENTATIVE);
        expect(tokens[tokens.length - 1]?.kind).toBe('EndOfFile');
    });

    it('tokenizes := as a single assignment operator', () => {
        expect(significantPairs(`ST := '*-24h';`)).toEqual([
            ['Identifier', 'ST'],
            ['Assign', ':='],
            ['SingleQuoted', `'*-24h'`],
            ['Semicolon', ';']
        ]);
        expect(significantPairs('a:=1;').map(([k]) => k)).toEqual(['Identifier', 'Assign', 'Number', 'Semicolon']);
    });

    it('ends a statement at the semicolon and preserves an adjacent line comment exactly', () => {
        const line = `TimeMeltingSeg := 86400;//TimeEq('System|CurrentFurnacePhase',ST,END,"Melting")`;
        const pairs = tokenPairs(line);

        expect(pairs.slice(-2)).toEqual([
            ['Semicolon', ';'],
            ['LineComment', `//TimeEq('System|CurrentFurnacePhase',ST,END,"Melting")`]
        ]);
        expect(pairs.filter(([k]) => k === 'SingleQuoted' || k === 'DoubleQuoted')).toEqual([]);
    });

    it('recognises <br> markers as layout tokens outside quotes and comments only', () => {
        expect(tokenPairs('<br><br>\nA := 1;\n<BR/>')).toEqual([
            ['HtmlBreak', '<br>'],
            ['HtmlBreak', '<br>'],
            ['Newline', '\n'],
            ['Identifier', 'A'],
            ['Whitespace', ' '],
            ['Assign', ':='],
            ['Whitespace', ' '],
            ['Number', '1'],
            ['Semicolon', ';'],
            ['Newline', '\n'],
            ['HtmlBreak', '<BR/>']
        ]);
        expect(tokenPairs(`A := '<br>' + "<br>"; // <br>`).filter(([k]) => k === 'HtmlBreak')).toEqual([]);
    });

    it('tokenizes IN ranges without merging dots into numbers', () => {
        expect(significantPairs('2 In (1...10)')).toEqual([
            ['Number', '2'],
            ['Keyword', 'In'],
            ['LeftParen', '('],
            ['Number', '1'],
            ['Range', '...'],
            ['Number', '10'],
            ['RightParen', ')']
        ]);
        expect(significantPairs('2 In (1.5..10)').slice(3, 6)).toEqual([
            ['Number', '1.5'],
            ['Range', '..'],
            ['Number', '10']
        ]);
    });

    it('tokenizes operators from other languages as invalid operators', () => {
        expect(significantPairs('a == b && c || d ! e === f !== g => h =< i & j | k').filter(([k]) => k === 'InvalidOperator').map(([, t]) => t)).toEqual([
            '==',
            '&&',
            '||',
            '!',
            '===',
            '!==',
            '=>',
            '=<',
            '&',
            '|'
        ]);
    });

    it('handles CRLF and mixed line endings', () => {
        const text = 'A := 1;\r\nB := 2;\nC := 3;\r';
        const tokens = tokenize(text);

        assertTokenRanges(text, tokens);
        expect(tokens.filter((t) => t.kind === 'Newline').map((t) => t.text)).toEqual(['\r\n', '\n', '\r']);
    });

    it('tokenizes $val placeholders as identifiers', () => {
        expect(significantPairs('FilterData(a1, $val > 5)')[4]).toEqual(['Identifier', '$val']);
    });
});

describe('tokenizer: header metadata', () => {
    it('splits metadata header lines into key, colon and raw value tokens', () => {
        const pairs = tokenPairs('// TimeRuleConfigString: Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat\n');

        expect(pairs).toEqual([
            ['MetadataPrefix', '//'],
            ['Whitespace', ' '],
            ['MetadataKey', 'TimeRuleConfigString'],
            ['MetadataColon', ':'],
            ['Whitespace', ' '],
            ['MetadataValue', 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat'],
            ['Newline', '\n']
        ]);
    });

    it('accepts an empty AnalysisOutputTime value', () => {
        expect(significantPairs('// AnalysisOutputTime:\n')).toEqual([
            ['MetadataPrefix', '//'],
            ['MetadataKey', 'AnalysisOutputTime'],
            ['MetadataColon', ':']
        ]);
    });

    it('treats || inside the mapping section as a separator, never as OR', () => {
        const pairs = significantPairs('// AnalysisRuleVariableMapping:\n// out1||CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting;\n');

        expect(pairs.slice(3)).toEqual([
            ['MetadataPrefix', '//'],
            ['MappingVariable', 'out1'],
            ['MappingSeparator', '||'],
            ['MappingOutputPath', 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting'],
            ['MappingTerminator', ';']
        ]);
    });

    it('does not recognise metadata after the first statement', () => {
        const pairs = significantPairs('A := 1;\n// TimeRule: Periodic\n// x||y;');

        expect(pairs.slice(-2)).toEqual([
            ['LineComment', '// TimeRule: Periodic'],
            ['LineComment', '// x||y;']
        ]);
    });

    it('keeps ordinary header comments as comments', () => {
        expect(significantPairs('// just a note\nA := 1;')[0]).toEqual(['LineComment', '// just a note']);
    });
});
