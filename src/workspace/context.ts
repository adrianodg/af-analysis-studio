import type { AttributePath } from '../semantics/references';

/**
 * Where an analysis lives in AF. Relative attribute paths are only
 * comparable between analyses that run against the same element template,
 * so the template is part of every relative attribute identity.
 */
export interface AnalysisContext {
    readonly database?: string;
    readonly elementTemplate?: string;
    readonly analysisTemplate: string;
    /**
     * `pathInferred`: derived from `<Database>/<ElementTemplate>/<Analysis>.piafexp`.
     * `unknown`: the file has no folder context; identities stay per-folder.
     */
    readonly certainty: 'pathInferred' | 'unknown';
    /** Folder used to scope identities when the element template is unknown. */
    readonly scope: string;
}

export type IdentityCertainty = 'absolute' | 'contextual' | 'uncertain';

export interface AttributeIdentity {
    /** Global identity key. Never just the raw attribute text. */
    readonly key: string;
    readonly path: string;
    readonly certainty: IdentityCertainty;
    readonly database?: string;
    readonly elementTemplate?: string;
}

/**
 * Infers context from a workspace-relative path such as
 * `Combustion/BurnerTemplate/DailyKPIs.piafexp`.
 */
export function contextFromRelativePath(relativePath: string): AnalysisContext {
    const segments = relativePath.replace(/\\/g, '/').split('/').filter((segment) => segment !== '');
    const file = segments.pop() ?? '';
    const analysisTemplate = file.replace(/\.piafexp$/i, '');
    const elementTemplate = segments[segments.length - 1];
    const database = segments.length >= 2 ? segments[segments.length - 2] : undefined;

    return {
        ...(database !== undefined ? { database } : {}),
        ...(elementTemplate !== undefined ? { elementTemplate } : {}),
        analysisTemplate,
        certainty: elementTemplate !== undefined ? 'pathInferred' : 'unknown',
        scope: segments.join('/').toLowerCase()
    };
}

export function attributeIdentity(path: AttributePath, context: AnalysisContext): AttributeIdentity {
    if (path.isAbsolute && !path.hasSubstitution) {
        return { key: `abs:${path.normalized}`, path: path.raw, certainty: 'absolute' };
    }

    const database = context.database?.toLowerCase() ?? '';
    const template = context.elementTemplate?.toLowerCase() ?? '';

    return {
        key: `rel:${database}/${template}/${context.certainty === 'unknown' ? `@${context.scope}` : ''}:${path.normalized}`,
        path: path.raw,
        certainty: context.certainty === 'unknown' ? 'uncertain' : 'contextual',
        ...(context.database !== undefined ? { database: context.database } : {}),
        ...(context.elementTemplate !== undefined ? { elementTemplate: context.elementTemplate } : {})
    };
}
