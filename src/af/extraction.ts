import type { AfConnection } from './afConnection';
import { ExportError, isPerformanceEquation, renderAnalysisDocument } from './exportFormat';
import type { RawAnalysisTemplate } from './protocol';
import { fieldsHash, fieldsOfDocument } from './publishPayload';
import { MANIFEST_PATH, analysisFilePath, classifySync, findEntryPath, parseManifest, serializeManifest } from './syncState';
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
 * when that cannot lose local edits.
 */
export async function syncDown(connection: AfConnection, store: FileStore, target: SyncTarget): Promise<SyncDownReport> {
    const manifest = await readManifest(store);

    assertSameSystem(manifest, target.system);

    const files: Record<string, SyncEntry> = { ...manifest.files };
    const report: SyncDownReport = { created: [], updated: [], unchanged: [], localChanges: [], conflicts: [], missingOnServer: [], skipped: [], failed: [] };

    for (const elementTemplate of target.elementTemplates) {
        let templates: RawAnalysisTemplate[];

        try {
            templates = await connection.getAnalysisTemplates(target.database, elementTemplate);
        } catch (error: unknown) {
            report.failed.push({ elementTemplate, name: '*', message: error instanceof Error ? error.message : String(error) });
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

            const known = findEntryPath({ ...manifest, files }, target.database, template.elementTemplate, template.name);
            const path = known ?? analysisFilePath(target.database, template.elementTemplate, template.name, (candidate) => candidate in files);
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

            seen.add(path);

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
