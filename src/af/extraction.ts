import type { AfConnection } from './afConnection';
import { ExportError, isPerformanceEquation, renderAnalysisDocument } from './exportFormat';
import type { RawAnalysisTemplate } from './protocol';
import { fieldsHash, fieldsOfDocument } from './publishPayload';
import { MANIFEST_PATH, analysisFilePath, classifySync, entryKey, parseManifest, serializeManifest } from './syncState';
import type { SyncEntry, SyncManifest } from './syncState';

/** Text files below the extraction root, addressed by `/`-separated relative paths. */
export interface FileStore {
    /** The file's text, or `undefined` when it does not exist. */
    read(path: string): Promise<string | undefined>;
    /** Creates or replaces the file, creating folders as needed. */
    write(path: string, text: string): Promise<void>;
}

export interface SyncTarget {
    readonly system: string;
    readonly database: string;
    readonly elementTemplates: readonly string[];
}

export interface SyncDownReport {
    /** Files written for analysis templates that had no local file. */
    readonly created: string[];
    /** Files replaced because only the server version had changed. */
    readonly updated: string[];
    /** Files already equal to the server version. */
    readonly unchanged: string[];
    /** Files with local edits the server does not have yet; left alone. */
    readonly localChanges: string[];
    /** Files that differ from the server with no safe way to merge; left alone. */
    readonly conflicts: string[];
    /** Recorded files whose analysis template no longer exists on the server. */
    readonly missingOnServer: string[];
    /** Analysis templates that are not PerformanceEquation analyses. */
    readonly skipped: { readonly elementTemplate: string; readonly name: string; readonly rule: string }[];
    readonly failed: { readonly elementTemplate: string; readonly name: string; readonly message: string }[];
}

export interface SyncDownOptions {
    /** Called before the analysis templates of an element template are read. */
    readonly onElementTemplate?: (elementTemplate: string) => void;
    /** Checked before each element template. True ends the run; what was written so far is recorded. */
    readonly shouldStop?: () => boolean;
}

function emptyReport(): SyncDownReport {
    return { created: [], updated: [], unchanged: [], localChanges: [], conflicts: [], missingOnServer: [], skipped: [], failed: [] };
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function mergeReports(reports: readonly SyncDownReport[]): SyncDownReport {
    return {
        created: reports.flatMap((report) => report.created),
        updated: reports.flatMap((report) => report.updated),
        unchanged: reports.flatMap((report) => report.unchanged),
        localChanges: reports.flatMap((report) => report.localChanges),
        conflicts: reports.flatMap((report) => report.conflicts),
        missingOnServer: reports.flatMap((report) => report.missingOnServer),
        skipped: reports.flatMap((report) => report.skipped),
        failed: reports.flatMap((report) => report.failed)
    };
}

export class SyncError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'SyncError';
    }
}

export async function readManifest(store: FileStore): Promise<SyncManifest> {
    return parseManifest(await store.read(MANIFEST_PATH));
}

/**
 * Refuses to mix two PI Systems in one extraction root. Publishing files
 * extracted from one server to another would overwrite the wrong templates.
 */
export function assertSameSystem(manifest: SyncManifest, system: string): void {
    if (manifest.system !== '' && manifest.system.toLowerCase() !== system.toLowerCase()) {
        throw new SyncError(
            `This folder holds analyses extracted from PI System '${manifest.system}', but the connection is to '${system}'. Use a separate folder for each PI System.`
        );
    }
}

/** The (database, element template) pairs that have extracted files, for Refresh. */
export function trackedTargets(manifest: SyncManifest): { database: string; elementTemplates: string[] }[] {
    const byDatabase = new Map<string, { database: string; elementTemplates: string[] }>();

    for (const entry of Object.values(manifest.files)) {
        const key = entry.database.toLowerCase();
        const target = byDatabase.get(key) ?? { database: entry.database, elementTemplates: [] };

        if (!target.elementTemplates.some((name) => name.toLowerCase() === entry.elementTemplate.toLowerCase())) {
            target.elementTemplates.push(entry.elementTemplate);
        }

        byDatabase.set(key, target);
    }

    return [...byDatabase.values()];
}

/**
 * Brings the PerformanceEquation analysis templates of the given element
 * templates into the file store, and records them in the manifest. Used for
 * both the first extraction and a later refresh. A file is only ever written
 * when that cannot lose local edits. A file that cannot be read or written is
 * reported as failed and does not stop the others.
 */
export async function syncDown(connection: AfConnection, store: FileStore, target: SyncTarget, options: SyncDownOptions = {}): Promise<SyncDownReport> {
    const manifest = await readManifest(store);

    assertSameSystem(manifest, target.system);

    const files: Record<string, SyncEntry> = { ...manifest.files };
    const report = emptyReport();
    // Looked up once per analysis template, so a scan of the manifest each time would be slow for a whole server.
    const knownPaths = new Map<string, string>();

    for (const [path, entry] of Object.entries(files)) {
        const key = entryKey(entry.database, entry.elementTemplate, entry.analysisTemplate);

        if (!knownPaths.has(key)) {
            knownPaths.set(key, path);
        }
    }

    for (const elementTemplate of target.elementTemplates) {
        if (options.shouldStop?.() === true) {
            break;
        }

        options.onElementTemplate?.(elementTemplate);

        let templates: RawAnalysisTemplate[];

        try {
            templates = await connection.getAnalysisTemplates(target.database, elementTemplate);
        } catch (error: unknown) {
            report.failed.push({ elementTemplate, name: '*', message: messageOf(error) });
            continue;
        }

        const seen = new Set<string>();

        for (const template of templates) {
            if (!isPerformanceEquation(template)) {
                report.skipped.push({ elementTemplate: template.elementTemplate, name: template.name, rule: template.analysisRule });
                continue;
            }

            let content: string;

            try {
                content = renderAnalysisDocument(template);
            } catch (error: unknown) {
                if (!(error instanceof ExportError)) {
                    throw error;
                }

                report.failed.push({ elementTemplate: template.elementTemplate, name: template.name, message: error.message });
                continue;
            }

            const known = knownPaths.get(entryKey(target.database, template.elementTemplate, template.name));
            const path = known ?? analysisFilePath(target.database, template.elementTemplate, template.name, (candidate) => candidate in files);

            seen.add(path);

            try {
                const local = await store.read(path);
                const serverHash = fieldsHash(fieldsOfDocument(content));
                const base = known === undefined ? undefined : files[known]?.baseHash;
                const status = classifySync({
                    ...(base !== undefined ? { base } : {}),
                    ...(local !== undefined ? { local: fieldsHash(fieldsOfDocument(local)) } : {}),
                    server: serverHash
                });
                const record = (): void => {
                    files[path] = {
                        database: target.database,
                        elementTemplate: template.elementTemplate,
                        analysisTemplate: template.name,
                        id: template.id,
                        baseHash: serverHash
                    };
                };

                switch (status) {
                    case 'newOnServer':
                    case 'localMissing':
                        await store.write(path, content);
                        record();
                        report.created.push(path);
                        break;
                    case 'serverChanged':
                        await store.write(path, content);
                        record();
                        report.updated.push(path);
                        break;
                    case 'inSync':
                        // Also adopts a file that was extracted by other means and matches the server.
                        record();
                        report.unchanged.push(path);
                        break;
                    case 'localChanged':
                        report.localChanges.push(path);
                        break;
                    case 'conflict':
                    case 'missingOnServer':
                        report.conflicts.push(path);
                        break;
                }
            } catch (error: unknown) {
                report.failed.push({ elementTemplate: template.elementTemplate, name: template.name, message: `${path}: ${messageOf(error)}` });
            }
        }

        for (const [path, entry] of Object.entries(files)) {
            if (
                !seen.has(path) &&
                entry.database.toLowerCase() === target.database.toLowerCase() &&
                entry.elementTemplate.toLowerCase() === elementTemplate.toLowerCase()
            ) {
                report.missingOnServer.push(path);
            }
        }
    }

    await store.write(MANIFEST_PATH, serializeManifest({ version: 1, system: target.system, files }));

    return report;
}

export interface ServerExtractionPlan {
    readonly system: string;
    /** The databases that have analysis templates, with the element templates that define them. */
    readonly targets: readonly { readonly database: string; readonly elementTemplates: readonly string[] }[];
    /** Analysis templates of every kind, including those extraction skips. */
    readonly analysisTemplateCount: number;
    /** Databases whose element templates could not be read. */
    readonly failedDatabases: readonly { readonly database: string; readonly message: string }[];
}

export interface PlanOptions {
    readonly onDatabase?: (database: string) => void;
    readonly shouldStop?: () => boolean;
}

/**
 * Finds every element template with analyses in every database of the
 * connected PI System. Reads only. `undefined` when it was stopped. A database
 * that cannot be read is recorded and does not stop the others.
 */
export async function planServerExtraction(connection: AfConnection, system: string, options: PlanOptions = {}): Promise<ServerExtractionPlan | undefined> {
    const targets: { database: string; elementTemplates: string[] }[] = [];
    const failedDatabases: { database: string; message: string }[] = [];
    let analysisTemplateCount = 0;

    for (const { name: database } of await connection.listDatabases()) {
        if (options.shouldStop?.() === true) {
            return undefined;
        }

        options.onDatabase?.(database);

        try {
            const templates = (await connection.listElementTemplates(database)).filter((template) => template.analysisTemplateCount > 0);

            analysisTemplateCount += templates.reduce((sum, template) => sum + template.analysisTemplateCount, 0);

            if (templates.length > 0) {
                targets.push({ database, elementTemplates: templates.map((template) => template.name) });
            }
        } catch (error: unknown) {
            failedDatabases.push({ database, message: messageOf(error) });
        }
    }

    return options.shouldStop?.() === true ? undefined : { system, targets, analysisTemplateCount, failedDatabases };
}

export interface ServerExtractionOptions {
    /** Called before each element template is read; `index` counts from 0 across all databases. */
    readonly onProgress?: (step: { readonly database: string; readonly elementTemplate: string; readonly index: number; readonly total: number }) => void;
    readonly shouldStop?: () => boolean;
}

/**
 * Extracts everything in the plan with the rules of `syncDown`, so local edits
 * are never overwritten. The manifest is written after each database. In the
 * report, skipped and failed items name their database too.
 */
export async function extractServer(
    connection: AfConnection,
    store: FileStore,
    plan: ServerExtractionPlan,
    options: ServerExtractionOptions = {}
): Promise<{ readonly report: SyncDownReport; readonly stopped: boolean }> {
    const total = plan.targets.reduce((sum, target) => sum + target.elementTemplates.length, 0);
    const reports: SyncDownReport[] = [];
    let index = 0;

    assertSameSystem(await readManifest(store), plan.system);

    for (const target of plan.targets) {
        const { database } = target;
        const report = await syncDown(
            connection,
            store,
            { system: plan.system, ...target },
            {
                ...(options.shouldStop ? { shouldStop: options.shouldStop } : {}),
                onElementTemplate: (elementTemplate) => {
                    options.onProgress?.({ database, elementTemplate, index, total });
                    index += 1;
                }
            }
        );
        const located = <T extends { readonly elementTemplate: string }>(item: T): T => ({ ...item, elementTemplate: `${database} / ${item.elementTemplate}` });

        reports.push({ ...report, skipped: report.skipped.map(located), failed: report.failed.map(located) });
    }

    const stopped = index < total;
    const rest = emptyReport();

    rest.failed.push(...plan.failedDatabases.map(({ database, message }) => ({ elementTemplate: database, name: '*', message })));

    if (!stopped) {
        rest.missingOnServer.push(...untouchedFiles(await readManifest(store), plan));
    }

    return { report: mergeReports([...reports, rest]), stopped };
}

/** Recorded files whose database or element template is no longer on the server, or has no analyses left. */
function untouchedFiles(manifest: SyncManifest, plan: ServerExtractionPlan): string[] {
    const unreadable = new Set(plan.failedDatabases.map(({ database }) => database.toLowerCase()));
    const visited = new Set(plan.targets.flatMap((target) => target.elementTemplates.map((name) => entryKey(target.database, name, ''))));

    return Object.entries(manifest.files)
        .filter(([, entry]) => !unreadable.has(entry.database.toLowerCase()) && !visited.has(entryKey(entry.database, entry.elementTemplate, '')))
        .map(([path]) => path);
}

/** One line per outcome, for the output channel and the completion message. */
export function describeSyncDown(report: SyncDownReport): string[] {
    const lines: string[] = [];
    const group = (label: string, paths: readonly string[]): void => {
        if (paths.length > 0) {
            lines.push(`${label} (${paths.length}):`, ...paths.map((path) => `  ${path}`));
        }
    };

    group('Created', report.created);
    group('Updated from the server', report.updated);
    group('Unchanged', report.unchanged);
    group('Kept, local edits not yet published', report.localChanges);
    group('Conflict, local and server versions differ; compare before publishing', report.conflicts);
    group('No longer on the server', report.missingOnServer);

    if (report.skipped.length > 0) {
        lines.push(`Skipped, not PerformanceEquation (${report.skipped.length}):`, ...report.skipped.map((item) => `  ${item.elementTemplate} / ${item.name} (${item.rule})`));
    }

    if (report.failed.length > 0) {
        lines.push(`Failed (${report.failed.length}):`, ...report.failed.map((item) => `  ${item.elementTemplate} / ${item.name}: ${item.message}`));
    }

    return lines;
}
