import { afterEach, describe, expect, it } from 'vitest';
import type { AfConnection } from '../src/af/afConnection';
import { absoluteAttributeReference, absoluteElementPath, relativeAttributeReference } from '../src/af/afPaths';
import {
    ExportError,
    hasUnresolvedReferences,
    normalizeVariableMappings,
    removeAfInternalReferences,
    renderAnalysisDocument,
    sanitizeFileName
} from '../src/af/exportFormat';
import { describeSyncDown, extractServer, planServerExtraction, readManifest, syncDown, trackedTargets } from '../src/af/extraction';
import type { FileStore, ServerExtractionPlan } from '../src/af/extraction';
import type { RawAnalysisTemplate } from '../src/af/protocol';
import { changedFields, fieldsHash, fieldsOfDocument, fieldsOfRaw, sameFields } from '../src/af/publishPayload';
import { MANIFEST_PATH, ManifestError, analysisFilePath, classifySync, emptyManifest, isSafeRelativePath, parseManifest, serializeManifest } from '../src/af/syncState';
import { RAW_CONFIG_STRING, RAW_VARIABLE_MAPPING, REPRESENTATIVE_BODY, REPRESENTATIVE_HEADER, createModel, fakeBridge } from './afHelpers';
import type { FakeBridge, FakeModel } from './afHelpers';
import { REPRESENTATIVE } from './helpers';

const GUID = '0a1b2c3d-1111-2222-3333-444455556666';

const raw = (overrides: Partial<RawAnalysisTemplate> = {}): RawAnalysisTemplate => ({
    id: 'id-1',
    elementTemplate: 'FurnaceTemplate',
    name: 'DailyKPIs',
    description: '',
    analysisRule: 'PerformanceEquation',
    configString: RAW_CONFIG_STRING,
    variableMapping: RAW_VARIABLE_MAPPING,
    outputTime: '',
    timeRule: 'Periodic',
    timeRuleConfigString: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat',
    ...overrides
});

/** In-memory file store that records every write. */
class MemoryStore implements FileStore {
    public readonly files = new Map<string, string>();
    public readonly writes: string[] = [];

    public read(path: string): Promise<string | undefined> {
        return Promise.resolve(this.files.get(path));
    }

    public write(path: string, text: string): Promise<void> {
        this.files.set(path, text);
        this.writes.push(path);

        return Promise.resolve();
    }
}

const bridges: FakeBridge[] = [];

async function connect(model: FakeModel = createModel()): Promise<AfConnection> {
    const bridge = fakeBridge(model);

    bridges.push(bridge);

    const connection = bridge.connection();

    await connection.connect();

    return connection;
}

afterEach(() => {
    bridges.splice(0).forEach((bridge) => {
        bridge.dispose();
    });
});

const TARGET = { system: 'AFSERVER', database: 'Plant', elementTemplates: ['FurnaceTemplate'] };
const DAILY = 'Plant/FurnaceTemplate/DailyKPIs.piafexp';
const RATIO = 'Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp';

describe('export format', () => {
    it('removes AF GUID references and unset mappings', () => {
        expect(removeAfInternalReferences(`'A|B'{${GUID}}, x[${GUID}]`)).toBe("'A|B', x");
        expect(removeAfInternalReferences(`a;[${GUID}]||[${GUID}]||[UNSET];b;[GUID]||[guid]||[unset]`)).toBe('a;;b;');
        expect(removeAfInternalReferences('   ')).toBe('   ');
        expect(removeAfInternalReferences(RAW_CONFIG_STRING)).toBe(REPRESENTATIVE_BODY);
    });

    it('normalises stored variable mappings to variable||path; entries', () => {
        expect(normalizeVariableMappings(RAW_VARIABLE_MAPPING)).toEqual(REPRESENTATIVE_HEADER.filter((line) => line.includes('||')).map((line) => line.slice(3)));
        expect(normalizeVariableMappings(`// out1||A|B;\r\n[${GUID}]||[GUID]||out2||C;x||[UNSET];[UNSET];;  `)).toEqual(['out1||A|B;', 'out2||C;']);
        expect(normalizeVariableMappings('')).toEqual([]);
    });

    it('renders the representative document from its stored form', () => {
        expect(renderAnalysisDocument(raw(), '\n')).toBe(`${REPRESENTATIVE_HEADER.join('\n')}\n\n${REPRESENTATIVE_BODY}\n\n`);
    });

    it('writes the header with CRLF and keeps the line breaks stored in the expression', () => {
        const text = renderAnalysisDocument(raw({ configString: 'a := 1;\nb := 2;\r\nc := 3;', variableMapping: 'c||Out|C;' }));

        expect(text).toBe(
            '// AnalysisRuleVariableMapping:\r\n// c||Out|C;\r\n// AnalysisOutputTime:\r\n// TimeRule: Periodic\r\n' +
                '// TimeRuleConfigString: Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat\r\n\r\na := 1;\nb := 2;\r\nc := 3;\r\n\r\n'
        );
    });

    it('writes a populated output time on the header line and empty schedule fields as the exporter does', () => {
        const text = renderAnalysisDocument(raw({ outputTime: ' *-1h ', timeRule: '', timeRuleConfigString: '' }), '\n');

        expect(text).toContain('// AnalysisOutputTime: *-1h\n// TimeRule: \n// TimeRuleConfigString: \n\n');
        expect(fieldsOfDocument(text)).toMatchObject({ outputTime: '*-1h', timeRule: '', timeRuleConfigString: '' });
    });

    it('refuses an empty expression and content that still holds GUIDs', () => {
        expect(() => renderAnalysisDocument(raw({ configString: ' \n ' }))).toThrow(new ExportError('The AnalysisRule ConfigString is empty.'));
        expect(() => renderAnalysisDocument(raw({ timeRule: `Periodic[${GUID}]` }))).toThrow('still contains AF GUID references');
        expect(hasUnresolvedReferences(`x {${GUID}}`)).toBe(true);
        expect(hasUnresolvedReferences(REPRESENTATIVE)).toBe(false);
    });

    it('makes names safe as file names', () => {
        expect(sanitizeFileName('Ratio: Air/Gas')).toBe('Ratio_ Air_Gas');
        expect(sanitizeFileName(' a<b>c|d?e*f"g\\h\u0001. .')).toBe('a_b_c_d_e_f_g_h_');
        expect(sanitizeFileName(' ... ')).toBe('Unnamed');
        expect(sanitizeFileName('001-TimeMelting&P1-P2')).toBe('001-TimeMelting&P1-P2');
    });

    it('never produces a Windows reserved device name (S3)', () => {
        expect(sanitizeFileName('CON')).toBe('CON_');
        expect(sanitizeFileName('nul')).toBe('nul_');
        expect(sanitizeFileName('Aux.backup')).toBe('Aux_.backup');
        expect(sanitizeFileName('COM1')).toBe('COM1_');
        expect(sanitizeFileName('lpt9')).toBe('lpt9_');
        expect(sanitizeFileName('PRN.')).toBe('PRN_');
        // Names that only start like a device name are fine.
        expect(sanitizeFileName('Console')).toBe('Console');
        expect(sanitizeFileName('COM10')).toBe('COM10');
        expect(sanitizeFileName('Nullable')).toBe('Nullable');
        expect(analysisFilePath('CON', 'AUX', 'NUL', () => false)).toBe('CON_/AUX_/NUL_.piafexp');
    });
});

describe('publish fields', () => {
    it('reads the fields AF stores back out of the representative document', () => {
        const fields = fieldsOfDocument(REPRESENTATIVE);

        expect(fields.configString).toBe(REPRESENTATIVE_BODY);
        expect(fields.variableMapping).toBe(
            REPRESENTATIVE_HEADER.filter((line) => line.includes('||'))
                .map((line) => line.slice(3))
                .join('')
        );
        expect(fields).toMatchObject({ outputTime: '', timeRule: 'Periodic', timeRuleConfigString: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat' });
    });

    it('round-trips: the stored form, its extracted document and the representative fixture are the same content', () => {
        expect(fieldsOfRaw(raw())).toEqual(fieldsOfDocument(REPRESENTATIVE));
        expect(fieldsHash(fieldsOfRaw(raw()))).toBe(fieldsHash(fieldsOfDocument(renderAnalysisDocument(raw()))));
    });

    it('ignores line endings and outer whitespace but nothing else', () => {
        const fields = fieldsOfDocument(REPRESENTATIVE);

        expect(sameFields(fields, fieldsOfDocument(REPRESENTATIVE.replace(/\n/g, '\r\n')))).toBe(true);
        expect(sameFields(fields, fieldsOfDocument(`\n${REPRESENTATIVE}\n\n`))).toBe(true);
        expect(changedFields(fields, fieldsOfDocument(REPRESENTATIVE.replace('* 0.01', '* 0.02')))).toEqual(['configString']);
        expect(changedFields(fields, fieldsOfDocument(REPRESENTATIVE.replace("'Burner1|GasFlowError'", '"Burner1|GasFlowError"')))).toEqual(['configString']);
        expect(changedFields(fields, fieldsOfDocument(REPRESENTATIVE.replace('TimeRule: Periodic', 'TimeRule: Natural').replace('out4||', 'out5||')))).toEqual([
            'variableMapping',
            'timeRule'
        ]);
    });

    it('keeps comments and <br> markers of the expression, and treats header comments as header text', () => {
        const fields = fieldsOfDocument('// note above the header\n// AnalysisOutputTime:\n// *-5m\n// TimeRule: Natural\n<br>\nx := 1;//TimeEq(\'A\')\n/* tail */\n');

        expect(fields).toEqual({
            configString: "<br>\nx := 1;//TimeEq('A')\n/* tail */",
            variableMapping: '',
            outputTime: '*-5m',
            timeRule: 'Natural',
            timeRuleConfigString: ''
        });
        expect(fieldsOfDocument('x := 1;\n// trailing').configString).toBe('x := 1;\n// trailing');
    });
});

describe('sync manifest', () => {
    it('classifies every combination of recorded, local and server content', () => {
        expect(classifySync({ base: 'a', local: 'a', server: 'a' })).toBe('inSync');
        expect(classifySync({ base: 'a', local: 'b', server: 'a' })).toBe('localChanged');
        expect(classifySync({ base: 'a', local: 'a', server: 'b' })).toBe('serverChanged');
        expect(classifySync({ base: 'a', local: 'b', server: 'c' })).toBe('conflict');
        expect(classifySync({ base: 'a', local: 'b', server: 'b' })).toBe('inSync');
        expect(classifySync({ local: 'a', server: 'a' })).toBe('inSync');
        expect(classifySync({ local: 'a', server: 'b' })).toBe('conflict');
        expect(classifySync({ server: 'a' })).toBe('newOnServer');
        expect(classifySync({ base: 'a', server: 'a' })).toBe('localMissing');
        expect(classifySync({ base: 'a', local: 'a' })).toBe('missingOnServer');
        expect(classifySync({ local: 'a' })).toBe('missingOnServer');
    });

    it('serialises with sorted paths and reads its own output', () => {
        const entry = { database: 'Plant', elementTemplate: 'T', analysisTemplate: 'B', id: '1', baseHash: 'h' };
        const manifest = { version: 1 as const, system: 'AFSERVER', files: { 'Plant/T/B.piafexp': entry, 'Plant/T/A.piafexp': { ...entry, analysisTemplate: 'A' } } };
        const text = serializeManifest(manifest);

        expect(text.indexOf('A.piafexp')).toBeLessThan(text.indexOf('B.piafexp'));
        expect(text.endsWith('}\n')).toBe(true);
        expect(parseManifest(text)).toEqual(manifest);
        expect(parseManifest(undefined)).toEqual(emptyManifest());
    });

    it('refuses a damaged manifest instead of treating it as empty', () => {
        expect(() => parseManifest('{oops')).toThrow(ManifestError);
        expect(() => parseManifest('{"version":2,"files":{}}')).toThrow('not a version 1 sync manifest');
        expect(() => parseManifest('{"version":1,"files":{"a.piafexp":{"database":"Plant"}}}')).toThrow('entry "a.piafexp" has no text field "elementTemplate"');
    });

    it('refuses manifest paths that would leave the workspace folder (S2)', () => {
        const entry = { database: 'Plant', elementTemplate: 'T', analysisTemplate: 'A', id: '1', baseHash: 'h' };
        const manifestWith = (path: string): string => JSON.stringify({ version: 1, system: '', files: { [path]: entry } });

        for (const path of [
            '../outside.piafexp',
            'Plant/../../outside.piafexp',
            'Plant/./T/A.piafexp',
            '/etc/A.piafexp',
            'C:/Users/A.piafexp',
            'Plant\\..\\..\\A.piafexp',
            'Plant//A.piafexp',
            'Plant/T/A.json',
            '.vscode/settings.json',
            ''
        ]) {
            expect(isSafeRelativePath(path)).toBe(false);
            expect(() => parseManifest(manifestWith(path))).toThrow(ManifestError);
        }

        expect(isSafeRelativePath('Plant/T/A.piafexp')).toBe(true);
        expect(isSafeRelativePath('Plant/T/A (2).PIAFEXP')).toBe(true);
        expect(parseManifest(manifestWith('Plant/T/A.piafexp')).files['Plant/T/A.piafexp']).toEqual(entry);
    });

    it('builds the folder layout the workspace index expects and avoids name collisions', () => {
        const taken = new Set(['Plant/T/A_B.piafexp']);

        expect(analysisFilePath('Plant', 'FurnaceTemplate', 'DailyKPIs', () => false)).toBe(DAILY);
        expect(analysisFilePath('Plant', 'T', 'A/B', (path) => taken.has(path))).toBe('Plant/T/A_B (2).piafexp');
    });
});

describe('extract and refresh', () => {
    it('extracts PerformanceEquation templates, skips other rules and records the manifest', async () => {
        const connection = await connect();
        const store = new MemoryStore();
        const report = await syncDown(connection, store, TARGET);

        expect(report.created).toEqual([DAILY, RATIO]);
        expect(report.skipped).toEqual([{ elementTemplate: 'FurnaceTemplate', name: 'MeltingPhases', rule: 'EventFrame' }]);
        expect(report.failed).toEqual([]);
        expect(store.files.get(DAILY)).toBe(renderAnalysisDocument(raw()));
        expect(store.files.get(DAILY)?.replace(/\r\n/g, '\n').replace(/\n\n/g, '\n')).toBe(REPRESENTATIVE);

        const manifest = await readManifest(store);

        expect(manifest.system).toBe('AFSERVER');
        expect(manifest.files[RATIO]).toMatchObject({ database: 'Plant', elementTemplate: 'FurnaceTemplate', analysisTemplate: 'Ratio: Air/Gas' });
        expect(manifest.files[DAILY]?.baseHash).toBe(fieldsHash(fieldsOfDocument(REPRESENTATIVE)));
        expect(trackedTargets(manifest)).toEqual([{ database: 'Plant', elementTemplates: ['FurnaceTemplate'] }]);
        expect(describeSyncDown(report)).toEqual([
            'Created (2):',
            `  ${DAILY}`,
            `  ${RATIO}`,
            'Skipped, not PerformanceEquation (1):',
            '  FurnaceTemplate / MeltingPhases (EventFrame)'
        ]);
    });

    it('writes nothing on a second run when nothing changed', async () => {
        const connection = await connect();
        const store = new MemoryStore();

        await syncDown(connection, store, TARGET);
        store.writes.length = 0;

        const report = await syncDown(connection, store, TARGET);

        expect(report.unchanged).toEqual([DAILY, RATIO]);
        expect(store.writes).toEqual([MANIFEST_PATH]);
    });

    it('keeps local edits, updates files only the server changed, and never overwrites a conflict', async () => {
        const model = createModel();
        const store = new MemoryStore();

        await syncDown(await connect(model), store, TARGET);

        const edited = (store.files.get(DAILY) ?? '').replace('* 0.01', '* 0.05');
        const analyses = model.databases['Plant']?.elementTemplates?.[1]?.analysisTemplates ?? [];

        store.files.set(DAILY, edited);
        analyses[1] = { ...analyses[1]!, configString: "Ratio := 'Burner2|CombAirFlowSP-PV' / 'Burner2|GasFlowSP';" };

        const second = await syncDown(await connect(model), store, TARGET);

        expect(second.localChanges).toEqual([DAILY]);
        expect(second.updated).toEqual([RATIO]);
        expect(store.files.get(DAILY)).toBe(edited);
        expect(store.files.get(RATIO)).toContain("'Burner2|GasFlowSP'");

        analyses[0] = { ...analyses[0]!, timeRule: 'Natural' };

        const baseBefore = (await readManifest(store)).files[DAILY]?.baseHash;
        const third = await syncDown(await connect(model), store, TARGET);

        expect(third.conflicts).toEqual([DAILY]);
        expect(store.files.get(DAILY)).toBe(edited);
        expect((await readManifest(store)).files[DAILY]?.baseHash).toBe(baseBefore);
    });

    it('adopts a matching file extracted by other means and flags a differing one as a conflict', async () => {
        const store = new MemoryStore();

        store.files.set(DAILY, REPRESENTATIVE);
        store.files.set(RATIO, 'Ratio := 1;');

        const report = await syncDown(await connect(), store, TARGET);

        expect(report.unchanged).toEqual([DAILY]);
        expect(report.conflicts).toEqual([RATIO]);
        expect(store.files.get(DAILY)).toBe(REPRESENTATIVE);
        expect(store.files.get(RATIO)).toBe('Ratio := 1;');
        expect(Object.keys((await readManifest(store)).files)).toEqual([DAILY]);
    });

    it('restores a deleted file and reports templates that left the server', async () => {
        const model = createModel();
        const store = new MemoryStore();

        await syncDown(await connect(model), store, TARGET);
        store.files.delete(RATIO);
        model.databases['Plant']?.elementTemplates?.[1]?.analysisTemplates?.splice(0, 1);

        const report = await syncDown(await connect(model), store, TARGET);

        expect(report.created).toEqual([RATIO]);
        expect(report.missingOnServer).toEqual([DAILY]);
        expect(store.files.has(DAILY)).toBe(true);
    });

    it('reports templates it cannot export and element templates it cannot read, and carries on', async () => {
        const model = createModel();
        const analyses = model.databases['Plant']?.elementTemplates?.[1]?.analysisTemplates ?? [];

        analyses[1] = { ...analyses[1]!, configString: '  ' };

        const store = new MemoryStore();
        const report = await syncDown(await connect(model), store, { ...TARGET, elementTemplates: ['Missing', 'FurnaceTemplate'] });

        expect(report.created).toEqual([DAILY]);
        expect(report.failed).toEqual([
            { elementTemplate: 'Missing', name: '*', message: "Element template 'Missing' was not found." },
            { elementTemplate: 'FurnaceTemplate', name: 'Ratio: Air/Gas', message: 'The AnalysisRule ConfigString is empty.' }
        ]);
    });

    it('refuses to mix two PI Systems in one folder', async () => {
        const connection = await connect();
        const store = new MemoryStore();

        await syncDown(connection, store, TARGET);
        store.writes.length = 0;

        await expect(syncDown(connection, store, { ...TARGET, system: 'AFTEST' })).rejects.toThrow("extracted from PI System 'AFSERVER', but the connection is to 'AFTEST'");
        expect(store.writes).toEqual([]);
    });
});

describe('attribute path text', () => {
    it('writes relative and absolute references in single quotes', () => {
        expect(relativeAttributeReference('Burner1|GasFlowError')).toBe("'Burner1|GasFlowError'");
        expect(absoluteElementPath('AFSERVER', 'Plant', 'Site\\Furnace1')).toBe('\\\\AFSERVER\\Plant\\Site\\Furnace1');
        expect(absoluteAttributeReference('AFSERVER', 'Plant', 'Site\\Furnace1', 'Burner1|GasFlowError')).toBe("'\\\\AFSERVER\\Plant\\Site\\Furnace1|Burner1|GasFlowError'");
    });

    it('produces references the analysis parser reads as attributes', () => {
        const fields = fieldsOfDocument(`x := TagAvg(${absoluteAttributeReference('AFSERVER', 'Plant', 'Site\\Furnace1', 'Burner1|GasFlowSP')}, '*-1h', '*');`);

        expect(fields.configString).toBe("x := TagAvg('\\\\AFSERVER\\Plant\\Site\\Furnace1|Burner1|GasFlowSP', '*-1h', '*');");
    });
});

describe('extract a whole server', () => {
    const PACKAGING = 'Packaging/LineTemplate/DailyKPIs.piafexp';

    /** `Plant` plus a second database with one analysis, and one with none. */
    function serverModel(): FakeModel {
        const model = createModel();

        model.databases['Packaging'] = {
            elementTemplates: [
                { name: 'EmptyTemplate' },
                {
                    name: 'LineTemplate',
                    analysisTemplates: [
                        { id: '22222222-aaaa-bbbb-cccc-000000000001', name: 'DailyKPIs', analysisRule: 'PerformanceEquation', configString: 'x := 1;', variableMapping: '' },
                        { id: '22222222-aaaa-bbbb-cccc-000000000002', name: 'Broken', analysisRule: 'PerformanceEquation', configString: '', variableMapping: '' }
                    ]
                }
            ]
        };
        model.databases['Empty'] = {};

        return model;
    }

    async function planOf(connection: AfConnection): Promise<ServerExtractionPlan> {
        const plan = await planServerExtraction(connection, 'AFSERVER');

        if (!plan) {
            throw new Error('The plan was stopped.');
        }

        return plan;
    }

    it('extracts every database, reports progress, and names the database of skipped and failed items', async () => {
        const connection = await connect(serverModel());
        const store = new MemoryStore();
        const plan = await planOf(connection);
        const steps: string[] = [];

        expect(plan).toEqual({
            system: 'AFSERVER',
            targets: [
                { database: 'Plant', elementTemplates: ['FurnaceTemplate'] },
                { database: 'Packaging', elementTemplates: ['LineTemplate'] }
            ],
            analysisTemplateCount: 5,
            failedDatabases: []
        });
        expect(store.writes).toEqual([]);

        const { report, stopped } = await extractServer(connection, store, plan, {
            onProgress: ({ database, elementTemplate, index, total }) => steps.push(`${index}/${total} ${database}/${elementTemplate}`)
        });

        expect(stopped).toBe(false);
        expect(steps).toEqual(['0/2 Plant/FurnaceTemplate', '1/2 Packaging/LineTemplate']);
        expect(report.created).toEqual([DAILY, RATIO, PACKAGING]);
        expect(report.skipped).toEqual([{ elementTemplate: 'Plant / FurnaceTemplate', name: 'MeltingPhases', rule: 'EventFrame' }]);
        expect(report.failed).toEqual([{ elementTemplate: 'Packaging / LineTemplate', name: 'Broken', message: 'The AnalysisRule ConfigString is empty.' }]);
        expect(Object.keys((await readManifest(store)).files).sort()).toEqual([PACKAGING, DAILY, RATIO].sort());
    });

    it('keeps local edits on a second run and reports files whose template or database is gone', async () => {
        const model = serverModel();
        const store = new MemoryStore();
        const first = await connect(model);

        await extractServer(first, store, await planOf(first));

        const edited = (store.files.get(DAILY) ?? '').replace('* 0.01', '* 0.05');

        store.files.set(DAILY, edited);
        delete model.databases['Packaging'];

        const second = await connect(model);
        const { report } = await extractServer(second, store, await planOf(second));

        expect(report.localChanges).toEqual([DAILY]);
        expect(report.unchanged).toEqual([RATIO]);
        expect(report.missingOnServer).toEqual([PACKAGING]);
        expect(store.files.get(DAILY)).toBe(edited);
        expect(store.files.has(PACKAGING)).toBe(true);
    });

    it('stops between element templates and records what was written', async () => {
        const connection = await connect(serverModel());
        const store = new MemoryStore();
        let started = 0;
        const { report, stopped } = await extractServer(connection, store, await planOf(connection), {
            onProgress: () => {
                started += 1;
            },
            shouldStop: () => started === 1
        });

        expect(stopped).toBe(true);
        expect(report.created).toEqual([DAILY, RATIO]);
        expect(report.missingOnServer).toEqual([]);
        expect(Object.keys((await readManifest(store)).files)).toEqual([DAILY, RATIO]);
        expect(await planServerExtraction(connection, 'AFSERVER', { shouldStop: () => true })).toBeUndefined();
    });

    it('continues past a database that cannot be read, and does not report its files as gone', async () => {
        const store = new MemoryStore();
        const connection = await connect(serverModel());

        await extractServer(connection, store, await planOf(connection));

        const listElementTemplates = connection.listElementTemplates.bind(connection);

        connection.listElementTemplates = (database) => (database === 'Plant' ? Promise.reject(new Error('Access denied.')) : listElementTemplates(database));

        const plan = await planOf(connection);
        const { report } = await extractServer(connection, store, plan);

        expect(plan.failedDatabases).toEqual([{ database: 'Plant', message: 'Access denied.' }]);
        expect(report.unchanged).toEqual([PACKAGING]);
        expect(report.missingOnServer).toEqual([]);
        expect(report.failed).toContainEqual({ elementTemplate: 'Plant', name: '*', message: 'Access denied.' });
    });

    it('continues past a file that cannot be written and leaves it out of the manifest', async () => {
        const store = new MemoryStore();
        const connection = await connect(serverModel());
        const write = store.write.bind(store);

        store.write = (path, text) => (path === DAILY ? Promise.reject(new Error('The path is too long.')) : write(path, text));

        const { report } = await extractServer(connection, store, await planOf(connection));

        expect(report.created).toEqual([RATIO, PACKAGING]);
        expect(report.failed).toContainEqual({ elementTemplate: 'Plant / FurnaceTemplate', name: 'DailyKPIs', message: `${DAILY}: The path is too long.` });
        expect((await readManifest(store)).files[DAILY]).toBeUndefined();
    });

    it('refuses a folder that belongs to another PI System', async () => {
        const store = new MemoryStore();
        const connection = await connect(serverModel());

        store.files.set(MANIFEST_PATH, serializeManifest(emptyManifest('AFTEST')));

        await expect(extractServer(connection, store, await planOf(connection))).rejects.toThrow("extracted from PI System 'AFTEST'");
    });
});
