import { describe, expect, it } from 'vitest';
import { attributeUseIdentities, describeAttributeUse, findAttributeUses } from '../src/af/analysisLookup';
import type { AttributeUseQuery } from '../src/af/analysisLookup';
import { contextFromRelativePath } from '../src/workspace/context';
import { WorkspaceIndex } from '../src/workspace/workspaceIndex';
import { REPRESENTATIVE, analyze } from './helpers';

const uriOf = (relativePath: string): string => `file:///ws/${relativePath}`;

const DAILY = 'Plant/FurnaceTemplate/DailyKPIs.piafexp';
const DOWNSTREAM = 'Plant/FurnaceTemplate/Downstream.piafexp';
/** Extraction writes `Furnace:Main` as the folder `Furnace_Main`. */
const SANITIZED = 'Plant/Furnace_Main/Shift.piafexp';
const OTHER_DATABASE = 'Archive/FurnaceTemplate/Old.piafexp';

const DOCUMENTS: Record<string, string> = {
    [DAILY]: REPRESENTATIVE,
    [DOWNSTREAM]: [
        '// AnalysisRuleVariableMapping:',
        '// share||CombustionDashboard|Daily|Share;',
        "share := 'CombustionDashboard|Daily|TimeMelting' / 864 + '\\\\AFSERVER\\Plant\\Site\\Furnace1|Burner1|GasFlowError';",
        "// 'Burner1|GasFlowError' in a comment is not a reference",
        ''
    ].join('\n'),
    [SANITIZED]: ['// AnalysisRuleVariableMapping:', '// x||CombustionDashboard|Daily|TimeMelting;', "x := TagAvg('Burner1|GasFlowError', '*-8h', '*');", ''].join('\n'),
    [OTHER_DATABASE]: ['// AnalysisRuleVariableMapping:', '// y||CombustionDashboard|Daily|TimeMelting;', 'y := 1;', ''].join('\n')
};

function buildIndex(): WorkspaceIndex {
    const index = new WorkspaceIndex();

    for (const [relativePath, text] of Object.entries(DOCUMENTS)) {
        index.update(analyze(text, uriOf(relativePath)), contextFromRelativePath(relativePath));
    }

    return index;
}

const query = (attributePath: string, extra: Partial<AttributeUseQuery> = {}): AttributeUseQuery => ({
    database: 'Plant',
    elementTemplates: ['FurnaceTemplate'],
    attributePath,
    ...extra
});

/** `[file, role, variables, count, text at the target range]`. */
function summary(index: WorkspaceIndex, search: AttributeUseQuery): [string, string, string[], number, string][] {
    return findAttributeUses(index, search).map((use) => {
        const relativePath = use.uri.slice(uriOf('').length);
        const text = DOCUMENTS[relativePath] ?? '';

        return [relativePath, use.role, [...use.variables], use.count, text.slice(use.range.start, use.range.end)];
    });
}

describe('Go to Analysis: analyses that use an attribute', () => {
    it('opens the assignment that writes a mapped output, before the analyses that read it', () => {
        const uses = summary(buildIndex(), query('CombustionDashboard|Daily|TimeMelting'));

        expect(uses).toEqual([['Plant/FurnaceTemplate/DailyKPIs.piafexp', 'output', ['TimeMeltingSeg'], 1, 'TimeMeltingSeg'], ['Plant/FurnaceTemplate/Downstream.piafexp', 'input', [], 1, "'CombustionDashboard|Daily|TimeMelting'"]]);
    });

    it('counts every real reference of a reader and opens the first one, ignoring comments', () => {
        const [daily, ...rest] = findAttributeUses(buildIndex(), query('Burner1|GasFlowError'));

        expect(rest).toEqual([]);
        expect(daily).toMatchObject({ uri: uriOf(DAILY), role: 'input', count: 2 });
        expect(REPRESENTATIVE.slice(daily?.range.start, daily?.range.end)).toBe("'Burner1|GasFlowError'");
        expect(daily?.range.start).toBe(REPRESENTATIVE.indexOf("'Burner1|GasFlowError'", REPRESENTATIVE.indexOf('out1 :=')));
    });

    it('matches attribute names without case, as AF does', () => {
        expect(summary(buildIndex(), query('combustiondashboard|DAILY|timemelting')).map(([file, role]) => [file, role])).toEqual([
            [DAILY, 'output'],
            [DOWNSTREAM, 'input']
        ]);
    });

    it('finds absolute references to the attribute of the selected element', () => {
        const search = query('Burner1|GasFlowError', { absolute: { system: 'AFSERVER', elementPath: 'Site\\Furnace1' } });

        expect(summary(buildIndex(), search).map(([file, role, , count]) => [file, role, count])).toEqual([
            [DAILY, 'input', 2],
            [DOWNSTREAM, 'input', 1]
        ]);
        // Another element of the same template is a different attribute.
        expect(summary(buildIndex(), query('Burner1|GasFlowError', { absolute: { system: 'AFSERVER', elementPath: 'Site\\Furnace2' } })).map(([file]) => file)).toEqual([DAILY]);
    });

    it('looks in the folder extraction made for a template whose name is not a valid file name', () => {
        expect(summary(buildIndex(), query('CombustionDashboard|Daily|TimeMelting', { elementTemplates: ['Furnace:Main'] }))).toEqual([
            [SANITIZED, 'output', ['x'], 1, 'x']
        ]);
    });

    it('includes the analyses of the template that defines the attribute, and never another database', () => {
        const uses = summary(buildIndex(), query('CombustionDashboard|Daily|TimeMelting', { elementTemplates: ['', 'Furnace:Main', '  ', 'FurnaceTemplate'] }));

        expect(uses.map(([file, role]) => [file, role])).toEqual([
            [DAILY, 'output'],
            [SANITIZED, 'output'],
            [DOWNSTREAM, 'input']
        ]);
        expect(uses.some(([file]) => file === OTHER_DATABASE)).toBe(false);
        expect(summary(buildIndex(), query('CombustionDashboard|Daily|TimeMelting', { database: 'Archive' })).map(([file]) => file)).toEqual([OTHER_DATABASE]);
    });

    it('finds nothing for an attribute no extracted analysis uses, or without templates to look in', () => {
        expect(findAttributeUses(buildIndex(), query('Burner1|Nowhere'))).toEqual([]);
        expect(findAttributeUses(buildIndex(), query('CombustionDashboard|Daily|TimeMelting', { elementTemplates: [] }))).toEqual([]);
        expect(attributeUseIdentities(query('A', { elementTemplates: ['T', 't', 'T'] }))).toHaveLength(1);
    });

    it('lists every variable a document maps to the attribute', () => {
        const index = new WorkspaceIndex();
        const text = ['// AnalysisRuleVariableMapping:', '// b||Out;', '// a||Out;', '// missing||Out;', 'a := 1;', 'b := 2;', ''].join('\n');

        index.update(analyze(text, uriOf('Plant/FurnaceTemplate/Twice.piafexp')), contextFromRelativePath('Plant/FurnaceTemplate/Twice.piafexp'));

        const [use] = findAttributeUses(index, query('Out'));

        // A mapping without an assignment writes nothing, so it does not count.
        expect(use).toMatchObject({ role: 'output', variables: ['b', 'a'], count: 2 });
        // The first assignment in the document opens, not the first mapping.
        expect(text.slice(use?.range.start, use?.range.end)).toBe('a');
        expect(use && describeAttributeUse(use)).toBe('writes b, a');
        expect(describeAttributeUse({ uri: '', role: 'input', range: { start: 0, end: 0 }, variables: [], count: 1 })).toBe('reads it');
        expect(describeAttributeUse({ uri: '', role: 'input', range: { start: 0, end: 0 }, variables: [], count: 4 })).toBe('reads it 4 times');
    });
});
