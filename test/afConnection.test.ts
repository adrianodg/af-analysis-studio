import { afterEach, describe, expect, it } from 'vitest';
import { BridgeClient, BridgeError } from '../src/af/bridgeClient';
import { ProtocolError, parseResponseLine, readResult } from '../src/af/protocol';
import { createModel, fakeBridge } from './afHelpers';
import type { FakeBridge } from './afHelpers';

const bridges: FakeBridge[] = [];
const clients: BridgeClient[] = [];

function start(...args: Parameters<typeof fakeBridge>): FakeBridge {
    const bridge = fakeBridge(...args);

    bridges.push(bridge);

    return bridge;
}

function client(bridge: FakeBridge): BridgeClient {
    const created = new BridgeClient(bridge.options);

    clients.push(created);

    return created;
}

afterEach(() => {
    clients.splice(0).forEach((created) => {
        created.dispose();
    });
    bridges.splice(0).forEach((bridge) => {
        bridge.dispose();
    });
});

describe('helper protocol', () => {
    it('parses result and error lines and ignores anything else', () => {
        expect(parseResponseLine('{"id":4,"result":[1]}')).toEqual({ id: 4, ok: true, result: [1] });
        expect(parseResponseLine(' {"id":5,"error":{"code":"notFound","message":"No such database."}} ')).toEqual({
            id: 5,
            ok: false,
            code: 'notFound',
            message: 'No such database.'
        });
        expect(parseResponseLine('{"id":6,"error":"boom"}')).toMatchObject({ ok: false, code: 'error' });

        for (const junk of ['', 'Connecting to AF...', '{"id":"7","result":1}', '{"result":1}', '{broken', '[1,2]', '{"id":1.5,"result":1}']) {
            expect(parseResponseLine(junk), junk).toBeUndefined();
        }
    });

    it('validates results and fills optional text with empty strings', () => {
        expect(readResult('listElements', [{ name: 'Site', path: 'Site', hasChildren: true, description: null }])).toEqual([
            { name: 'Site', path: 'Site', template: '', description: '', hasChildren: true }
        ]);
        expect(readResult('listAttributes', [{ name: 'GasFlowSP', path: 'Burner1|GasFlowSP', uom: null }])[0]).toMatchObject({ uom: '', hasChildren: false });
    });

    it('rejects results of the wrong shape with the failing field named', () => {
        expect(() => readResult('listDatabases', 'oops')).toThrow(new ProtocolError('listDatabases must be an array.'));
        expect(() => readResult('listDatabases', [{ description: 'no name' }])).toThrow('listDatabases[0].name is missing or empty.');
        expect(() => readResult('listElements', [{ name: 'Site', path: 'Site', hasChildren: 'yes' }])).toThrow('listElements[0].hasChildren must be a boolean.');
        expect(() => readResult('getAnalysisTemplates', [{ name: 'A', elementTemplate: 'T', configString: 5 }])).toThrow('getAnalysisTemplates[0].configString must be a string.');
        expect(() => readResult('publishAnalysisTemplates', [{ name: 'A', elementTemplate: 'T', status: 'maybe' }])).toThrow('unknown value "maybe"');
        expect(() => readResult('connect', { user: 'me' })).toThrow('connect.system is missing or empty.');
    });
});

describe('bridge client', () => {
    it('matches responses to requests and skips output that is not a response', async () => {
        const bridge = start();
        const helper = client(bridge);
        const [garbage, hello] = await Promise.all([helper.request('__garbage'), helper.request('hello')]);

        expect(garbage).toBe('after garbage');
        expect(hello).toMatchObject({ protocolVersion: 1 });
        expect(bridge.log.some((line) => line.includes('Ignored unexpected output: AF SDK banner text'))).toBe(true);
        expect(helper.generation).toBe(1);
    });

    it('reports helper errors with their code', async () => {
        const helper = client(start());

        await expect(helper.request('listDatabases')).rejects.toMatchObject({ name: 'BridgeError', code: 'notConnected' });
        await expect(helper.request('noSuchMethod')).rejects.toMatchObject({ code: 'unknownMethod', message: "Unknown method 'noSuchMethod'." });
    });

    it('fails a request that gets no answer in time, without breaking later requests', async () => {
        const helper = client(start());

        // Start the helper first, so the short limit measures only the request and not process start-up,
        // which can take longer than 150 ms on Windows.
        await expect(helper.request('hello')).resolves.toMatchObject({ bridgeVersion: 'fake' });
        await expect(helper.request('__hang', {}, 150)).rejects.toMatchObject({ code: 'timeout' });
        await expect(helper.request('hello')).resolves.toMatchObject({ bridgeVersion: 'fake' });
        expect(helper.generation).toBe(1);
    });

    it('fails pending requests when the helper dies and starts it again for the next one', async () => {
        const bridge = start();
        const helper = client(bridge);

        await helper.request('__stderr');

        const waiting = helper.request('__hang');
        const crash = helper.request('__crash');

        await expect(crash).rejects.toMatchObject({ code: 'bridgeExited' });
        await expect(waiting).rejects.toThrow('The AF helper stopped (exit code 3). Last output: warning from the helper');
        expect(helper.running).toBe(false);

        await expect(helper.request('hello')).resolves.toMatchObject({ bridgeVersion: 'fake' });
        expect(helper.generation).toBe(2);
    });

    it('reports a helper that cannot be started', async () => {
        const helper = new BridgeClient({ command: '/nonexistent/PiAfBridge.exe' });

        clients.push(helper);

        await expect(helper.request('hello')).rejects.toMatchObject({ code: 'spawnFailed' });
        await expect(helper.request('hello')).rejects.toBeInstanceOf(BridgeError);
    });

    it('rejects requests after dispose', async () => {
        const helper = client(start());

        await helper.request('hello');
        helper.dispose();

        await expect(helper.request('hello')).rejects.toMatchObject({ code: 'disposed' });
    });
});

describe('AF connection over the helper', () => {
    it('connects to the default system and browses databases, elements and templates', async () => {
        const af = start().connection();

        expect(await af.listSystems()).toEqual([
            { name: 'AFSERVER', isDefault: true },
            { name: 'AFTEST', isDefault: false }
        ]);
        expect(await af.connect()).toEqual({ system: 'AFSERVER', user: 'PLANT\\engineer' });
        expect(await af.listDatabases()).toEqual([{ name: 'Plant', description: 'Example plant' }]);
        expect(await af.listElements('Plant')).toEqual([{ name: 'Site', path: 'Site', template: '', description: '', hasChildren: true }]);
        expect((await af.listElements('Plant', 'Site')).map((element) => [element.path, element.template, element.hasChildren])).toEqual([
            ['Site\\Furnace1', 'FurnaceTemplate', false],
            ['Site\\Furnace2', 'FurnaceTemplate', false]
        ]);
        expect(await af.listElementTemplates('Plant')).toEqual([
            { name: 'BaseEquipment', description: '', baseTemplate: '', analysisTemplateCount: 0 },
            { name: 'FurnaceTemplate', description: 'Regenerative furnace', baseTemplate: 'BaseEquipment', analysisTemplateCount: 3 }
        ]);
    });

    it('lists attributes lazily, recursively, and with inherited template attributes', async () => {
        const af = start().connection();

        await af.connect('aftest');

        const top = await af.listAttributes({ database: 'Plant', elementTemplate: 'FurnaceTemplate' });

        expect(top.map((attribute) => [attribute.path, attribute.hasChildren])).toEqual([
            ['Status', false],
            ['Burner1', true],
            ['Burner2', true],
            ['System', true],
            ['CombustionDashboard', true]
        ]);
        expect(await af.listAttributes({ database: 'Plant', elementPath: 'Site\\Furnace1', parentAttribute: 'Burner1' })).toMatchObject([
            { name: 'GasFlowError', path: 'Burner1|GasFlowError', uom: 'm3/h', dataReference: 'PI Point' },
            { path: 'Burner1|GasFlowSP' },
            { path: 'Burner1|CombAirFlowSP-PV' }
        ]);

        const all = await af.listAttributes({ database: 'Plant', elementTemplate: 'FurnaceTemplate', recursive: true });

        expect(all.map((attribute) => attribute.path)).toContain('CombustionDashboard|Daily|TimeMelting');
        expect(all).toHaveLength(20);
        // Each attribute names the template that defines it; child attributes share their parent's.
        expect(Object.fromEntries(all.filter((attribute) => ['Status', 'Burner1', 'Burner1|GasFlowSP'].includes(attribute.path)).map((attribute) => [attribute.path, attribute.template]))).toEqual({
            Status: 'BaseEquipment',
            Burner1: 'FurnaceTemplate',
            'Burner1|GasFlowSP': 'FurnaceTemplate'
        });
        expect((await af.listAttributes({ database: 'Plant', elementTemplate: 'FurnaceTemplate', parentAttribute: 'Burner1' }))[0]?.template).toBe('FurnaceTemplate');
    });

    it('returns analysis templates as stored, for every rule plug-in', async () => {
        const af = start().connection();

        await af.connect();

        const all = await af.getAnalysisTemplates('Plant', 'FurnaceTemplate');

        expect(all.map((template) => [template.name, template.analysisRule])).toEqual([
            ['DailyKPIs', 'PerformanceEquation'],
            ['Ratio: Air/Gas', 'PerformanceEquation'],
            ['MeltingPhases', 'EventFrame']
        ]);
        expect((await af.getAnalysisTemplates('Plant', 'furnacetemplate', ['dailykpis']))[0]).toMatchObject({
            elementTemplate: 'FurnaceTemplate',
            timeRule: 'Periodic',
            timeRuleConfigString: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat'
        });
        await expect(af.getAnalysisTemplates('Plant', 'Missing')).rejects.toMatchObject({ code: 'notFound' });
    });

    it('needs a connection first and reconnects by itself after the helper restarts', async () => {
        const bridge = start();
        const af = bridge.connection();

        await expect(af.listDatabases()).rejects.toMatchObject({ code: 'notConnected' });
        await af.connect('AFTEST');

        // Kill the connection's own helper process.
        await expect((af as unknown as { client: BridgeClient }).client.request('__crash')).rejects.toMatchObject({ code: 'bridgeExited' });
        expect(await af.listDatabases()).toEqual([{ name: 'Plant', description: 'Example plant' }]);
    });

    it('refuses a helper built for another protocol version', async () => {
        const af = start({ ...createModel(), protocolVersion: 2 }).connection();

        await expect(af.connect()).rejects.toMatchObject({ code: 'protocolMismatch' });
    });

    it('rejects malformed helper output instead of passing it on', async () => {
        const af = start({ ...createModel(), rawResults: { listDatabases: [{ description: 'nameless' }], listElements: { not: 'an array' } } }).connection();

        await af.connect();
        await expect(af.listDatabases()).rejects.toBeInstanceOf(ProtocolError);
        await expect(af.listElements('Plant')).rejects.toThrow('listElements must be an array.');
    });
});
