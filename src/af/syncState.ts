import { sanitizeFileName } from './exportFormat';

/**
 * The record of what was extracted from AF: which file holds which analysis
 * template, and what its content was at that moment. File names are
 * sanitised and cannot be turned back into AF names, so the names live here.
 */

/** Workspace-relative location of the manifest. */
export const MANIFEST_PATH = '.piaf/sync.json';

export interface SyncEntry {
    readonly database: string;
    readonly elementTemplate: string;
    readonly analysisTemplate: string;
    /** AF id of the analysis template. */
    readonly id: string;
    /** Hash of the publishable fields as last seen on the server (see `fieldsHash`). */
    readonly baseHash: string;
}

export interface SyncManifest {
    readonly version: 1;
    /** PI System the files were extracted from. Empty until the first extraction. */
    readonly system: string;
    /** Keyed by workspace-relative path with `/` separators. */
    readonly files: Readonly<Record<string, SyncEntry>>;
}

export class ManifestError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'ManifestError';
    }
}

export function emptyManifest(system = ''): SyncManifest {
    return { version: 1, system, files: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True for a manifest key that names a `.piafexp` file inside the workspace
 * folder: relative, `/`-separated, no `.` or `..` segment, no backslash, no
 * drive letter. Refresh writes to these paths, so a crafted manifest must
 * never point outside the folder.
 */
export function isSafeRelativePath(path: string): boolean {
    if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes(':') || path.includes('\0')) {
        return false;
    }

    if (!path.toLowerCase().endsWith('.piafexp')) {
        return false;
    }

    return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** Reads the manifest text. A missing manifest is empty; a damaged one is an error, never silently discarded. */
export function parseManifest(text: string | undefined): SyncManifest {
    if (text === undefined || text.trim() === '') {
        return emptyManifest();
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch (error: unknown) {
        throw new ManifestError(`${MANIFEST_PATH} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!isRecord(parsed) || parsed['version'] !== 1 || !isRecord(parsed['files'])) {
        throw new ManifestError(`${MANIFEST_PATH} is not a version 1 sync manifest.`);
    }

    const files: Record<string, SyncEntry> = {};

    for (const [path, value] of Object.entries(parsed['files'])) {
        if (!isSafeRelativePath(path)) {
            throw new ManifestError(`${MANIFEST_PATH}: entry "${path}" is not a .piafexp path inside the workspace folder.`);
        }

        const field = (key: string): string => {
            const item = isRecord(value) ? value[key] : undefined;

            if (typeof item !== 'string') {
                throw new ManifestError(`${MANIFEST_PATH}: entry "${path}" has no text field "${key}".`);
            }

            return item;
        };

        files[path] = {
            database: field('database'),
            elementTemplate: field('elementTemplate'),
            analysisTemplate: field('analysisTemplate'),
            id: field('id'),
            baseHash: field('baseHash')
        };
    }

    return { version: 1, system: typeof parsed['system'] === 'string' ? parsed['system'] : '', files };
}

/** Stable text: entries sorted by path so the file diffs cleanly under version control. */
export function serializeManifest(manifest: SyncManifest): string {
    const files: Record<string, SyncEntry> = {};

    for (const path of Object.keys(manifest.files).sort()) {
        const entry = manifest.files[path];

        if (entry) {
            files[path] = entry;
        }
    }

    return `${JSON.stringify({ version: 1, system: manifest.system, files }, undefined, 2)}\n`;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The manifest path of an analysis template, if it was extracted before. */
export function findEntryPath(manifest: SyncManifest, database: string, elementTemplate: string, analysisTemplate: string): string | undefined {
    return Object.entries(manifest.files).find(
        ([, entry]) => same(entry.database, database) && same(entry.elementTemplate, elementTemplate) && same(entry.analysisTemplate, analysisTemplate)
    )?.[0];
}

/**
 * `<Database>/<ElementTemplate>/<AnalysisTemplate>.piafexp`, the layout the
 * workspace index reads its context from. Two names that sanitise to the
 * same file get a numeric suffix.
 */
export function analysisFilePath(database: string, elementTemplate: string, analysisTemplate: string, taken: (path: string) => boolean): string {
    const folder = `${sanitizeFileName(database)}/${sanitizeFileName(elementTemplate)}`;
    const base = sanitizeFileName(analysisTemplate);
    let path = `${folder}/${base}.piafexp`;

    for (let suffix = 2; taken(path); suffix += 1) {
        path = `${folder}/${base} (${suffix}).piafexp`;
    }

    return path;
}

export type SyncStatus =
    /** Local and server content are the same. */
    | 'inSync'
    /** Only the local file changed since extraction: a candidate for Publish. */
    | 'localChanged'
    /** Only the server changed since extraction: Refresh updates the file. */
    | 'serverChanged'
    /** Both changed, or they differ and there is no record of a common version. */
    | 'conflict'
    /** On the server, with no local file and no record: Refresh creates the file. */
    | 'newOnServer'
    /** Recorded, but the local file is gone: Refresh writes it again. */
    | 'localMissing'
    /** No such analysis template on the server (deleted, renamed, or never there). */
    | 'missingOnServer';

export interface SyncVersions {
    /** Hash recorded at extraction, if the file is in the manifest. */
    readonly base?: string;
    /** Hash of the local file, if it exists. */
    readonly local?: string;
    /** Hash of the server version, if the analysis template exists. */
    readonly server?: string;
}

/** Three-way comparison of the recorded, local and server content. */
export function classifySync({ base, local, server }: SyncVersions): SyncStatus {
    if (server === undefined) {
        return 'missingOnServer';
    }

    if (local === undefined) {
        return base === undefined ? 'newOnServer' : 'localMissing';
    }

    if (local === server) {
        return 'inSync';
    }

    if (base === undefined) {
        return 'conflict';
    }

    if (local === base) {
        return 'serverChanged';
    }

    return server === base ? 'localChanged' : 'conflict';
}
