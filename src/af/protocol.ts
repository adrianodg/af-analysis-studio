/**
 * Wire protocol between the extension and the AF helper process (`bridge/`).
 *
 * One request per line on the helper's stdin, one response per line on its
 * stdout. These types are the authoritative schema: the helper is a separate
 * program, so every response is validated here before it is used.
 */

export const PROTOCOL_VERSION = 1;

/** Name of the AF analysis rule plug-in whose templates are expressions. */
export const PERFORMANCE_EQUATION = 'PerformanceEquation';

export interface HelloResult {
    readonly bridgeVersion: string;
    readonly protocolVersion: number;
    readonly afSdkVersion: string;
}

export interface AfSystemInfo {
    readonly name: string;
    readonly isDefault: boolean;
}

export interface ConnectResult {
    readonly system: string;
    readonly user: string;
}

export interface AfDatabaseInfo {
    readonly name: string;
    readonly description: string;
}

export interface AfElementInfo {
    readonly name: string;
    /** Path below the database, `Root\Child\Leaf`. */
    readonly path: string;
    /** Element template name, or empty. */
    readonly template: string;
    readonly description: string;
    readonly hasChildren: boolean;
}

export interface AfAttributeInfo {
    readonly name: string;
    /** Path below the owning element or template, `Parent|Child`. */
    readonly path: string;
    readonly description: string;
    /** Value type name such as `Double` or `String`. */
    readonly type: string;
    /** Default unit of measure abbreviation, or empty. */
    readonly uom: string;
    /** Data reference plug-in name such as `PI Point`, or empty. */
    readonly dataReference: string;
    readonly configString: string;
    readonly hasChildren: boolean;
    /**
     * Element template that defines the attribute: for a template listing, the
     * template or base template it comes from. Empty when the attribute has no
     * template, or when the helper does not report it.
     */
    readonly template: string;
    /**
     * Names of the AF attribute categories the attribute (or attribute
     * template) belongs to, in the order AF lists them. Empty when it has
     * none, or when the helper does not report them.
     */
    readonly categories: readonly string[];
}

export interface AfElementTemplateInfo {
    readonly name: string;
    readonly description: string;
    readonly baseTemplate: string;
    readonly analysisTemplateCount: number;
}

/** An analysis template exactly as AF stores it, GUIDs included. */
export interface RawAnalysisTemplate {
    readonly id: string;
    readonly elementTemplate: string;
    readonly name: string;
    readonly description: string;
    /** Analysis rule plug-in name. */
    readonly analysisRule: string;
    readonly configString: string;
    readonly variableMapping: string;
    readonly outputTime: string;
    /** Time rule plug-in name, for example `Periodic`. */
    readonly timeRule: string;
    readonly timeRuleConfigString: string;
}

/** The fields Publish writes to one existing analysis template. */
export interface PublishItem {
    readonly elementTemplate: string;
    readonly name: string;
    readonly configString: string;
    readonly variableMapping: string;
    readonly outputTime: string;
    readonly timeRule: string;
    readonly timeRuleConfigString: string;
}

export type PublishStatus = 'published' | 'dryRun' | 'failed';

export interface PublishItemResult {
    readonly elementTemplate: string;
    readonly name: string;
    readonly status: PublishStatus;
    readonly message: string;
}

export interface ListElementsParams {
    readonly database: string;
    /** Path below the database; omitted for the root elements. */
    readonly parentPath?: string;
}

/** Exactly one of `elementPath` and `elementTemplate` names the owner. */
export interface ListAttributesParams {
    readonly database: string;
    readonly elementPath?: string;
    readonly elementTemplate?: string;
    /** `Parent|Child` path of the attribute whose children are listed. */
    readonly parentAttribute?: string;
    /** Return every descendant, not only the direct children. */
    readonly recursive?: boolean;
}

export interface GetAnalysisTemplatesParams {
    readonly database: string;
    readonly elementTemplate: string;
    /** Omitted: every analysis template of the element template. */
    readonly names?: readonly string[];
}

export interface PublishParams {
    readonly database: string;
    /** Write and read back, then undo the check-out instead of checking in. */
    readonly dryRun: boolean;
    readonly items: readonly PublishItem[];
}

export interface AfMethodMap {
    readonly hello: { readonly params: Record<string, never>; readonly result: HelloResult };
    readonly listSystems: { readonly params: Record<string, never>; readonly result: AfSystemInfo[] };
    readonly connect: { readonly params: { readonly system?: string }; readonly result: ConnectResult };
    readonly listDatabases: { readonly params: Record<string, never>; readonly result: AfDatabaseInfo[] };
    readonly listElements: { readonly params: ListElementsParams; readonly result: AfElementInfo[] };
    readonly listAttributes: { readonly params: ListAttributesParams; readonly result: AfAttributeInfo[] };
    readonly listElementTemplates: { readonly params: { readonly database: string }; readonly result: AfElementTemplateInfo[] };
    readonly getAnalysisTemplates: { readonly params: GetAnalysisTemplatesParams; readonly result: RawAnalysisTemplate[] };
    readonly publishAnalysisTemplates: { readonly params: PublishParams; readonly result: PublishItemResult[] };
}

export type AfMethod = keyof AfMethodMap;

/** The helper answered with something that does not match the protocol. */
export class ProtocolError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'ProtocolError';
    }
}

export type ResponseLine =
    | { readonly id: number; readonly ok: true; readonly result: unknown }
    | { readonly id: number; readonly ok: false; readonly code: string; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses one stdout line. Returns `undefined` for anything that is not a
 * response (blank lines, stray log text), so the caller can log and skip it.
 */
export function parseResponseLine(line: string): ResponseLine | undefined {
    const text = line.trim();

    if (!text.startsWith('{')) {
        return undefined;
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch {
        return undefined;
    }

    if (!isRecord(parsed) || typeof parsed['id'] !== 'number' || !Number.isInteger(parsed['id'])) {
        return undefined;
    }

    const id = parsed['id'];
    const error = parsed['error'];

    if (error !== undefined && error !== null) {
        const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : 'error';
        const message = isRecord(error) && typeof error['message'] === 'string' ? error['message'] : 'The helper reported an error without a message.';

        return { id, ok: false, code, message };
    }

    return { id, ok: true, result: parsed['result'] };
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
    if (!isRecord(value)) {
        throw new ProtocolError(`${what} must be an object.`);
    }

    return value;
}

/** Text field: a missing or null value is empty, anything but a string is an error. */
function text(source: Record<string, unknown>, key: string, what: string): string {
    const value = source[key];

    if (value === undefined || value === null) {
        return '';
    }

    if (typeof value !== 'string') {
        throw new ProtocolError(`${what}.${key} must be a string.`);
    }

    return value;
}

function requiredText(source: Record<string, unknown>, key: string, what: string): string {
    const value = text(source, key, what);

    if (value === '') {
        throw new ProtocolError(`${what}.${key} is missing or empty.`);
    }

    return value;
}

function flag(source: Record<string, unknown>, key: string, what: string): boolean {
    const value = source[key];

    if (value === undefined || value === null) {
        return false;
    }

    if (typeof value !== 'boolean') {
        throw new ProtocolError(`${what}.${key} must be a boolean.`);
    }

    return value;
}

function count(source: Record<string, unknown>, key: string, what: string): number {
    const value = source[key];

    if (value === undefined || value === null) {
        return 0;
    }

    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ProtocolError(`${what}.${key} must be a number.`);
    }

    return value;
}

/** List of strings: a missing or null value is empty, anything but an array of strings is an error. */
function textList(source: Record<string, unknown>, key: string, what: string): string[] {
    const value = source[key];

    if (value === undefined || value === null) {
        return [];
    }

    if (!Array.isArray(value) || !(value as unknown[]).every((item) => typeof item === 'string')) {
        throw new ProtocolError(`${what}.${key} must be an array of strings.`);
    }

    return [...(value as string[])];
}

function list<T>(value: unknown, what: string, read: (item: Record<string, unknown>, what: string) => T): T[] {
    if (!Array.isArray(value)) {
        throw new ProtocolError(`${what} must be an array.`);
    }

    return (value as unknown[]).map((item, index) => {
        const itemName = `${what}[${index}]`;

        return read(asRecord(item, itemName), itemName);
    });
}

function readHello(value: unknown): HelloResult {
    const source = asRecord(value, 'hello');

    return {
        bridgeVersion: text(source, 'bridgeVersion', 'hello'),
        protocolVersion: count(source, 'protocolVersion', 'hello'),
        afSdkVersion: text(source, 'afSdkVersion', 'hello')
    };
}

function readConnect(value: unknown): ConnectResult {
    const source = asRecord(value, 'connect');

    return { system: requiredText(source, 'system', 'connect'), user: text(source, 'user', 'connect') };
}

function readAnalysisTemplate(source: Record<string, unknown>, what: string): RawAnalysisTemplate {
    return {
        id: text(source, 'id', what),
        elementTemplate: requiredText(source, 'elementTemplate', what),
        name: requiredText(source, 'name', what),
        description: text(source, 'description', what),
        analysisRule: text(source, 'analysisRule', what),
        configString: text(source, 'configString', what),
        variableMapping: text(source, 'variableMapping', what),
        outputTime: text(source, 'outputTime', what),
        timeRule: text(source, 'timeRule', what),
        timeRuleConfigString: text(source, 'timeRuleConfigString', what)
    };
}

function readPublishResult(source: Record<string, unknown>, what: string): PublishItemResult {
    const status = text(source, 'status', what);

    if (status !== 'published' && status !== 'dryRun' && status !== 'failed') {
        throw new ProtocolError(`${what}.status has the unknown value "${status}".`);
    }

    return {
        elementTemplate: requiredText(source, 'elementTemplate', what),
        name: requiredText(source, 'name', what),
        status,
        message: text(source, 'message', what)
    };
}

const RESULT_READERS: { readonly [M in AfMethod]: (value: unknown) => AfMethodMap[M]['result'] } = {
    hello: readHello,
    listSystems: (value) =>
        list(value, 'listSystems', (item, what) => ({ name: requiredText(item, 'name', what), isDefault: flag(item, 'isDefault', what) })),
    connect: readConnect,
    listDatabases: (value) =>
        list(value, 'listDatabases', (item, what) => ({ name: requiredText(item, 'name', what), description: text(item, 'description', what) })),
    listElements: (value) =>
        list(value, 'listElements', (item, what) => ({
            name: requiredText(item, 'name', what),
            path: requiredText(item, 'path', what),
            template: text(item, 'template', what),
            description: text(item, 'description', what),
            hasChildren: flag(item, 'hasChildren', what)
        })),
    listAttributes: (value) =>
        list(value, 'listAttributes', (item, what) => ({
            name: requiredText(item, 'name', what),
            path: requiredText(item, 'path', what),
            description: text(item, 'description', what),
            type: text(item, 'type', what),
            uom: text(item, 'uom', what),
            dataReference: text(item, 'dataReference', what),
            configString: text(item, 'configString', what),
            hasChildren: flag(item, 'hasChildren', what),
            template: text(item, 'template', what),
            categories: textList(item, 'categories', what)
        })),
    listElementTemplates: (value) =>
        list(value, 'listElementTemplates', (item, what) => ({
            name: requiredText(item, 'name', what),
            description: text(item, 'description', what),
            baseTemplate: text(item, 'baseTemplate', what),
            analysisTemplateCount: count(item, 'analysisTemplateCount', what)
        })),
    getAnalysisTemplates: (value) => list(value, 'getAnalysisTemplates', readAnalysisTemplate),
    publishAnalysisTemplates: (value) => list(value, 'publishAnalysisTemplates', readPublishResult)
};

/** Validates the `result` of a response. Throws `ProtocolError` when it does not match. */
export function readResult<M extends AfMethod>(method: M, value: unknown): AfMethodMap[M]['result'] {
    return RESULT_READERS[method](value);
}
