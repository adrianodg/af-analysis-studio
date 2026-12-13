import { normalizeAttributePath } from '../semantics/references';
import type { AfConnection } from './afConnection';
import { BridgeError } from './bridgeClient';
import type { AfAttributeInfo } from './protocol';
import { publishTargetFor } from './publish';
import type { SyncManifest } from './syncState';

/**
 * The attributes of an element template as they were last read from PI AF.
 * An analysis template runs against the elements of its element template, so
 * this is what a relative attribute path in an expression can name. The
 * snapshot is kept after the connection ends: completion, hover and the
 * missing-attribute warning keep working offline.
 */

export interface SnapshotKey {
    readonly system: string;
    readonly database: string;
    readonly elementTemplate: string;
}

/**
 * The element template a document belongs to. The PI System is unknown for a
 * file that was not extracted by this extension.
 */
export interface SnapshotTarget {
    readonly system?: string;
    readonly database: string;
    readonly elementTemplate: string;
}

export interface SnapshotAttribute {
    readonly name: string;
    /** Path below the element, `Parent|Child`. */
    readonly path: string;
    readonly description: string;
    readonly type: string;
    readonly uom: string;
    readonly dataReference: string;
    readonly configString: string;
    readonly hasChildren: boolean;
    /** Element template that defines the attribute; empty when the helper did not report it. */
    readonly definedBy: string;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function keyText(key: SnapshotKey): string {
    return [key.system, key.database, key.elementTemplate].map((part) => part.toLowerCase()).join('\u0000');
}

/**
 * The attribute path a single-quoted value or a mapping output names on the
 * analysis' own element, or `undefined` when the value cannot be checked
 * against the element template: it names another element (`\`), uses a
 * substitution parameter (`%Element%`), starts with a relative-path marker
 * (`.`, `|`) or is incomplete.
 */
export function relativeAttributePath(value: string): string | undefined {
    const trimmed = value.trim();

    if (trimmed === '' || trimmed.includes('\\') || /%[^%]+%/.test(trimmed) || trimmed.startsWith('.') || trimmed.startsWith('|')) {
        return undefined;
    }

    const segments = trimmed.split('|').map((segment) => segment.trim());

    return segments.some((segment) => segment === '') ? undefined : segments.join('|');
}

export type AttributeLookup =
    | { readonly status: 'found'; readonly path: string; readonly attribute: SnapshotAttribute }
    | {
        readonly status: 'missing';
        readonly path: string;
        /** The deepest part of the path that does exist; empty when the first segment is unknown. */
        readonly parent: string;
        /** The first segment that does not exist below `parent`. */
        readonly segment: string;
    }
    /** The value is not a plain attribute path of the analysis' own element. */
    | { readonly status: 'unchecked' };

export class AttributeSnapshot {
    private readonly byPath = new Map<string, SnapshotAttribute>();

    public constructor(
        public readonly key: SnapshotKey,
        /** When the attributes were read from the server, as an ISO 8601 timestamp. */
        public readonly loadedAt: string,
        public readonly attributes: readonly SnapshotAttribute[]
    ) {
        for (const attribute of attributes) {
            this.byPath.set(normalizeAttributePath(attribute.path), attribute);
        }
    }

    /** The attribute at a `Parent|Child` path. AF names are case-insensitive. */
    public find(path: string): SnapshotAttribute | undefined {
        return this.byPath.get(normalizeAttributePath(path));
    }

    /** Whether the attribute comes from a base template of this element template. */
    public isInherited(attribute: SnapshotAttribute): boolean {
        return attribute.definedBy !== '' && !same(attribute.definedBy, this.key.elementTemplate);
    }

    /** Looks up what a single-quoted value or a mapping output path names on this element template. */
    public lookup(value: string): AttributeLookup {
        const path = relativeAttributePath(value);

        if (path === undefined) {
            return { status: 'unchecked' };
        }

        const attribute = this.find(path);

        if (attribute) {
            return { status: 'found', path: attribute.path, attribute };
        }

        const segments = path.split('|');
        let parent = '';

        for (const segment of segments) {
            const next = this.find(parent === '' ? segment : `${parent}|${segment}`);

            if (!next) {
                return { status: 'missing', path, parent, segment };
            }

            parent = next.path;
        }

        // Every prefix exists but the whole path does not: cannot happen for a consistent snapshot.
        return { status: 'missing', path, parent: '', segment: path };
    }
}

function toSnapshotAttribute(info: AfAttributeInfo): SnapshotAttribute {
    return {
        name: info.name,
        path: info.path,
        description: info.description,
        type: info.type,
        uom: info.uom,
        dataReference: info.dataReference,
        configString: info.configString,
        hasChildren: info.hasChildren,
        definedBy: info.template
    };
}

/**
 * The element template a workspace file belongs to: from the sync manifest
 * when the file was extracted by this extension (file names are sanitised, so
 * only the manifest has the real AF names), otherwise from its
 * `<Database>/<ElementTemplate>/<AnalysisTemplate>.piafexp` location.
 */
export function snapshotTargetFor(manifest: SyncManifest, relativePath: string): SnapshotTarget | undefined {
    const target = publishTargetFor(manifest, relativePath.replace(/\\/g, '/'));

    if (!target) {
        return undefined;
    }

    return {
        ...(manifest.system === '' ? {} : { system: manifest.system }),
        database: target.database,
        elementTemplate: target.elementTemplate
    };
}

export interface SnapshotRefreshReport {
    readonly refreshed: SnapshotKey[];
    /** Element templates that no longer exist on the server; their snapshots were dropped. */
    readonly removed: SnapshotKey[];
    /** Snapshots that could not be read again and were kept as they were. */
    readonly failed: { readonly key: SnapshotKey; readonly message: string }[];
}

export class SnapshotFormatError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'SnapshotFormatError';
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Snapshots by PI System, database and element template. Holds what was read until it is read again. */
export class AttributeSnapshotCache {
    private readonly snapshots = new Map<string, AttributeSnapshot>();
    private readonly pending = new Map<string, Promise<AttributeSnapshot>>();

    public constructor(private readonly now: () => Date = () => new Date()) {}

    public get size(): number {
        return this.snapshots.size;
    }

    public all(): AttributeSnapshot[] {
        return [...this.snapshots.values()];
    }

    public get(key: SnapshotKey): AttributeSnapshot | undefined {
        return this.snapshots.get(keyText(key));
    }

    /**
     * The snapshot for a document. When the document's PI System is unknown,
     * `preferredSystem` (the connected one) decides; without it, a snapshot is
     * returned only when exactly one PI System has this database and template.
     */
    public find(target: SnapshotTarget, preferredSystem?: string): AttributeSnapshot | undefined {
        if (target.system !== undefined) {
            return this.get({ system: target.system, database: target.database, elementTemplate: target.elementTemplate });
        }

        const candidates = this.all().filter((snapshot) => same(snapshot.key.database, target.database) && same(snapshot.key.elementTemplate, target.elementTemplate));
        const preferred = preferredSystem === undefined ? undefined : candidates.find((snapshot) => same(snapshot.key.system, preferredSystem));

        return preferred ?? (candidates.length === 1 ? candidates[0] : undefined);
    }

    /**
     * Reads the attributes of an element template, its child attributes and
     * those inherited from base templates, and replaces the cached snapshot.
     * When reading fails the previous snapshot stays, except when the server
     * says the element template or database does not exist.
     */
    public load(connection: AfConnection, key: SnapshotKey): Promise<AttributeSnapshot> {
        const text = keyText(key);
        const running = this.pending.get(text);

        if (running) {
            return running;
        }

        const request = this.read(connection, key).finally(() => {
            this.pending.delete(text);
        });

        this.pending.set(text, request);

        return request;
    }

    /** Reads every cached snapshot of a PI System again, plus `additional` ones that are not cached yet. */
    public async refresh(connection: AfConnection, system: string, additional: readonly SnapshotKey[] = []): Promise<SnapshotRefreshReport> {
        const keys = new Map<string, SnapshotKey>();

        for (const key of [...this.all().map((snapshot) => snapshot.key), ...additional]) {
            if (same(key.system, system)) {
                keys.set(keyText(key), key);
            }
        }

        const report: SnapshotRefreshReport = { refreshed: [], removed: [], failed: [] };

        for (const key of keys.values()) {
            const had = this.get(key) !== undefined;

            try {
                await this.load(connection, key);
                report.refreshed.push(key);
            } catch (error: unknown) {
                if (had && this.get(key) === undefined) {
                    report.removed.push(key);
                } else {
                    report.failed.push({ key, message: error instanceof Error ? error.message : String(error) });
                }
            }
        }

        return report;
    }

    /** JSON text of every snapshot, for storage between sessions. */
    public serialize(): string {
        const snapshots = this.all()
            .sort((a, b) => keyText(a.key).localeCompare(keyText(b.key)))
            .map((snapshot) => ({ ...snapshot.key, loadedAt: snapshot.loadedAt, attributes: snapshot.attributes }));

        return `${JSON.stringify({ version: 1, snapshots })}\n`;
    }

    /**
     * Adds the snapshots of a stored text. A snapshot already in the cache is
     * kept: it was read in this session and is newer. Returns how many were added.
     */
    public restore(text: string | undefined): number {
        if (text === undefined || text.trim() === '') {
            return 0;
        }

        let parsed: unknown;

        try {
            parsed = JSON.parse(text);
        } catch (error: unknown) {
            throw new SnapshotFormatError(`The stored attribute snapshots are not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
        }

        if (!isRecord(parsed) || parsed['version'] !== 1 || !Array.isArray(parsed['snapshots'])) {
            throw new SnapshotFormatError('The stored attribute snapshots are not in the version 1 format.');
        }

        // Everything is validated before anything is added.
        const stored = (parsed['snapshots'] as unknown[]).map(readStoredSnapshot);
        let added = 0;

        for (const snapshot of stored) {
            if (!this.snapshots.has(keyText(snapshot.key))) {
                this.snapshots.set(keyText(snapshot.key), snapshot);
                added += 1;
            }
        }

        return added;
    }

    private async read(connection: AfConnection, key: SnapshotKey): Promise<AttributeSnapshot> {
        let attributes: AfAttributeInfo[];

        try {
            attributes = await connection.listAttributes({ database: key.database, elementTemplate: key.elementTemplate, recursive: true });
        } catch (error: unknown) {
            if (error instanceof BridgeError && error.code === 'notFound') {
                this.snapshots.delete(keyText(key));
            }

            throw error;
        }

        const snapshot = new AttributeSnapshot(key, this.now().toISOString(), attributes.map(toSnapshotAttribute));

        this.snapshots.set(keyText(key), snapshot);

        return snapshot;
    }
}

function readStoredSnapshot(value: unknown): AttributeSnapshot {
    if (!isRecord(value) || !Array.isArray(value['attributes'])) {
        throw new SnapshotFormatError('A stored attribute snapshot is not an object with attributes.');
    }

    const text = (source: Record<string, unknown>, field: string, required: boolean): string => {
        const item = source[field];

        if (typeof item === 'string' && (item !== '' || !required)) {
            return item;
        }

        if (!required && (item === undefined || item === null)) {
            return '';
        }

        throw new SnapshotFormatError(`A stored attribute snapshot has no text field "${field}".`);
    };

    const attributes = (value['attributes'] as unknown[]).map((item): SnapshotAttribute => {
        if (!isRecord(item)) {
            throw new SnapshotFormatError('A stored attribute is not an object.');
        }

        return {
            name: text(item, 'name', true),
            path: text(item, 'path', true),
            description: text(item, 'description', false),
            type: text(item, 'type', false),
            uom: text(item, 'uom', false),
            dataReference: text(item, 'dataReference', false),
            configString: text(item, 'configString', false),
            hasChildren: item['hasChildren'] === true,
            definedBy: text(item, 'definedBy', false)
        };
    });

    return new AttributeSnapshot(
        { system: text(value, 'system', true), database: text(value, 'database', true), elementTemplate: text(value, 'elementTemplate', true) },
        text(value, 'loadedAt', false),
        attributes
    );
}
