import { afterEach, describe, expect, it } from 'vitest';
import type { AfConnection } from '../src/af/afConnection';
import { AttributeSnapshot, AttributeSnapshotCache, SnapshotFormatError, relativeAttributePath, snapshotTargetFor } from '../src/af/attributeSnapshot';
import type { SnapshotKey } from '../src/af/attributeSnapshot';
import { BridgeError } from '../src/af/bridgeClient';
import {
    ATTRIBUTE_NOT_FOUND,
    OUTPUT_ATTRIBUTE_NOT_FOUND,
    attributeCompletionsAt,
    attributeHoverAt,
    enclosingCallSlot,
    missingAttributeDiagnostics
} from '../src/af/editorSupport';
import { syncDown } from '../src/af/extraction';
import type { FileStore } from '../src/af/extraction';
import { readResult } from '../src/af/protocol';
import type { AfAttributeInfo, ListAttributesParams } from '../src/af/protocol';
import { emptyManifest, parseManifest, MANIFEST_PATH } from '../src/af/syncState';
import { tokenize } from '../src/language/tokenizer';
import { createModel, fakeBridge } from './afHelpers';
import type { FakeBridge, FakeModel } from './afHelpers';
import { REPRESENTATIVE, analyze, registry } from './helpers';

const KEY: SnapshotKey = { system: 'AFSERVER', database: 'Plant', elementTemplate: 'FurnaceTemplate' };
const bridges: FakeBridge[] = [];

/** The example model, with a nested attribute on the base template so that child attributes are inherited too. */
function model(change: (model: FakeModel) => void = () => undefined): FakeModel {
    const created = createModel();

    created.databases['Plant']!.elementTemplates![0]!.attributes!.push({
        name: 'Maintenance',
        type: 'String',
        attributes: [{ name: 'LastInspection', type: 'DateTime', description: 'Date of the last inspection' }]
    });
    change(created);

    return created;
}

function start(fake: FakeModel = model()): FakeBridge {
    const bridge = fakeBridge(fake);

    bridges.push(bridge);

    return bridge;
}

async function connect(fake?: FakeModel): Promise<AfConnection> {
    const connection = start(fake).connection();

    await connection.connect();

    return connection;
}

async function furnaceSnapshot(fake?: FakeModel): Promise<AttributeSnapshot> {
    return new AttributeSnapshotCache(() => new Date('2026-11-13T10:42:07.000Z')).load(await connect(fake), KEY);
}

/** A connection that only lists attributes, to count requests and to fail on demand. */
function stubConnection(list: (params: ListAttributesParams) => Promise<AfAttributeInfo[]>): AfConnection {
    const unused = (): never => {
        throw new Error('not used');
    };

    return {
        hello: unused,
        listSystems: unused,
        connect: unused,
        listDatabases: unused,
        listElements: unused,
        listAttributes: list,
        listElementTemplates: unused,
        getAnalysisTemplates: unused,
        publishAnalysisTemplates: unused,
        dispose: () => undefined
    };
}

const info = (path: string, extra: Partial<AfAttributeInfo> = {}): AfAttributeInfo => ({
    name: path.slice(path.lastIndexOf('|') + 1),
    path,
    description: '',
    type: 'Double',
    uom: '',
    dataReference: '',
    configString: '',
    hasChildren: false,
    template: '',
    categories: [],
    ...extra
});

class MemoryStore implements FileStore {
    public readonly files = new Map<string, string>();

    public read(path: string): Promise<string | undefined> {
        return Promise.resolve(this.files.get(path));
    }

    public write(path: string, text: string): Promise<void> {
        this.files.set(path, text);

        return Promise.resolve();
    }
}

/** Text with `¦` marking the cursor; returns the text without the marker and the cursor offset. */
function cursor(marked: string): { text: string; offset: number } {
    const offset = marked.indexOf('¦');

    return { text: marked.replace('¦', ''), offset };
}

function complete(marked: string, snapshot: AttributeSnapshot): ReturnType<typeof attributeCompletionsAt> {
    const { text, offset } = cursor(marked);

    return attributeCompletionsAt(analyze(text), offset, snapshot, registry);
}

function hover(marked: string, snapshot: AttributeSnapshot): ReturnType<typeof attributeHoverAt> {
    const { text, offset } = cursor(marked);

    return attributeHoverAt(analyze(text), offset, snapshot);
}

function missing(text: string, snapshot: AttributeSnapshot): string[] {
    const analysis = analyze(text);

    return missingAttributeDiagnostics(analysis, snapshot).map((diagnostic) => `${diagnostic.code} ${text.slice(diagnostic.range.start, diagnostic.range.end)}`);
}

afterEach(() => {
    bridges.splice(0).forEach((bridge) => {
        bridge.dispose();
    });
});

describe('attribute snapshot', () => {
    it('reads the attributes of an element template with child and inherited ones', async () => {
        const snapshot = await furnaceSnapshot();

        expect(snapshot.key).toEqual(KEY);
        expect(snapshot.loadedAt).toBe('2026-11-13T10:42:07.000Z');
        expect(snapshot.attributes.map((attribute) => attribute.path)).toEqual(
            expect.arrayContaining(['Status', 'Maintenance', 'Maintenance|LastInspection', 'Burner1', 'Burner1|GasFlowError', 'CombustionDashboard|Daily|TimeMelting'])
        );
        expect(snapshot.attributes).toHaveLength(22);

        // A child attribute, with what the server knows about it.
        expect(snapshot.find('Burner1|GasFlowError')).toEqual({
            name: 'GasFlowError',
            path: 'Burner1|GasFlowError',
            description: '',
            type: 'Double',
            uom: 'm3/h',
            dataReference: 'PI Point',
            configString: '',
            hasChildren: false,
            definedBy: 'FurnaceTemplate'
        });

        // Inherited from the base template, at the top level and below it.
        const status = snapshot.find('Status')!;
        const inspection = snapshot.find('Maintenance|LastInspection')!;

        expect([status.definedBy, snapshot.isInherited(status)]).toEqual(['BaseEquipment', true]);
        expect([inspection.definedBy, snapshot.isInherited(inspection)]).toEqual(['BaseEquipment', true]);
        expect(snapshot.isInherited(snapshot.find('Burner1')!)).toBe(false);
    });

    it('finds attributes without regard to case or padding, as AF does', async () => {
        const snapshot = await furnaceSnapshot();

        expect(snapshot.find('burner1|GASFLOWERROR')?.path).toBe('Burner1|GasFlowError');
        expect(snapshot.find(' Burner1 | GasFlowError ')?.path).toBe('Burner1|GasFlowError');
        expect(snapshot.find('Burner1|GasFlow')).toBeUndefined();
        expect(snapshot.find('GasFlowError')).toBeUndefined();
    });

    it('leaves the origin empty when the helper does not report it', () => {
        const [attribute] = readResult('listAttributes', [{ name: 'Status', path: 'Status' }]);
        const snapshot = new AttributeSnapshot(KEY, '', [{ ...attribute!, definedBy: attribute!.template }]);

        expect(attribute!.template).toBe('');
        expect(snapshot.isInherited(snapshot.find('Status')!)).toBe(false);
        expect(() => readResult('listAttributes', [{ name: 'Status', path: 'Status', template: 5 }])).toThrow('listAttributes[0].template must be a string.');
    });

    it('is keyed by PI System, database and element template', async () => {
        const cache = new AttributeSnapshotCache();
        const connection = await connect();

        await cache.load(connection, KEY);
        await cache.load(connection, { ...KEY, elementTemplate: 'BaseEquipment' });

        expect(cache.size).toBe(2);
        expect(cache.get({ system: 'afserver', database: 'PLANT', elementTemplate: 'furnacetemplate' })?.attributes).toHaveLength(22);
        expect(cache.get({ ...KEY, elementTemplate: 'BaseEquipment' })?.attributes.map((attribute) => attribute.path)).toEqual(['Status', 'Maintenance', 'Maintenance|LastInspection']);
        expect(cache.get({ ...KEY, system: 'AFTEST' })).toBeUndefined();
        expect(cache.get({ ...KEY, database: 'Other' })).toBeUndefined();
    });

    it('asks the server once for concurrent requests of the same template', async () => {
        let calls = 0;
        const connection = stubConnection((params) => {
            calls += 1;
            expect(params).toEqual({ database: 'Plant', elementTemplate: 'FurnaceTemplate', recursive: true });

            return Promise.resolve([info('Status')]);
        });
        const cache = new AttributeSnapshotCache();
        const [first, second] = await Promise.all([cache.load(connection, KEY), cache.load(connection, { ...KEY, system: 'afserver' })]);

        expect(second).toBe(first);
        expect(calls).toBe(1);

        await cache.load(connection, KEY);
        expect(calls).toBe(2);
    });

    it('stays usable after the connection is gone', async () => {
        const cache = new AttributeSnapshotCache();
        const bridge = start();
        const connection = bridge.connection();

        await connection.connect();
        await cache.load(connection, KEY);
        connection.dispose();

        expect(cache.get(KEY)?.find('Burner2|GasFlowSP')?.uom).toBe('m3/h');
        await expect(cache.load(connection, KEY)).rejects.toThrow();
        expect(cache.get(KEY)?.attributes).toHaveLength(22);
    });

    it('replaces a snapshot with what the server has on a refresh', async () => {
        const cache = new AttributeSnapshotCache();

        await cache.load(await connect(), KEY);
        expect(cache.get(KEY)?.find('Burner1|GasPressure')).toBeUndefined();

        // The same server later: one attribute added, one removed.
        const later = await connect(
            model((changed) => {
                const burner = changed.databases['Plant']!.elementTemplates![1]!.attributes![0]!;

                burner.attributes = [...burner.attributes!.filter((attribute) => attribute.name !== 'GasFlowSP'), { name: 'GasPressure', uom: 'mbar' }];
            })
        );
        const report = await cache.refresh(later, 'afserver');

        expect(report).toEqual({ refreshed: [KEY], removed: [], failed: [] });
        expect(cache.get(KEY)?.find('Burner1|GasPressure')?.uom).toBe('mbar');
        expect(cache.get(KEY)?.find('Burner1|GasFlowSP')).toBeUndefined();
    });

    it('refreshes only the snapshots of the connected PI System and reads requested new ones', async () => {
        const cache = new AttributeSnapshotCache();
        const requested: string[] = [];
        const connection = stubConnection((params) => {
            requested.push(params.elementTemplate ?? '');

            return Promise.resolve([info('Status')]);
        });
        const other = { system: 'AFTEST', database: 'Plant', elementTemplate: 'FurnaceTemplate' };
        const fresh = { ...KEY, elementTemplate: 'BaseEquipment' };

        await cache.load(connection, KEY);
        await cache.load(connection, other);
        requested.length = 0;

        const report = await cache.refresh(connection, 'AFSERVER', [fresh, { ...other, elementTemplate: 'Elsewhere' }]);

        expect(requested).toEqual(['FurnaceTemplate', 'BaseEquipment']);
        expect(report.refreshed).toEqual([KEY, fresh]);
    });

    it('keeps a snapshot that cannot be read again, and drops one whose template is gone', async () => {
        const cache = new AttributeSnapshotCache();
        const gone = { ...KEY, elementTemplate: 'BaseEquipment' };

        await cache.load(await connect(), KEY);
        await cache.load(await connect(), gone);

        const report = await cache.refresh(
            stubConnection((params) =>
                Promise.reject(params.elementTemplate === 'BaseEquipment' ? new BridgeError('notFound', "Element template 'BaseEquipment' was not found.") : new BridgeError('timeout', 'The AF helper did not answer.'))
            ),
            'AFSERVER',
            [{ ...KEY, elementTemplate: 'NeverRead' }]
        );

        expect(report.refreshed).toEqual([]);
        expect(report.removed).toEqual([gone]);
        expect(report.failed.map((failure) => [failure.key.elementTemplate, failure.message])).toEqual([
            ['FurnaceTemplate', 'The AF helper did not answer.'],
            ['NeverRead', 'The AF helper did not answer.']
        ]);
        expect(cache.get(KEY)?.attributes).toHaveLength(22);
        expect(cache.get(gone)).toBeUndefined();
    });

    it('reports an element template the server does not have', async () => {
        const cache = new AttributeSnapshotCache();

        await expect(cache.load(await connect(), { ...KEY, elementTemplate: 'fixtures' })).rejects.toMatchObject({ code: 'notFound' });
        expect(cache.size).toBe(0);
    });

    it('survives a restart through its stored text', async () => {
        const cache = new AttributeSnapshotCache(() => new Date('2026-11-13T10:42:07.000Z'));

        await cache.load(await connect(), KEY);

        const restored = new AttributeSnapshotCache();

        expect(restored.restore(cache.serialize())).toBe(1);
        expect(restored.get(KEY)?.loadedAt).toBe('2026-11-13T10:42:07.000Z');
        expect(restored.get(KEY)?.attributes).toEqual(cache.get(KEY)?.attributes);
        expect(restored.get(KEY)?.lookup('status')).toMatchObject({ status: 'found', path: 'Status' });
        expect(restored.serialize()).toBe(cache.serialize());

        // What was read in this session is newer than what was stored.
        const current = new AttributeSnapshotCache();

        await current.load(stubConnection(() => Promise.resolve([info('OnlyThis')])), KEY);
        expect(current.restore(cache.serialize())).toBe(0);
        expect(current.get(KEY)?.attributes.map((attribute) => attribute.path)).toEqual(['OnlyThis']);
    });

    it('rejects stored text it cannot trust and adds nothing from it', () => {
        const cache = new AttributeSnapshotCache();
        const good = { system: 'AFSERVER', database: 'Plant', elementTemplate: 'FurnaceTemplate', loadedAt: '', attributes: [{ name: 'Status', path: 'Status' }] };

        expect(cache.restore(undefined)).toBe(0);
        expect(cache.restore('  ')).toBe(0);
        expect(() => cache.restore('{broken')).toThrow(SnapshotFormatError);
        expect(() => cache.restore('{"version":2,"snapshots":[]}')).toThrow('version 1');
        expect(() => cache.restore(JSON.stringify({ version: 1, snapshots: [good, { ...good, database: '' }] }))).toThrow('"database"');
        expect(() => cache.restore(JSON.stringify({ version: 1, snapshots: [{ ...good, attributes: [{ name: 'Status' }] }] }))).toThrow('"path"');
        expect(cache.size).toBe(0);
        expect(cache.restore(JSON.stringify({ version: 1, snapshots: [good] }))).toBe(1);
        expect(cache.get(KEY)?.find('Status')).toMatchObject({ type: '', definedBy: '', hasChildren: false });
    });
});

describe('matching a document to its snapshot', () => {
    it('uses the sync manifest, which has the real AF names of a sanitised file', async () => {
        const store = new MemoryStore();

        await syncDown(await connect(), store, { system: 'AFSERVER', database: 'Plant', elementTemplates: ['FurnaceTemplate'] });

        const manifest = parseManifest(store.files.get(MANIFEST_PATH));

        expect(Object.keys(manifest.files)).toContain('Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp');
        expect(snapshotTargetFor(manifest, 'Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp')).toEqual(KEY);
        expect(snapshotTargetFor(manifest, 'plant\\furnacetemplate\\dailykpis.piafexp')).toEqual(KEY);

        // The manifest decides even when the file was moved into a folder with another name.
        const moved = { ...manifest, files: { 'Archive/Old/DailyKPIs.piafexp': manifest.files['Plant/FurnaceTemplate/DailyKPIs.piafexp']! } };

        expect(snapshotTargetFor(moved, 'Archive/Old/DailyKPIs.piafexp')).toEqual(KEY);
    });

    it('falls back to the <Database>/<ElementTemplate>/<Analysis>.piafexp location, with the PI System unknown', () => {
        expect(snapshotTargetFor(emptyManifest(), 'Plant/FurnaceTemplate/New.piafexp')).toEqual({ database: 'Plant', elementTemplate: 'FurnaceTemplate' });
        expect(snapshotTargetFor(emptyManifest('AFSERVER'), 'exports/Plant/FurnaceTemplate/New.piafexp')).toEqual(KEY);
        expect(snapshotTargetFor(emptyManifest(), 'FurnaceTemplate/New.piafexp')).toBeUndefined();
        expect(snapshotTargetFor(emptyManifest(), 'Loose.piafexp')).toBeUndefined();
    });

    it('finds the snapshot of a document whose PI System is unknown only when that is unambiguous', async () => {
        const cache = new AttributeSnapshotCache();
        const connection = stubConnection(() => Promise.resolve([info('Status')]));
        const target = { database: 'plant', elementTemplate: 'furnacetemplate' };

        expect(cache.find(target)).toBeUndefined();

        await cache.load(connection, KEY);
        expect(cache.find(target)?.key).toEqual(KEY);
        expect(cache.find({ ...target, system: 'AFTEST' })).toBeUndefined();
        expect(cache.find({ ...target, elementTemplate: 'BaseEquipment' })).toBeUndefined();

        await cache.load(connection, { ...KEY, system: 'AFTEST' });
        expect(cache.find(target)).toBeUndefined();
        expect(cache.find(target, 'aftest')?.key.system).toBe('AFTEST');
        expect(cache.find({ ...target, system: 'AFSERVER' }, 'aftest')?.key.system).toBe('AFSERVER');
    });
});

describe('attribute path matching', () => {
    it('reads a plain relative path and refuses what it cannot check', () => {
        expect(relativeAttributePath('Burner1|GasFlowError')).toBe('Burner1|GasFlowError');
        expect(relativeAttributePath(' Burner1 | GasFlowError ')).toBe('Burner1|GasFlowError');
        expect(relativeAttributePath('Status')).toBe('Status');

        for (const value of ['', '  ', '\\\\AFSERVER\\Plant\\Site\\Furnace1|Status', '..\\Furnace2|Status', '..|Status', '.|Status', '|Status', '%Element%|Status', 'Burner1|', 'Burner1||GasFlowSP']) {
            expect(relativeAttributePath(value), value).toBeUndefined();
        }
    });

    it('names the part of a path that does not exist', async () => {
        const snapshot = await furnaceSnapshot();

        expect(snapshot.lookup('burner1|gasflowsp')).toMatchObject({ status: 'found', path: 'Burner1|GasFlowSP', attribute: { uom: 'm3/h' } });
        expect(snapshot.lookup('Burner1|GasFlowSetpoint')).toEqual({ status: 'missing', path: 'Burner1|GasFlowSetpoint', parent: 'Burner1', segment: 'GasFlowSetpoint' });
        expect(snapshot.lookup('Burner9|GasFlowSP')).toEqual({ status: 'missing', path: 'Burner9|GasFlowSP', parent: '', segment: 'Burner9' });
        expect(snapshot.lookup('CombustionDashboard|Weekly|TimeMelting')).toMatchObject({ status: 'missing', parent: 'CombustionDashboard', segment: 'Weekly' });
        expect(snapshot.lookup('..\\Furnace2|Status')).toEqual({ status: 'unchecked' });
    });
});

describe('missing-attribute rule', () => {
    it('accepts the representative document against its element template', async () => {
        const snapshot = await furnaceSnapshot();

        expect(missingAttributeDiagnostics(analyze(REPRESENTATIVE), snapshot)).toEqual([]);
    });

    it('warns about single-quoted attribute paths the element template does not have', async () => {
        const snapshot = await furnaceSnapshot();
        const analysis = analyze("a := 'Burner1|GasFlowErr' + 'Burner3|GasFlowSP';\nb := TagAvg('Statuz', '*-1h', '*') + 'status';");
        const diagnostics = missingAttributeDiagnostics(analysis, snapshot);

        expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity, diagnostic.source, diagnostic.message])).toEqual([
            [ATTRIBUTE_NOT_FOUND, 'warning', 'af', "Attribute 'Burner1|GasFlowErr' was not found on element template 'FurnaceTemplate' in PI AF: 'Burner1' has no child attribute 'GasFlowErr'."],
            [ATTRIBUTE_NOT_FOUND, 'warning', 'af', "Attribute 'Burner3|GasFlowSP' was not found on element template 'FurnaceTemplate' in PI AF."],
            [ATTRIBUTE_NOT_FOUND, 'warning', 'af', "Attribute 'Statuz' was not found on element template 'FurnaceTemplate' in PI AF."]
        ]);
        expect(diagnostics.map((diagnostic) => analysis.text.slice(diagnostic.range.start, diagnostic.range.end))).toEqual(["'Burner1|GasFlowErr'", "'Burner3|GasFlowSP'", "'Statuz'"]);
        // The document's own diagnostics are not affected: the rule is added by whoever has a snapshot.
        expect(analysis.semanticDiagnostics.some((diagnostic) => diagnostic.source === 'af')).toBe(false);
    });

    it('warns about mapping output paths the element template does not have', async () => {
        const snapshot = await furnaceSnapshot();
        const text = [
            '// AnalysisRuleVariableMapping:',
            '// out1||CombustionDashboard|Daily|TimeMelting;',
            '// out2||CombustionDashboard|Daily|TimeMeltingTypo;',
            '// out3||Dashboard|Daily|TimeMelting;',
            '// AnalysisOutputTime:',
            '// TimeRule: Natural',
            '// TimeRuleConfigString: ',
            'out1 := 1;',
            'out2 := 2;',
            'out3 := 3;',
            ''
        ].join('\r\n');
        const analysis = analyze(text);
        const diagnostics = missingAttributeDiagnostics(analysis, snapshot);

        expect(diagnostics.map((diagnostic) => [diagnostic.code, text.slice(diagnostic.range.start, diagnostic.range.end)])).toEqual([
            [OUTPUT_ATTRIBUTE_NOT_FOUND, 'CombustionDashboard|Daily|TimeMeltingTypo'],
            [OUTPUT_ATTRIBUTE_NOT_FOUND, 'Dashboard|Daily|TimeMelting']
        ]);
        expect(diagnostics[0]?.message).toBe(
            "Output attribute 'CombustionDashboard|Daily|TimeMeltingTypo' was not found on element template 'FurnaceTemplate' in PI AF: 'CombustionDashboard|Daily' has no child attribute 'TimeMeltingTypo'."
        );
    });

    it('never reports PI time values', async () => {
        const snapshot = await furnaceSnapshot();

        expect(missing("ST := '*-24h';\nEND := '*';\nx := TagAvg('Status', 't+8h', '01-Jan-2026 06:00') + Bod('y');", snapshot)).toEqual([]);
    });

    it('never reports ambiguous values', async () => {
        const snapshot = await furnaceSnapshot();

        // A time argument that is not time syntax may be an attribute holding a timestamp; `'t'` may be either.
        expect(missing("x := TagAvg('Status', 'ShiftStart', 'ShiftEnd');\ny := 't';\nz := PrevVal('Status', 'LastRun');", snapshot)).toEqual([]);
    });

    it('never reports commented-out references, other elements, substitutions or unfinished values', async () => {
        const snapshot = await furnaceSnapshot();
        const text = [
            "a := 1;//TimeEq('System|NoSuchPhase',ST,END,\"Melting\")",
            "/* b := 'Nowhere'; */",
            "/_ c := 'Nowhere'; _/",
            "d := '\\\\AFSERVER\\Plant\\Site\\Furnace2|Nowhere' + '..\\Furnace2|Nowhere' + '%Element%|Nowhere' + '.|Nowhere';",
            'e := "Nowhere";',
            "f := '' + 'Burner1|';",
            "g := 'Nowhere"
        ].join('\n');

        expect(missing(text, snapshot)).toEqual([]);
        expect(missing(`${text}';`, snapshot)).toEqual([`${ATTRIBUTE_NOT_FOUND} 'Nowhere'`]);
    });
});

describe('attribute completion', () => {
    it('offers every attribute of the element template inside single quotes', async () => {
        const snapshot = await furnaceSnapshot();
        const result = complete("x := 'Bur¦';", snapshot)!;

        expect(result.entries).toHaveLength(22);
        expect(result.entries.find((entry) => entry.label === 'Burner1|GasFlowError')).toMatchObject({
            insertText: 'Burner1|GasFlowError',
            detail: 'Double · m3/h · PI Point'
        });
        expect(result.entries.find((entry) => entry.label === 'Status')?.documentation).toContain('Defined by: element template `BaseEquipment` (inherited)');
        // The typed prefix is replaced; the whole value is offered to editors that overwrite.
        expect([result.prefixRange, result.valueRange]).toEqual([
            { start: 6, end: 9 },
            { start: 6, end: 9 }
        ]);
        expect(complete("x := '¦Burner1|GasFlowSP' * 2;", snapshot)).toMatchObject({ prefixRange: { start: 6, end: 6 }, valueRange: { start: 6, end: 23 } });
        expect(complete("x := '¦';", snapshot)?.entries).toHaveLength(22);
    });

    it('offers attributes in attribute and value arguments', async () => {
        const snapshot = await furnaceSnapshot();

        expect(complete("x := TagAvg('¦', '*-1h', '*');", snapshot)?.entries).toHaveLength(22);
        expect(complete("x := TimeLT('Burner1|GasFlowError', ST, END, 'Burner1|¦' * 0.01);", snapshot)?.entries).toHaveLength(22);
        expect(complete("x := IF 'Sta¦' = \"Running\" THEN 1 ELSE 0;", snapshot)?.entries).toHaveLength(22);
        expect(complete("x := 'Status' IN ('¦', 'Burner1');", snapshot)?.entries).toHaveLength(22);
    });

    it('never offers attributes in starttime and endtime arguments', async () => {
        const snapshot = await furnaceSnapshot();

        for (const text of [
            "x := TagAvg('Status', '¦', '*');",
            "x := TagAvg('Status', '*-1h', '¦');",
            "x := TagAvg('Status', 'Sh¦', '*');",
            "x := TimeGT('Burner1|GasFlowError', '¦', '*', 0);",
            "x := TimeGT('Burner1|GasFlowError', ST, '¦', 0);",
            "x := PrevVal('Status', '¦');",
            "x := InterpolatedValues('Status', '*-1h', '*', '¦');",
            "x := Bod('¦');",
            "x := TagAvg('Status', ('¦'), '*');",
            // While the call is still being typed there is no closing parenthesis yet.
            "x := TagAvg('Status', '¦",
            "x := TagAvg('Status', '*-1h', 'Sh¦",
            // Anywhere inside the time argument, also where the syntax tree gives the value no role or does not have it.
            "x := TagAvg('Status', '¦' + 3600, '*');",
            "x := TagAvg('Status', NOT '¦', '*');",
            "x := TagAvg('Status', == '¦', '*');"
        ]) {
            expect(complete(text, snapshot), text).toBeUndefined();
        }

        // The innermost call decides: the first argument of PrevEvent is an attribute.
        expect(complete("x := TagAvg('Status', PrevEvent('¦', '*'), '*');", snapshot)?.entries).toHaveLength(22);
        // An argument position is not affected by a nested call before it.
        expect(complete("x := TimeGT('Status', Bod('*'), '¦', 0);", snapshot)).toBeUndefined();
        expect(complete("x := TimeGT('Status', Bod('*'), '*', '¦');", snapshot)?.entries).toHaveLength(22);
    });

    it('never offers attributes for PI time values, other elements or outside single quotes', async () => {
        const snapshot = await furnaceSnapshot();

        for (const text of [
            "ST := '*-24¦h';",
            "x := '\\\\AFSERVER\\Plant\\Site\\Furnace1|¦';",
            "x := '..\\Furnace2|¦';",
            "x := '%Element%|¦';",
            "x := ¦'Status';",
            "x := 'Status'¦;",
            'x := "Sta¦";',
            "x := 1; // 'Sta¦'",
            "/* 'Sta¦' */",
            '// AnalysisRuleVariableMapping:\n// out1||Sta¦;\nout1 := 1;'
        ]) {
            expect(complete(text, snapshot), text).toBeUndefined();
        }
    });

    it('closes a value that has no closing quote and leaves the rest of the line alone', async () => {
        const snapshot = await furnaceSnapshot();
        const result = complete("x := TagAvg('Bur¦, ST, END);", snapshot)!;

        expect(result.entries.find((entry) => entry.label === 'Burner2|GasFlowSP')?.insertText).toBe("Burner2|GasFlowSP'");
        expect(result.valueRange).toEqual(result.prefixRange);
        expect(result.prefixRange).toEqual({ start: 13, end: 16 });
    });

    it('reads the enclosing call and argument position from the tokens', () => {
        const slot = (marked: string): ReturnType<typeof enclosingCallSlot> => {
            const { text, offset } = cursor(marked);
            const tokens = tokenize(text);

            return enclosingCallSlot(tokens, tokens.findIndex((token) => token.range.start >= offset));
        };

        expect(slot("x := TagAvg(¦'a', 'b')")).toEqual({ name: 'TagAvg', argumentIndex: 0 });
        expect(slot("x := TagAvg('a', Max(1, 2), ¦'b'")).toEqual({ name: 'TagAvg', argumentIndex: 2 });
        expect(slot("x := TagAvg('a', Max(1, ¦'b'")).toEqual({ name: 'Max', argumentIndex: 1 });
        expect(slot("x := TagAvg('a', (1 + ¦'b'")).toEqual({ name: 'TagAvg', argumentIndex: 1 });
        expect(slot("x := 'a' IN (1, ¦'b')")).toBeUndefined();
        expect(slot("y := Max(1, 2);\nx := ¦'b'")).toBeUndefined();
        expect(slot("x := IF (¦'a' > 1) THEN 1 ELSE 2")).toBeUndefined();
    });
});

describe('attribute hover', () => {
    it('shows path, type, unit, data reference and origin of an attribute reference', async () => {
        const snapshot = await furnaceSnapshot(
            model((changed) => {
                changed.databases['Plant']!.elementTemplates![1]!.attributes![0]!.attributes![0]!.configString = '\\\\PISERVER\\F1.B1.GasFlowError';
            })
        );
        const result = hover("x := TagAvg('burner1|GasFlow¦Error', '*-1h', '*');", snapshot)!;

        expect(result.found).toBe(true);
        expect(result.range).toEqual({ start: 12, end: 34 });
        expect(result.markdown.split('\n')).toEqual([
            '**PI AF attribute** `Burner1|GasFlowError`',
            '',
            '- Type: `Double`',
            '- UOM: `m3/h`',
            '- Data reference: `PI Point`',
            '- Configuration: `\\\\PISERVER\\F1.B1.GasFlowError`',
            '- Defined by: element template `FurnaceTemplate`',
            '',
            '_Element template `FurnaceTemplate` in `Plant` on `AFSERVER`, read 2026\\-11\\-13 10:42 UTC._'
        ]);
    });

    it('marks inherited attributes and shows the description', async () => {
        const snapshot = await furnaceSnapshot();
        const markdown = hover("x := 'Maintenance|Last¦Inspection';", snapshot)!.markdown;

        expect(markdown).toContain('- Type: `DateTime`');
        expect(markdown).toContain('- Defined by: element template `BaseEquipment` (inherited)');
        expect(markdown).toContain('Date of the last inspection');
        expect(markdown).not.toContain('UOM');
        expect(hover("x := 'Burner¦1';", snapshot)!.markdown).toContain('- Has child attributes');
    });

    it('omits the origin when the helper does not report one', async () => {
        const snapshot = await furnaceSnapshot(
            model((changed) => {
                changed.rawResults = { listAttributes: [{ name: 'Status', path: 'Status', type: 'String', hasChildren: false }] };
            })
        );

        expect(hover("x := 'Sta¦tus';", snapshot)!.markdown.split('\n')).toEqual([
            '**PI AF attribute** `Status`',
            '',
            '- Type: `String`',
            '',
            '_Element template `FurnaceTemplate` in `Plant` on `AFSERVER`, read 2026\\-11\\-13 10:42 UTC._'
        ]);
    });

    it('shows the attribute behind a mapping output path', async () => {
        const snapshot = await furnaceSnapshot();
        const header = '// AnalysisRuleVariableMapping:\n// out1||CombustionDashboard|Daily|Time¦Melting;\n// out2||CombustionDashboard|Daily|Nowhere;\nout1 := 1;\nout2 := 2;';
        const result = hover(header, snapshot)!;

        expect(result.markdown).toContain('**PI AF attribute** `CombustionDashboard|Daily|TimeMelting`');
        expect(result.markdown).toContain('- UOM: `%`');
        expect(header.replace('¦', '').slice(result.range.start, result.range.end)).toBe('CombustionDashboard|Daily|TimeMelting');

        const missingOutput = hover(header.replace('¦', '').replace('Daily|Nowhere', 'Daily|No¦where'), snapshot)!;

        expect(missingOutput.found).toBe(false);
        expect(missingOutput.markdown).toContain('**PI AF** output attribute `CombustionDashboard|Daily|Nowhere` was not found.');
        // The variable side of the mapping is not an attribute.
        expect(hover(header.replace('¦', '').replace('// out1', '// ou¦t1'), snapshot)).toBeUndefined();
    });

    it('says when a reference is not on the element template, and stays silent for times and ambiguous values', async () => {
        const snapshot = await furnaceSnapshot();
        const notFound = hover("x := 'Burner1|Gas¦Flow';", snapshot)!;

        expect(notFound.found).toBe(false);
        expect(notFound.markdown).toContain('**PI AF** attribute `Burner1|GasFlow` was not found.');
        expect(notFound.markdown).toContain('Reload Elements and Attributes');

        for (const text of ["ST := '*-2¦4h';", "x := TagAvg('Status', 'Shift¦Start', '*');", "x := '¦t';", "x := '..\\Furnace2|Sta¦tus';", 'x := "Sta¦tus";', "x := 1; // 'Sta¦tus'", "x := Sta¦tus + 'Status';"]) {
            expect(hover(text, snapshot), text).toBeUndefined();
        }

        // An ambiguous value that does name an attribute is worth showing.
        expect(hover("x := TagAvg('Burner1', 'Sta¦tus', '*');", snapshot)?.markdown).toContain('**PI AF attribute** `Status`');
    });
});
