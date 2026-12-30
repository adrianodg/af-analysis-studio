import { contextFromRelativePath } from '../workspace/context';
import type { AfConnection } from './afConnection';
import { isPerformanceEquation, renderAnalysisDocument } from './exportFormat';
import type { PublishItemResult, RawAnalysisTemplate } from './protocol';
import { changedFields, fieldsHash, fieldsOfDocument, restoreItem, toPublishItem } from './publishPayload';
import type { PublishFieldName, PublishFields } from './publishPayload';
import { classifySync } from './syncState';
import type { SyncEntry, SyncManifest } from './syncState';

/** Which analysis template a local file belongs to. */
export interface PublishTarget {
    readonly path: string;
    readonly database: string;
    readonly elementTemplate: string;
    readonly analysisTemplate: string;
    /** Content hash recorded at extraction; absent for a file the manifest does not know. */
    readonly baseHash?: string;
}

export interface LocalAnalysisFile {
    readonly target: PublishTarget;
    readonly text: string;
    /** Number of error diagnostics in the file. A file with errors is never published. */
    readonly errorCount: number;
}

export type PublishState =
    /** Nothing to publish. */
    | 'unchanged'
    /** Only the local file changed since extraction. */
    | 'ready'
    /** The server version is not the one the local edits started from. Needs explicit confirmation. */
    | 'conflict'
    /** Cannot be published; `reason` says why. */
    | 'blocked';

export interface PublishPlanItem {
    readonly target: PublishTarget;
    readonly state: PublishState;
    readonly reason: string;
    /** Fields in which the local file differs from the server version. */
    readonly changed: readonly PublishFieldName[];
    readonly fields: PublishFields;
    /** The server version the plan was made against. */
    readonly server?: RawAnalysisTemplate;
    /** The server version as a `.piafexp` document, for a diff against the local file. */
    readonly serverDocument?: string;
}

export type PublishOutcomeStatus =
    | 'published'
    | 'dryRun'
    | 'failed'
    /** Checked in, but the server now holds something else than was sent. */
    | 'mismatch'
    /** Sent, but the server could not be read back, so it may or may not have been written. */
    | 'unverified';

export interface PublishOutcome {
    readonly target: PublishTarget;
    readonly status: PublishOutcomeStatus;
    readonly message: string;
    /** The server version before the publish, kept so it can be restored. */
    readonly before?: RawAnalysisTemplate;
    /** Set when the publish was verified: the content hash the manifest should now record. */
    readonly verifiedHash?: string;
    /** AF id of the template, to record a file the manifest did not know. */
    readonly id?: string;
}

const FIELD_LABELS: Readonly<Record<PublishFieldName, string>> = {
    configString: 'expression',
    variableMapping: 'variable mapping',
    outputTime: 'output time',
    timeRule: 'time rule',
    timeRuleConfigString: 'time rule configuration'
};

export function describeFields(names: readonly PublishFieldName[]): string {
    return names.map((name) => FIELD_LABELS[name]).join(', ');
}

const key = (...parts: string[]): string => parts.map((part) => part.toLowerCase()).join('\u0000');

function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The analysis template a file belongs to: from the manifest when the file
 * was extracted by this extension, otherwise from its
 * `<Database>/<ElementTemplate>/<AnalysisTemplate>.piafexp` location.
 */
export function publishTargetFor(manifest: SyncManifest, path: string): PublishTarget | undefined {
    const entry: SyncEntry | undefined = manifest.files[path] ?? Object.entries(manifest.files).find(([candidate]) => candidate.toLowerCase() === path.toLowerCase())?.[1];

    if (entry) {
        return { path, database: entry.database, elementTemplate: entry.elementTemplate, analysisTemplate: entry.analysisTemplate, baseHash: entry.baseHash };
    }

    const context = contextFromRelativePath(path);

    if (context.database === undefined || context.elementTemplate === undefined || context.analysisTemplate === '') {
        return undefined;
    }

    return { path, database: context.database, elementTemplate: context.elementTemplate, analysisTemplate: context.analysisTemplate };
}

async function serverTemplates(
    connection: AfConnection,
    targets: readonly PublishTarget[]
): Promise<Map<string, { templates?: RawAnalysisTemplate[]; error?: string }>> {
    const groups = new Map<string, { database: string; elementTemplate: string }>();

    for (const target of targets) {
        groups.set(key(target.database, target.elementTemplate), { database: target.database, elementTemplate: target.elementTemplate });
    }

    const result = new Map<string, { templates?: RawAnalysisTemplate[]; error?: string }>();

    for (const [groupKey, group] of groups) {
        try {
            result.set(groupKey, { templates: await connection.getAnalysisTemplates(group.database, group.elementTemplate) });
        } catch (error: unknown) {
            result.set(groupKey, { error: describeError(error) });
        }
    }

    return result;
}

function findTemplate(templates: readonly RawAnalysisTemplate[] | undefined, name: string): RawAnalysisTemplate | undefined {
    return templates?.find((template) => template.name.toLowerCase() === name.toLowerCase());
}

/** Compares each local file with the server and decides whether it can be published. Changes nothing. */
export async function planPublish(connection: AfConnection, files: readonly LocalAnalysisFile[]): Promise<PublishPlanItem[]> {
    const server = await serverTemplates(
        connection,
        files.map((file) => file.target)
    );

    return files.map((file): PublishPlanItem => {
        const { target } = file;
        const fields = fieldsOfDocument(file.text);
        const item = (state: PublishState, reason: string, extra: Partial<PublishPlanItem> = {}): PublishPlanItem => ({
            target,
            state,
            reason,
            changed: [],
            fields,
            ...extra
        });
        const group = server.get(key(target.database, target.elementTemplate));

        if (group?.error !== undefined) {
            return item('blocked', group.error);
        }

        const template = findTemplate(group?.templates, target.analysisTemplate);

        if (!template) {
            return item(
                'blocked',
                `Element template '${target.elementTemplate}' has no analysis template named '${target.analysisTemplate}'. Publish only updates existing analysis templates.`
            );
        }

        if (!isPerformanceEquation(template)) {
            return item('blocked', `'${template.name}' is a ${template.analysisRule || 'non-expression'} analysis, not a PerformanceEquation analysis.`, { server: template });
        }

        let serverDocument: string;

        try {
            serverDocument = renderAnalysisDocument(template);
        } catch (error: unknown) {
            return item('blocked', `The server version cannot be read: ${describeError(error)}`, { server: template });
        }

        const known = { server: template, serverDocument };
        const serverFields = fieldsOfDocument(serverDocument);
        const changed = changedFields(fields, serverFields);
        const status = classifySync({
            ...(target.baseHash !== undefined ? { base: target.baseHash } : {}),
            local: fieldsHash(fields),
            server: fieldsHash(serverFields)
        });

        if (status === 'inSync') {
            return item('unchanged', 'The file matches the server version.', known);
        }

        if (status === 'serverChanged') {
            return item('unchanged', 'The file has no local changes, but the server has a newer version. Run Refresh from Server.', { ...known, changed });
        }

        if (file.errorCount > 0) {
            return item('blocked', `The file has ${file.errorCount} error${file.errorCount === 1 ? '' : 's'}. Fix ${file.errorCount === 1 ? 'it' : 'them'} before publishing.`, {
                ...known,
                changed
            });
        }

        if (fields.configString === '') {
            return item('blocked', 'The file has no expression.', { ...known, changed });
        }

        if (status === 'localChanged') {
            return item('ready', `Changed: ${describeFields(changed)}.`, { ...known, changed });
        }

        return item(
            'conflict',
            target.baseHash === undefined
                ? 'This file was not extracted by the extension, so it is not known which server version it started from.'
                : 'The server version changed after this file was extracted.',
            { ...known, changed }
        );
    });
}

function sameRaw(a: RawAnalysisTemplate, b: RawAnalysisTemplate): boolean {
    return (
        a.configString === b.configString &&
        a.variableMapping === b.variableMapping &&
        a.outputTime === b.outputTime &&
        a.timeRule === b.timeRule &&
        a.timeRuleConfigString === b.timeRuleConfigString
    );
}

/**
 * Publishes planned items. Before writing, each server version is read again
 * and must still be the one the plan (and the user's confirmation) was based
 * on. After writing, it is read back and compared with what was sent.
 */
export async function executePublish(connection: AfConnection, items: readonly PublishPlanItem[], dryRun: boolean): Promise<PublishOutcome[]> {
    const outcomes = new Map<PublishPlanItem, PublishOutcome>();
    const current = await serverTemplates(
        connection,
        items.map((item) => item.target)
    );
    const sendable: PublishPlanItem[] = [];

    for (const item of items) {
        const fail = (message: string): void => {
            outcomes.set(item, { target: item.target, status: 'failed', message });
        };
        const group = current.get(key(item.target.database, item.target.elementTemplate));
        const now = findTemplate(group?.templates, item.target.analysisTemplate);

        if (item.state !== 'ready' && item.state !== 'conflict') {
            fail(item.reason);
        } else if (group?.error !== undefined) {
            fail(group.error);
        } else if (!item.server || !now || !sameRaw(item.server, now)) {
            fail('The server version changed while the publish was being reviewed. Nothing was written; review and publish again.');
        } else {
            sendable.push(item);
        }
    }

    const databases = new Map<string, { database: string; items: PublishPlanItem[] }>();

    for (const item of sendable) {
        const group = databases.get(key(item.target.database)) ?? { database: item.target.database, items: [] };

        group.items.push(item);
        databases.set(key(item.target.database), group);
    }

    for (const group of databases.values()) {
        let results: PublishItemResult[] = [];
        /** Why the helper gave no answer. The templates may have been checked in all the same. */
        let lostAnswer: string | undefined;

        try {
            results = await connection.publishAnalysisTemplates(
                group.database,
                group.items.map((item) => toPublishItem(item.target.elementTemplate, item.target.analysisTemplate, item.fields)),
                dryRun
            );
        } catch (error: unknown) {
            if (dryRun) {
                for (const item of group.items) {
                    outcomes.set(item, { target: item.target, status: 'failed', message: describeError(error) });
                }

                continue;
            }

            lostAnswer = describeError(error);
        }

        // Without an answer, only the server can tell what was written: read every template back.
        const written = lostAnswer !== undefined ? group.items : group.items.filter((item) => {
            const result = results.find((candidate) => key(candidate.elementTemplate, candidate.name) === key(item.target.elementTemplate, item.target.analysisTemplate));
            const before = item.server;

            if (!result) {
                outcomes.set(item, { target: item.target, status: 'unverified', message: 'The helper returned no result for this template.', ...(before ? { before } : {}) });
                return false;
            }

            if (result.status !== 'published') {
                outcomes.set(item, { target: item.target, status: result.status, message: result.message });
                return false;
            }

            return true;
        });
        const after = await serverTemplates(
            connection,
            written.map((item) => item.target)
        );

        for (const item of written) {
            const before = item.server;
            const stored = findTemplate(after.get(key(item.target.database, item.target.elementTemplate))?.templates, item.target.analysisTemplate);
            const base = { target: item.target, ...(before ? { before } : {}) };
            const sent = lostAnswer === undefined ? 'Checked in' : `The helper did not confirm the publish (${lostAnswer})`;

            if (!stored) {
                outcomes.set(item, {
                    ...base,
                    status: 'unverified',
                    message:
                        lostAnswer === undefined
                            ? 'Checked in, but the template could not be read back to verify it.'
                            : `${sent}, and the template could not be read back. It may or may not have been written.`
                });
                continue;
            }

            if (lostAnswer !== undefined && before && sameRaw(before, stored)) {
                outcomes.set(item, { target: item.target, status: 'failed', message: `${lostAnswer} The server still has the previous version; nothing was written.` });
                continue;
            }

            let differing: PublishFieldName[];

            try {
                differing = changedFields(item.fields, fieldsOfDocument(renderAnalysisDocument(stored)));
            } catch (error: unknown) {
                outcomes.set(item, { ...base, status: 'mismatch', message: `${sent}, but the server version cannot be read back: ${describeError(error)}` });
                continue;
            }

            if (differing.length > 0) {
                outcomes.set(item, {
                    ...base,
                    status: 'mismatch',
                    message: `${sent}, but the server stored a different ${describeFields(differing)} than was sent.`
                });
                continue;
            }

            outcomes.set(item, {
                ...base,
                status: 'published',
                message:
                    lostAnswer === undefined
                        ? 'Published and verified.'
                        : `Published and verified by reading the server, because the helper did not confirm it (${lostAnswer}).`,
                verifiedHash: fieldsHash(item.fields),
                id: stored.id
            });
        }
    }

    return items.map((item) => outcomes.get(item) ?? { target: item.target, status: 'failed', message: 'Not processed.' });
}

/**
 * Writes the exact pre-publish server values back, for outcomes whose publish
 * went wrong after check-in. Verified by reading the raw values again.
 */
export async function restoreServerVersions(connection: AfConnection, outcomes: readonly PublishOutcome[]): Promise<PublishOutcome[]> {
    const restorable = outcomes.filter((outcome): outcome is PublishOutcome & { before: RawAnalysisTemplate } => outcome.before !== undefined);
    const results: PublishOutcome[] = [];

    for (const outcome of restorable) {
        const { target, before } = outcome;

        try {
            const [result] = await connection.publishAnalysisTemplates(target.database, [restoreItem(before)], false);
            const stored = findTemplate(await connection.getAnalysisTemplates(target.database, target.elementTemplate, [target.analysisTemplate]), target.analysisTemplate);

            if (result?.status !== 'published') {
                results.push({ target, status: 'failed', message: result?.message ?? 'The helper returned no result.', before });
            } else if (!stored || !sameRaw(stored, before)) {
                results.push({ target, status: 'mismatch', message: 'Restored, but the server values still differ from the version before the publish.', before });
            } else {
                results.push({ target, status: 'published', message: 'The server version from before the publish was restored.' });
            }
        } catch (error: unknown) {
            results.push({ target, status: 'failed', message: describeError(error), before });
        }
    }

    return results;
}

/** The manifest after a publish: verified files record their new content as the common version. */
export function recordPublished(manifest: SyncManifest, system: string, outcomes: readonly PublishOutcome[]): SyncManifest {
    const files: Record<string, SyncEntry> = { ...manifest.files };

    for (const outcome of outcomes) {
        if (outcome.status !== 'published' || outcome.verifiedHash === undefined) {
            continue;
        }

        const { target } = outcome;

        files[target.path] = {
            database: target.database,
            elementTemplate: target.elementTemplate,
            analysisTemplate: target.analysisTemplate,
            id: outcome.id ?? files[target.path]?.id ?? '',
            baseHash: outcome.verifiedHash
        };
    }

    return { version: 1, system: manifest.system === '' ? system : manifest.system, files };
}
