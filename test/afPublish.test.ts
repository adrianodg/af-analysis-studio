import { afterEach, describe, expect, it } from 'vitest';
import type { AfConnection } from '../src/af/afConnection';
import { renderAnalysisDocument } from '../src/af/exportFormat';
import { executePublish, planPublish, publishTargetFor, recordPublished, restoreServerVersions } from '../src/af/publish';
import type { LocalAnalysisFile, PublishTarget } from '../src/af/publish';
import { fieldsHash, fieldsOfDocument, fieldsOfRaw } from '../src/af/publishPayload';
import { emptyManifest } from '../src/af/syncState';
import type { SyncManifest } from '../src/af/syncState';
import { createModel, fakeBridge } from './afHelpers';
import type { FakeBridge, FakeModel } from './afHelpers';
import { REPRESENTATIVE } from './helpers';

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

const DAILY = 'Plant/FurnaceTemplate/DailyKPIs.piafexp';
const BASE_HASH = fieldsHash(fieldsOfDocument(REPRESENTATIVE));
const EDITED = REPRESENTATIVE.replace('* 0.01', '* 0.05').replace('TimeRule: Periodic', 'TimeRule: Natural');

const target = (overrides: Partial<PublishTarget> = {}): PublishTarget => ({
    path: DAILY,
    database: 'Plant',
    elementTemplate: 'FurnaceTemplate',
    analysisTemplate: 'DailyKPIs',
    baseHash: BASE_HASH,
    ...overrides
});

const file = (text: string, overrides: Partial<PublishTarget> = {}, errorCount = 0): LocalAnalysisFile => ({ target: target(overrides), text, errorCount });

async function serverDaily(connection: AfConnection) {
    const [template] = await connection.getAnalysisTemplates('Plant', 'FurnaceTemplate', ['DailyKPIs']);

    return template!;
}

describe('publish target', () => {
    const manifest: SyncManifest = {
        version: 1,
        system: 'AFSERVER',
        files: { 'Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp': { database: 'Plant', elementTemplate: 'FurnaceTemplate', analysisTemplate: 'Ratio: Air/Gas', id: '2', baseHash: 'h' } }
    };

    it('uses the recorded AF names, which the sanitised file name cannot give back', () => {
        expect(publishTargetFor(manifest, 'Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp')).toEqual({
            path: 'Plant/FurnaceTemplate/Ratio_ Air_Gas.piafexp',
            database: 'Plant',
            elementTemplate: 'FurnaceTemplate',
            analysisTemplate: 'Ratio: Air/Gas',
            baseHash: 'h'
        });
    });

    it('falls back to the folder layout for a file the manifest does not know, and gives up without one', () => {
        expect(publishTargetFor(manifest, DAILY)).toEqual({ path: DAILY, database: 'Plant', elementTemplate: 'FurnaceTemplate', analysisTemplate: 'DailyKPIs' });
        expect(publishTargetFor(manifest, 'FurnaceTemplate/DailyKPIs.piafexp')).toBeUndefined();
        expect(publishTargetFor(manifest, 'DailyKPIs.piafexp')).toBeUndefined();
    });
});

describe('publish plan', () => {
    it('finds nothing to publish for an untouched file, whatever its line endings', async () => {
        const [plan] = await planPublish(await connect(), [file(REPRESENTATIVE.replace(/\n/g, '\r\n'))]);

        expect(plan).toMatchObject({ state: 'unchanged', changed: [] });
    });

    it('marks a locally edited file ready and names the changed fields', async () => {
        const connection = await connect();
        const [plan] = await planPublish(connection, [file(EDITED)]);

        expect(plan).toMatchObject({ state: 'ready', changed: ['configString', 'timeRule'], reason: 'Changed: expression, time rule.' });
        expect(plan?.serverDocument).toBe(renderAnalysisDocument(await serverDaily(connection)));
    });

    it('reports a conflict when the server moved on, or when there is no record of the starting version', async () => {
        const model = createModel();

        model.databases['Plant']!.elementTemplates![1]!.analysisTemplates![0]!.timeRuleConfigString = 'Frequency=300';

        const connection = await connect(model);
        const [moved, untracked, untouched] = await planPublish(connection, [
            file(EDITED),
            file(EDITED, { baseHash: undefined as never }),
            file(REPRESENTATIVE)
        ]);

        expect(moved).toMatchObject({ state: 'conflict', reason: 'The server version changed after this file was extracted.' });
        expect(untracked?.state).toBe('conflict');
        expect(untracked?.reason).toContain('not extracted by the extension');
        expect(untouched).toMatchObject({ state: 'unchanged', changed: ['timeRuleConfigString'] });
        expect(untouched?.reason).toContain('Run Refresh from Server');
    });

    it('blocks files that cannot be published and says why', async () => {
        const connection = await connect();
        const plans = await planPublish(connection, [
            file(EDITED, {}, 2),
            file(EDITED, { analysisTemplate: 'NewAnalysis' }),
            file(EDITED, { analysisTemplate: 'MeltingPhases' }),
            file(EDITED, { elementTemplate: 'Missing' }),
            file('// AnalysisOutputTime:\n// TimeRule: Natural\n')
        ]);

        expect(plans.map((plan) => plan.state)).toEqual(['blocked', 'blocked', 'blocked', 'blocked', 'blocked']);
        expect(plans.map((plan) => plan.reason)).toEqual([
            'The file has 2 errors. Fix them before publishing.',
            "Element template 'FurnaceTemplate' has no analysis template named 'NewAnalysis'. Publish only updates existing analysis templates.",
            "'MeltingPhases' is a EventFrame analysis, not a PerformanceEquation analysis.",
            "Element template 'Missing' was not found.",
            'The file has no expression.'
        ]);
    });
});

describe('publish', () => {
    it('writes the local fields, verifies them on the server and records the new common version', async () => {
        const connection = await connect();
        const plan = await planPublish(connection, [file(EDITED)]);
        const outcomes = await executePublish(connection, plan, false);

        expect(outcomes).toMatchObject([{ status: 'published', message: 'Published and verified.', verifiedHash: fieldsHash(fieldsOfDocument(EDITED)) }]);

        const stored = await serverDaily(connection);

        expect(stored.configString).toBe(fieldsOfDocument(EDITED).configString);
        expect(stored.variableMapping).toBe(fieldsOfDocument(REPRESENTATIVE).variableMapping);
        expect(stored.timeRule).toBe('Natural');
        expect(fieldsOfRaw(stored)).toEqual(fieldsOfDocument(EDITED));

        const manifest = recordPublished(emptyManifest(), 'AFSERVER', outcomes);

        expect(manifest.system).toBe('AFSERVER');
        expect(manifest.files[DAILY]).toEqual({
            database: 'Plant',
            elementTemplate: 'FurnaceTemplate',
            analysisTemplate: 'DailyKPIs',
            id: '11111111-aaaa-bbbb-cccc-000000000001',
            baseHash: fieldsHash(fieldsOfDocument(EDITED))
        });
        expect((await planPublish(connection, [file(EDITED, { baseHash: manifest.files[DAILY]!.baseHash })]))[0]?.state).toBe('unchanged');
    });

    it('changes nothing on a dry run', async () => {
        const connection = await connect();
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED)]), true);

        expect(outcomes).toMatchObject([{ status: 'dryRun', message: 'Validated without checking in.' }]);
        expect(outcomes[0]?.verifiedHash).toBeUndefined();
        expect(await serverDaily(connection)).toEqual(before);
        expect(recordPublished(emptyManifest('AFSERVER'), 'AFSERVER', outcomes).files).toEqual({});
    });

    it('never sends unchanged or blocked files', async () => {
        const connection = await connect();
        const plan = await planPublish(connection, [file(REPRESENTATIVE), file(EDITED, { analysisTemplate: 'NewAnalysis' })]);
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, plan, false);

        expect(outcomes.map((outcome) => outcome.status)).toEqual(['failed', 'failed']);
        expect(outcomes[0]?.message).toBe('The file matches the server version.');
        expect(await serverDaily(connection)).toEqual(before);
    });

    it('refuses to write when the server changed after the plan was made', async () => {
        const connection = await connect();
        const plan = await planPublish(connection, [file(EDITED)]);
        const other = { ...fieldsOfDocument(REPRESENTATIVE), timeRuleConfigString: 'Frequency=60' };

        await connection.publishAnalysisTemplates('Plant', [{ elementTemplate: 'FurnaceTemplate', name: 'DailyKPIs', ...other }], false);

        const outcomes = await executePublish(connection, plan, false);

        expect(outcomes[0]?.status).toBe('failed');
        expect(outcomes[0]?.message).toContain('changed while the publish was being reviewed');
        expect((await serverDaily(connection)).timeRuleConfigString).toBe('Frequency=60');
        expect((await serverDaily(connection)).timeRule).toBe('Periodic');
    });

    it('reports a server rejection without touching the manifest', async () => {
        const connection = await connect({ ...createModel(), failPublish: ['DailyKPIs'] });
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED)]), false);

        expect(outcomes).toMatchObject([{ status: 'failed', message: 'The AF server rejected the change.' }]);
        expect(recordPublished(emptyManifest('AFSERVER'), 'AFSERVER', outcomes).files).toEqual({});
    });

    it('detects a server that stored something else, and restores the exact previous values', async () => {
        const connection = await connect({ ...createModel(), manglePublish: ['DailyKPIs'] });
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED)]), false);

        expect(outcomes).toMatchObject([{ status: 'mismatch', message: 'Checked in, but the server stored a different expression than was sent.' }]);
        expect(outcomes[0]?.before).toEqual(before);
        expect(recordPublished(emptyManifest('AFSERVER'), 'AFSERVER', outcomes).files).toEqual({});
        expect(await serverDaily(connection)).not.toEqual(before);

        // The fake keeps mangling this template, so the restore is also reported as not exact.
        const stillMangled = await restoreServerVersions(connection, outcomes);

        expect(stillMangled).toMatchObject([{ status: 'mismatch' }]);
    });

    const RATIO = "Ratio := 2 * 'Burner1|CombAirFlowSP-PV' / 'Burner1|GasFlowSP';";
    const ratioFile = (): LocalAnalysisFile => file(`// TimeRule: Natural\n${RATIO}`, { path: 'Plant/FurnaceTemplate/Ratio.piafexp', analysisTemplate: 'Ratio: Air/Gas' });

    it('reads the server back when the helper crashes, and tells written templates from unwritten ones', async () => {
        const connection = await connect({ ...createModel(), crashPublish: ['Ratio: Air/Gas'] });
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED), ratioFile()]), false);

        expect(outcomes).toMatchObject([{ status: 'published', before, verifiedHash: fieldsHash(fieldsOfDocument(EDITED)) }, { status: 'failed' }]);
        expect(outcomes[0]?.message).toContain('the helper did not confirm it');
        expect(outcomes[1]?.message).toContain('nothing was written');
        expect(fieldsOfRaw(await serverDaily(connection))).toEqual(fieldsOfDocument(EDITED));
        expect(Object.keys(recordPublished(emptyManifest('AFSERVER'), 'AFSERVER', outcomes).files)).toEqual([DAILY]);
    });

    it('offers the previous version when the helper crashes after the server stored something else', async () => {
        const connection = await connect({ ...createModel(), manglePublish: ['DailyKPIs'], crashPublish: ['Ratio: Air/Gas'] });
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED), ratioFile()]), false);

        expect(outcomes).toMatchObject([{ status: 'mismatch', before }, { status: 'failed' }]);
    });

    it('does not claim a failure when the helper gives no answer and the server cannot be read', async () => {
        const connection = await connect();
        const plan = await planPublish(connection, [file(EDITED)]);
        const before = await serverDaily(connection);

        connection.publishAnalysisTemplates = () => {
            connection.dispose();

            return Promise.reject(new Error('The AF helper stopped.'));
        };

        const outcomes = await executePublish(connection, plan, false);

        expect(outcomes).toMatchObject([{ status: 'unverified', before }]);
        expect(outcomes[0]?.message).toContain('may or may not have been written');
        expect(recordPublished(emptyManifest('AFSERVER'), 'AFSERVER', outcomes).files).toEqual({});
    });

    it('restores the stored values, GUIDs included, when the server accepts them', async () => {
        const connection = await connect();
        const before = await serverDaily(connection);
        const outcomes = await executePublish(connection, await planPublish(connection, [file(EDITED)]), false);

        expect(await serverDaily(connection)).not.toEqual(before);

        const restored = await restoreServerVersions(connection, outcomes);

        expect(restored).toMatchObject([{ status: 'published', message: 'The server version from before the publish was restored.' }]);
        expect(await serverDaily(connection)).toEqual(before);
    });
});
