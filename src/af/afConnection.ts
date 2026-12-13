import { BridgeClient, BridgeError } from './bridgeClient';
import type { BridgeClientOptions } from './bridgeClient';
import { PROTOCOL_VERSION, readResult } from './protocol';
import type {
    AfAttributeInfo,
    AfDatabaseInfo,
    AfElementInfo,
    AfElementTemplateInfo,
    AfMethod,
    AfMethodMap,
    AfSystemInfo,
    ConnectResult,
    HelloResult,
    ListAttributesParams,
    PublishItem,
    PublishItemResult,
    RawAnalysisTemplate
} from './protocol';

/** Everything the extension asks of a PI AF server. Implemented by the helper process, or by a fake in tests. */
export interface AfConnection {
    hello(): Promise<HelloResult>;
    listSystems(): Promise<AfSystemInfo[]>;
    /** Connects to the named PI System, or to the machine's default one. */
    connect(system?: string): Promise<ConnectResult>;
    listDatabases(): Promise<AfDatabaseInfo[]>;
    listElements(database: string, parentPath?: string): Promise<AfElementInfo[]>;
    listAttributes(params: ListAttributesParams): Promise<AfAttributeInfo[]>;
    listElementTemplates(database: string): Promise<AfElementTemplateInfo[]>;
    getAnalysisTemplates(database: string, elementTemplate: string, names?: readonly string[]): Promise<RawAnalysisTemplate[]>;
    publishAnalysisTemplates(database: string, items: readonly PublishItem[], dryRun: boolean): Promise<PublishItemResult[]>;
    dispose(): void;
}

/** Publishing waits for AF check-ins; give it longer than a browse request. */
const PUBLISH_TIMEOUT_MS = 300_000;

export class BridgeAfConnection implements AfConnection {
    private readonly client: BridgeClient;
    /** The system of the last successful `connect`, and the helper start it belongs to. */
    private session: { readonly system: string; readonly generation: number } | undefined;
    private checkedGeneration = 0;

    public constructor(options: BridgeClientOptions) {
        this.client = new BridgeClient(options);
    }

    public async hello(): Promise<HelloResult> {
        return this.call('hello', {});
    }

    public async listSystems(): Promise<AfSystemInfo[]> {
        await this.ensureCompatible();

        return this.call('listSystems', {});
    }

    public async connect(system?: string): Promise<ConnectResult> {
        await this.ensureCompatible();

        const result = await this.call('connect', system === undefined ? {} : { system });

        this.session = { system: result.system, generation: this.client.generation };

        return result;
    }

    public listDatabases(): Promise<AfDatabaseInfo[]> {
        return this.connected('listDatabases', {});
    }

    public listElements(database: string, parentPath?: string): Promise<AfElementInfo[]> {
        return this.connected('listElements', parentPath === undefined || parentPath === '' ? { database } : { database, parentPath });
    }

    public listAttributes(params: ListAttributesParams): Promise<AfAttributeInfo[]> {
        return this.connected('listAttributes', params);
    }

    public listElementTemplates(database: string): Promise<AfElementTemplateInfo[]> {
        return this.connected('listElementTemplates', { database });
    }

    public getAnalysisTemplates(database: string, elementTemplate: string, names?: readonly string[]): Promise<RawAnalysisTemplate[]> {
        return this.connected('getAnalysisTemplates', names === undefined ? { database, elementTemplate } : { database, elementTemplate, names });
    }

    public publishAnalysisTemplates(database: string, items: readonly PublishItem[], dryRun: boolean): Promise<PublishItemResult[]> {
        return this.connected('publishAnalysisTemplates', { database, dryRun, items }, PUBLISH_TIMEOUT_MS);
    }

    public dispose(): void {
        this.client.dispose();
    }

    private async call<M extends AfMethod>(method: M, params: AfMethodMap[M]['params'], timeoutMs?: number): Promise<AfMethodMap[M]['result']> {
        return readResult(method, await this.client.request(method, params, timeoutMs));
    }

    /** Refuses a helper built for another protocol version, once per helper start. */
    private async ensureCompatible(): Promise<void> {
        if (this.client.running && this.checkedGeneration === this.client.generation) {
            return;
        }

        const hello = await this.hello();

        if (hello.protocolVersion !== PROTOCOL_VERSION) {
            throw new BridgeError(
                'protocolMismatch',
                `The AF helper speaks protocol ${hello.protocolVersion} but this extension needs ${PROTOCOL_VERSION}. Rebuild the helper.`
            );
        }

        this.checkedGeneration = this.client.generation;
    }

    /**
     * A request that needs the AF connection. The connection lives in the
     * helper, so after a helper restart it is re-established first.
     */
    private async connected<M extends AfMethod>(method: M, params: AfMethodMap[M]['params'], timeoutMs?: number): Promise<AfMethodMap[M]['result']> {
        const session = this.session;

        if (!session) {
            throw new BridgeError('notConnected', 'Not connected to a PI AF server.');
        }

        if (!this.client.running || session.generation !== this.client.generation) {
            await this.connect(session.system);
        }

        return this.call(method, params, timeoutMs);
    }
}
