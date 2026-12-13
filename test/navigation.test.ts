import { describe, expect, it } from 'vitest';
import { definitionsAt, referencesAt, targetAt } from '../src/services/navigation';
import { contextFromRelativePath } from '../src/workspace/context';
import { WorkspaceIndex } from '../src/workspace/workspaceIndex';
import { REPRESENTATIVE, analyze } from './helpers';

const DAILY = 'file:///ws/Plant/Burner/Daily.piafexp';
const WEEKLY = 'file:///ws/Plant/Burner/Weekly.piafexp';
const WEEKLY_TEXT = "// AnalysisRuleVariableMapping:\n// w||Dash|Weekly;\nw := TagAvg('CombustionDashboard|Daily|TimeMelting', '*-7d', '*') + 'Burner1|GasFlowError';";

function setup(): { index: WorkspaceIndex; daily: ReturnType<typeof analyze>; weekly: ReturnType<typeof analyze> } {
    const index = new WorkspaceIndex();
    const daily = analyze(REPRESENTATIVE, DAILY);
    const weekly = analyze(WEEKLY_TEXT, WEEKLY);

    index.update(daily, contextFromRelativePath('Plant/Burner/Daily.piafexp'));
    index.update(weekly, contextFromRelativePath('Plant/Burner/Weekly.piafexp'));

    return { index, daily, weekly };
}

describe('navigation', () => {
    const { index, daily, weekly } = setup();
    const offsetOf = (text: string, needle: string, from = 0, delta = 1): number => text.indexOf(needle, from) + delta;

    it('goes from a variable reference to its assignment', () => {
        const use = offsetOf(REPRESENTATIVE, '/TimeMeltingSeg*100', 0, 2);
        const [definition] = definitionsAt(daily, use, index);
        const assignmentStart = REPRESENTATIVE.indexOf('TimeMeltingSeg := ');

        expect(definition).toEqual({ uri: DAILY, range: { start: assignmentStart, end: assignmentStart + 'TimeMeltingSeg'.length } });
    });

    it('goes from a mapping variable to the mapped assignment', () => {
        const [definition] = definitionsAt(daily, offsetOf(REPRESENTATIVE, '// out4||', 0, 4), index);

        expect(REPRESENTATIVE.slice(definition!.range.start, definition!.range.start + 8)).toBe('out4 := ');
    });

    it('goes from an attribute read to the mapped output that writes it', () => {
        const [definition] = definitionsAt(weekly, offsetOf(WEEKLY_TEXT, "'CombustionDashboard|Daily|TimeMelting'"), index);

        expect(definition?.uri).toBe(DAILY);
        expect(REPRESENTATIVE.slice(definition!.range.start, definition!.range.end)).toBe('CombustionDashboard|Daily|TimeMelting');
    });

    it('finds variable references including declarations and mappings', () => {
        const refs = referencesAt(daily, offsetOf(REPRESENTATIVE, 'ST := '), true, index);

        expect(refs.map((ref) => REPRESENTATIVE.slice(ref.range.start, ref.range.end))).toEqual(Array(refs.length).fill('ST'));
        expect(refs).toHaveLength(1 + 6);
    });

    it('finds attribute references across the workspace', () => {
        const refs = referencesAt(weekly, offsetOf(WEEKLY_TEXT, "'Burner1|GasFlowError'"), false, index);

        expect(refs.map((ref) => ref.uri)).toEqual([DAILY, DAILY, WEEKLY]);
    });

    it('includes mapped writers when asked for declarations of an output attribute', () => {
        const refs = referencesAt(daily, offsetOf(REPRESENTATIVE, 'CombustionDashboard|Daily|TimeMelting;', 0, 3), true, index);

        expect(refs.map((ref) => ref.uri).sort()).toEqual([DAILY, WEEKLY]);
    });

    it('ignores text in comments', () => {
        expect(targetAt(daily, offsetOf(REPRESENTATIVE, "//TimeEq('System", 0, 10))).toBeUndefined();
    });
});
