import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeAfConnection } from '../src/af/afConnection';
import type { BridgeClientOptions } from '../src/af/bridgeClient';
import { FIXTURE_DIR, REPRESENTATIVE } from './helpers';

export interface FakeAttribute {
    name: string;
    description?: string;
    type?: string;
    uom?: string;
    dataReference?: string;
    configString?: string;
    /** AF attribute category names. */
    categories?: string[];
    attributes?: FakeAttribute[];
}

export interface FakeAnalysisTemplate {
    id: string;
    name: string;
    description?: string;
    analysisRule: string;
    configString: string;
    variableMapping: string;
    outputTime?: string;
    timeRule?: string;
    timeRuleConfigString?: string;
}

export interface FakeElementTemplate {
    name: string;
    description?: string;
    baseTemplate?: string;
    attributes?: FakeAttribute[];
    analysisTemplates?: FakeAnalysisTemplate[];
}

export interface FakeElement {
    name: string;
    template?: string;
    description?: string;
    attributes?: FakeAttribute[];
    elements?: FakeElement[];
}

export interface FakeModel {
    protocolVersion?: number;
    systems: { name: string; isDefault: boolean }[];
    user: string;
    databases: Record<string, { description?: string; elements?: FakeElement[]; elementTemplates?: FakeElementTemplate[] }>;
    /** Analysis names whose publish the server rejects. */
    failPublish?: string[];
    /** Analysis names the server stores differently from what it was sent. */
    manglePublish?: string[];
    /** Analysis names on which the helper crashes during a publish, after writing the items before them. */
    crashPublish?: string[];
    /** Method name -> result returned verbatim, to simulate a broken helper. */
    rawResults?: Record<string, unknown>;
}

const GUID_A = '0a1b2c3d-1111-2222-3333-444455556666';
const GUID_B = 'FFEEDDCC-9999-8888-7777-666655554444';

/** The header lines of the representative document, without line breaks. */
export const REPRESENTATIVE_HEADER = REPRESENTATIVE.split('\n').filter((line) => line.startsWith('//'));

/** The expression text of the representative document, as AF would hold it once GUIDs are removed. */
export const REPRESENTATIVE_BODY = REPRESENTATIVE.slice(REPRESENTATIVE.indexOf('<br><br>')).trim();

/** The representative mappings in AF's stored form: GUID noise plus unset entries for unmapped variables. */
export const RAW_VARIABLE_MAPPING = [
    ...REPRESENTATIVE_HEADER.filter((line) => line.includes('||')).map((line) => `${line.slice(3)}{${GUID_A}};`),
    `ST||[${GUID_A}]||[${GUID_B}]||[UNSET];`,
    'END||[GUID]||[GUID]||[UNSET];'
].join('');

/** The representative expression with the GUIDs AF appends to resolved references. */
export const RAW_CONFIG_STRING = REPRESENTATIVE_BODY.replace("'Burner1|GasFlowError', ST", `'Burner1|GasFlowError'{${GUID_B}}, ST`).replace(
    "'Burner2|GasFlowSP'",
    `'Burner2|GasFlowSP'[${GUID_A}]`
);

const leaf = (name: string, extra: Partial<FakeAttribute> = {}): FakeAttribute => ({ name, type: 'Double', dataReference: 'PI Point', ...extra });

export function createModel(): FakeModel {
    const burner = (name: string): FakeAttribute => ({
        name,
        type: 'String',
        categories: ['Combustion'],
        attributes: [leaf('GasFlowError', { uom: 'm3/h' }), leaf('GasFlowSP', { uom: 'm3/h' }), leaf('CombAirFlowSP-PV')]
    });
    const dashboard: FakeAttribute = {
        name: 'CombustionDashboard',
        type: 'String',
        categories: ['CombustionDashboard', 'KPI'],
        attributes: [
            {
                name: 'Daily',
                type: 'String',
                attributes: REPRESENTATIVE_HEADER.filter((line) => line.includes('||')).map((line) => leaf(line.slice(line.lastIndexOf('|') + 1, -1), { uom: '%' }))
            }
        ]
    };
    const furnaceAttributes: FakeAttribute[] = [
        burner('Burner1'),
        burner('Burner2'),
        { name: 'System', type: 'String', attributes: [leaf('CurrentFurnacePhase', { type: 'String' })] },
        dashboard
    ];

    return {
        systems: [
            { name: 'AFSERVER', isDefault: true },
            { name: 'AFTEST', isDefault: false }
        ],
        user: 'PLANT\\engineer',
        databases: {
            Plant: {
                description: 'Example plant',
                elements: [
                    {
                        name: 'Site',
                        elements: [
                            { name: 'Furnace1', template: 'FurnaceTemplate', description: 'First furnace' },
                            { name: 'Furnace2', template: 'FurnaceTemplate' }
                        ]
                    }
                ],
                elementTemplates: [
                    { name: 'BaseEquipment', attributes: [leaf('Status', { type: 'String', dataReference: '', description: 'Operating status', categories: ['Equipment'] })] },
                    {
                        name: 'FurnaceTemplate',
                        description: 'Regenerative furnace',
                        baseTemplate: 'BaseEquipment',
                        attributes: furnaceAttributes,
                        analysisTemplates: [
                            {
                                id: '11111111-aaaa-bbbb-cccc-000000000001',
                                name: 'DailyKPIs',
                                analysisRule: 'PerformanceEquation',
                                configString: RAW_CONFIG_STRING,
                                variableMapping: RAW_VARIABLE_MAPPING,
                                outputTime: '',
                                timeRule: 'Periodic',
                                timeRuleConfigString: 'Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat'
                            },
                            {
                                id: '11111111-aaaa-bbbb-cccc-000000000002',
                                name: 'Ratio: Air/Gas',
                                analysisRule: 'PerformanceEquation',
                                configString: "Ratio := 'Burner1|CombAirFlowSP-PV' / 'Burner1|GasFlowSP';",
                                variableMapping: '',
                                outputTime: '',
                                timeRule: 'Natural',
                                timeRuleConfigString: ''
                            },
                            {
                                id: '11111111-aaaa-bbbb-cccc-000000000003',
                                name: 'MeltingPhases',
                                analysisRule: 'EventFrame',
                                configString: "StartTrigger := 'System|CurrentFurnacePhase' = \"Melting\";",
                                variableMapping: '',
                                timeRule: 'Natural'
                            }
                        ]
                    }
                ]
            }
        }
    };
}

export interface FakeBridge {
    readonly options: BridgeClientOptions;
    readonly log: string[];
    connection(): BridgeAfConnection;
    dispose(): void;
}

/** Writes the model to a temporary file and returns how to start the fake helper on it. */
export function fakeBridge(model: FakeModel = createModel(), requestTimeoutMs = 5000): FakeBridge {
    const directory = mkdtempSync(join(tmpdir(), 'piaf-fake-'));
    const modelPath = join(directory, 'model.json');
    const log: string[] = [];
    const connections: BridgeAfConnection[] = [];

    writeFileSync(modelPath, JSON.stringify(model));

    const options: BridgeClientOptions = {
        command: process.execPath,
        args: [join(FIXTURE_DIR, 'fakeBridge.mjs'), modelPath],
        requestTimeoutMs,
        log: (message) => {
            log.push(message);
        }
    };

    return {
        options,
        log,
        connection() {
            const connection = new BridgeAfConnection(options);

            connections.push(connection);

            return connection;
        },
        dispose() {
            connections.forEach((connection) => {
                connection.dispose();
            });
            rmSync(directory, { recursive: true, force: true });
        }
    };
}
