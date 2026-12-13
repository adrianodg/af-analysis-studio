import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contextFromRelativePath } from '../src/workspace/context';
import { WorkspaceIndex, variableNodeId } from '../src/workspace/workspaceIndex';
import type { GraphNode } from '../src/workspace/workspaceIndex';
import { FIXTURE_DIR, analyze } from './helpers';

const WORKSPACE = join(FIXTURE_DIR, 'workspace');

function files(directory: string): string[] {
    return readdirSync(directory).flatMap((entry) => {
        const full = join(directory, entry);

        return statSync(full).isDirectory() ? files(full) : [full];
    });
}

function uriOf(relativePath: string): string {
    return `file:///ws/${relativePath}`;
}

function buildIndex(): WorkspaceIndex {
    const index = new WorkspaceIndex();

    for (const file of files(WORKSPACE)) {
        const relativePath = relative(WORKSPACE, file).replace(/\\/g, '/');

        index.update(analyze(readFileSync(file, 'utf8'), uriOf(relativePath)), contextFromRelativePath(relativePath));
    }

    return index;
}

function label(node: GraphNode): string {
    switch (node.kind) {
        case 'variable':
            return `${node.uri.split('/').pop() ?? ''}:${node.name}`;
        case 'attribute':
            return `attr:${node.identity.path}`;
        case 'expression':
            return `expr:${node.index}`;
    }
}

const DAILY = uriOf('Combustion/BurnerTemplate/DailyKPIs.piafexp');
const WEEKLY = uriOf('Combustion/BurnerTemplate/WeeklySummary.piafexp');
const ALARM = uriOf('Combustion/BurnerTemplate/Alarm.piafexp');

describe('analysis context', () => {
    it('infers database, element template and analysis template from the path', () => {
        expect(contextFromRelativePath('Combustion/BurnerTemplate/DailyKPIs.piafexp')).toEqual({
            database: 'Combustion',
            elementTemplate: 'BurnerTemplate',
            analysisTemplate: 'DailyKPIs',
            certainty: 'pathInferred',
            scope: 'combustion/burnertemplate'
        });
        expect(contextFromRelativePath('Loose.piafexp').certainty).toBe('unknown');
    });
});

describe('workspace dependency index', () => {
    const index = buildIndex();
    const out1 = index.variableNodes(DAILY, 'out1')[0];
    const overshoot = index.variableNodes(WEEKLY, 'Overshoot')[0];
    const alarm = index.variableNodes(ALARM, 'Alarm')[0];

    it('indexes every document', () => {
        expect(index.documents()).toHaveLength(5);
        expect(out1 && overshoot && alarm).toBeTruthy();
    });

    it('finds every real reference to an attribute and the analyses that read it', () => {
        const identity = index.identityFor(DAILY, 'Burner1|GasFlowError');

        expect(identity).toBeDefined();
        expect(index.findAttributeReferences(identity!).map((ref) => [ref.uri, ref.raw, ref.access])).toEqual([
            [DAILY, "'Burner1|GasFlowError'", 'timeRange'],
            [DAILY, "'Burner1|GasFlowError'", 'timeRange']
        ]);
        expect(index.analysesReading(identity!)).toEqual([DAILY]);
    });

    it('identifies assignments mapped to an output attribute', () => {
        const identity = index.identityFor(WEEKLY, 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting');
        const writers = index.writersOf(identity!);

        expect(writers.map((w) => [w.uri, w.variable])).toEqual([[DAILY, 'out1']]);
    });

    it('links mapped outputs to downstream analyses that read them', () => {
        expect(index.readersOfOutput(DAILY, 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting')).toEqual([WEEKLY]);
        expect(index.readersOfOutput(WEEKLY, 'CombustionDashboard|Weekly|Burner1Overshooting')).toEqual([ALARM]);
    });

    it('traces direct and transitive downstream dependencies across documents', () => {
        const direct = index.downstream(out1!.id, { transitive: false }).map((step) => label(step.node));
        const transitive = index.downstream(out1!.id).map((step) => `${step.depth}:${label(step.node)}:${step.via.kind}`);

        expect(direct).toEqual(['attr:CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting']);
        expect(transitive).toEqual([
            '1:attr:CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting:output',
            '2:WeeklySummary.piafexp:Overshoot:temporal',
            '3:attr:CombustionDashboard|Weekly|Burner1Overshooting:output',
            '4:Alarm.piafexp:Alarm:control',
            '5:attr:CombustionDashboard|Alarms|WeeklyOvershootAlarm:output'
        ]);
    });

    it('traces direct and transitive upstream dependencies across documents', () => {
        const upstream = index.upstream(alarm!.id).map((step) => label(step.node));

        expect(upstream.slice(0, 4)).toEqual([
            'attr:CombustionDashboard|Weekly|Burner1Overshooting',
            'WeeklySummary.piafexp:Overshoot',
            'attr:CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting',
            'DailyKPIs.piafexp:out1'
        ]);
        expect(upstream).toEqual(expect.arrayContaining(['DailyKPIs.piafexp:ST', 'DailyKPIs.piafexp:TimeMeltingSeg', 'attr:Burner1|GasFlowError']));
    });

    it('keeps navigation ranges for every edge', () => {
        for (const step of index.upstream(alarm!.id)) {
            expect(step.via.range.end).toBeGreaterThanOrEqual(step.via.range.start);
            expect(index.documents()).toContain(step.via.uri);
        }
    });

    it('filters traversal by dependency kind', () => {
        const temporalOnly = index.upstream(out1!.id, { transitive: false, kinds: ['temporal'] }).map((step) => label(step.node));

        expect(temporalOnly).toEqual(expect.arrayContaining(['DailyKPIs.piafexp:ST', 'DailyKPIs.piafexp:END', 'attr:Burner1|GasFlowError']));
        expect(temporalOnly).not.toContain('DailyKPIs.piafexp:TimeMeltingSeg');
    });

    it('detects circular dependencies between analyses', () => {
        const cycles = index.findCycles();

        expect(cycles).toHaveLength(1);
        expect(cycles[0]?.map((id) => label(index.getNode(id)!)).sort()).toEqual(['A.piafexp:a', 'B.piafexp:b', 'attr:Loop|A', 'attr:Loop|B']);
    });

    it('does not merge relative attributes from different element templates', () => {
        const burner = index.identityFor(DAILY, 'Loop|A');
        const loop = index.identityFor(uriOf('Combustion/LoopTemplate/A.piafexp'), 'Loop|A');

        expect(burner?.key).not.toBe(loop?.key);
        expect(index.analysesReading(burner!)).toEqual([]);
    });
});

describe('workspace index updates', () => {
    it('updates incrementally after an edit', () => {
        const index = buildIndex();

        index.update(analyze("Overshoot := TagAvg('Some|Other', '*-7d', '*');", WEEKLY, 2), contextFromRelativePath('Combustion/BurnerTemplate/WeeklySummary.piafexp'));

        expect(index.readersOfOutput(DAILY, 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting')).toEqual([]);
        expect(index.analysesReading(index.identityFor(WEEKLY, 'Some|Other')!)).toEqual([WEEKLY]);
    });

    it('removes stale references after deletion', () => {
        const index = buildIndex();
        const before = index.allNodes().length;

        expect(index.remove(WEEKLY)).toBe(true);
        expect(index.documents()).not.toContain(WEEKLY);
        expect(index.readersOfOutput(DAILY, 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting')).toEqual([]);
        expect(index.allEdges().some((edge) => edge.uri === WEEKLY)).toBe(false);
        expect(index.allNodes().some((node) => node.kind !== 'attribute' && node.uri === WEEKLY)).toBe(false);
        // The weekly output attribute is still read by Alarm; the daily output is still written by DailyKPIs.
        expect(index.allNodes().length).toBeLessThan(before);
        expect(index.downstream(index.variableNodes(DAILY, 'out1')[0]!.id).map((s) => label(s.node))).toEqual([
            'attr:CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting'
        ]);
    });

    it('removes stale references after a rename', () => {
        const index = buildIndex();
        const renamed = uriOf('Combustion/BurnerTemplate/WeeklySummaryV2.piafexp');
        const text = readFileSync(join(WORKSPACE, 'Combustion/BurnerTemplate/WeeklySummary.piafexp'), 'utf8');

        index.rename(WEEKLY, analyze(text, renamed), contextFromRelativePath('Combustion/BurnerTemplate/WeeklySummaryV2.piafexp'));

        expect(index.documents()).toContain(renamed);
        expect(index.documents()).not.toContain(WEEKLY);
        expect(index.readersOfOutput(DAILY, 'CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting')).toEqual([renamed]);
        expect(index.allEdges().some((edge) => edge.uri === WEEKLY)).toBe(false);
    });

    it('drops attribute nodes no document refers to anymore', () => {
        const index = new WorkspaceIndex();
        const uri = uriOf('Db/T/X.piafexp');

        index.update(analyze("x := 'Plant|Temp';", uri), contextFromRelativePath('Db/T/X.piafexp'));
        expect(index.allNodes().filter((n) => n.kind === 'attribute')).toHaveLength(1);
        index.update(analyze('x := 1;', uri, 2), contextFromRelativePath('Db/T/X.piafexp'));
        expect(index.allNodes().filter((n) => n.kind === 'attribute')).toHaveLength(0);
    });

    it('detects self-references and later-defined cycles inside one analysis', () => {
        const index = new WorkspaceIndex();
        const uri = uriOf('Db/T/Y.piafexp');
        const analysis = analyze('a := b + 1;\nb := a * 2;\nc := 1;\nc := c + 1;', uri);

        index.update(analysis, contextFromRelativePath('Db/T/Y.piafexp'));

        const cycles = index.findCycles().map((cycle) => cycle.map((id) => label(index.getNode(id)!)));

        expect(cycles).toEqual([['Y.piafexp:a', 'Y.piafexp:b']]);
        expect(variableNodeId(uri, 'C', 0)).toBe(`var:${uri}#c@0`);
    });

    it('keeps ambiguous single-quoted values out of the graph', () => {
        const index = new WorkspaceIndex();
        const uri = uriOf('Db/T/Z.piafexp');

        index.update(analyze("x := TagAvg('a', 'StartAttr', '*');", uri), contextFromRelativePath('Db/T/Z.piafexp'));

        expect(index.uncertainReferences(uri).map((ref) => ref.raw)).toEqual(["'StartAttr'"]);
        expect(index.allNodes().filter((n) => n.kind === 'attribute').map((n) => label(n))).toEqual(['attr:a']);
    });
});
