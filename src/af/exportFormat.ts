import type { LineEnding } from '../language/source';
import { PERFORMANCE_EQUATION } from './protocol';
import type { RawAnalysisTemplate } from './protocol';

/**
 * Turns an analysis template as AF stores it into the editable `.piafexp`
 * text. The rules are those of the C# exporter the files were first produced
 * with: AF's internal GUID references are removed, unset mappings are dropped
 * and the header is written with CRLF while the expression keeps the line
 * breaks stored in AF.
 */

const GUID = '[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}';

/** `[guid]||[guid]||[UNSET]`: a variable with no output attribute. */
const UNSET_MAPPING = new RegExp(`\\[${GUID}\\]\\|\\|\\[${GUID}\\]\\|\\|\\[UNSET\\]`, 'gi');
const UNSET_PLACEHOLDER_MAPPING = /\[GUID\]\|\|\[GUID\]\|\|\[UNSET\]/gi;
const CURLY_ID = new RegExp(`\\{${GUID}\\};?`, 'g');
const SQUARE_ID = new RegExp(`\\[${GUID}\\]`, 'g');
const MAPPING_ID_PREFIX = new RegExp(`^\\s*(?:\\[(?:${GUID}|GUID)\\]\\s*\\|\\|\\s*)+`, 'i');
const COMMENT_PREFIX = /^\s*\/\/\s*/;
const UNSET_SUFFIX = /\|\|\[UNSET\]$/i;

/** Characters Windows forbids in file names. Applied on every platform so extracted trees are portable. */
// eslint-disable-next-line no-control-regex
const INVALID_FILE_NAME_CHARACTER = /[<>:"/\\|?*\u0000-\u001f]/g;

export class ExportError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'ExportError';
    }
}

export function isPerformanceEquation(template: Pick<RawAnalysisTemplate, 'analysisRule'>): boolean {
    return template.analysisRule.toLowerCase() === PERFORMANCE_EQUATION.toLowerCase();
}

/** Removes the GUID references AF embeds in config strings. */
export function removeAfInternalReferences(value: string): string {
    if (value.trim() === '') {
        return value;
    }

    // The whole unset mapping goes first, so its `||` separators are not left behind.
    return value.replace(UNSET_MAPPING, '').replace(UNSET_PLACEHOLDER_MAPPING, '').replace(CURLY_ID, '').replace(SQUARE_ID, '');
}

/** The `variable||output path;` entries of a stored variable mapping, without GUIDs and unset entries. */
export function normalizeVariableMappings(value: string): string[] {
    const result: string[] = [];

    for (const segment of value.replace(/\r\n?/g, '\n').split(';')) {
        const mapping = segment
            .trim()
            .replace(COMMENT_PREFIX, '')
            .replace(MAPPING_ID_PREFIX, '')
            .trim()
            .replace(CURLY_ID, '')
            .replace(SQUARE_ID, '')
            .trim();

        if (mapping === '' || mapping.toUpperCase() === '[UNSET]' || UNSET_SUFFIX.test(mapping)) {
            continue;
        }

        result.push(`${mapping};`);
    }

    return result;
}

export function hasUnresolvedReferences(content: string): boolean {
    return [UNSET_MAPPING, UNSET_PLACEHOLDER_MAPPING, CURLY_ID, SQUARE_ID].some((pattern) => {
        pattern.lastIndex = 0;

        return pattern.test(content);
    });
}

/**
 * Writes the `.piafexp` document for an analysis template. Header lines and
 * the closing blank line use `lineEnding`; the expression keeps its own line
 * breaks. Throws `ExportError` when the template has no expression.
 */
export function renderAnalysisDocument(template: RawAnalysisTemplate, lineEnding: LineEnding = '\r\n'): string {
    if (template.configString.trim() === '') {
        throw new ExportError('The AnalysisRule ConfigString is empty.');
    }

    const outputTime = template.outputTime.trim();
    const lines = [
        '// AnalysisRuleVariableMapping:',
        ...normalizeVariableMappings(template.variableMapping).map((mapping) => `// ${mapping}`),
        // The parser reads the value from the header line, so a populated output time goes there.
        `// AnalysisOutputTime:${outputTime === '' ? '' : ` ${outputTime}`}`,
        `// TimeRule: ${template.timeRule}`,
        `// TimeRuleConfigString: ${removeAfInternalReferences(template.timeRuleConfigString).trim()}`,
        '',
        removeAfInternalReferences(template.configString).trim(),
        ''
    ];
    const content = lines.map((line) => `${line}${lineEnding}`).join('');

    if (hasUnresolvedReferences(content)) {
        throw new ExportError(`Analysis '${template.name}' still contains AF GUID references after simplification.`);
    }

    return content;
}

/** Device names that Windows reserves, with or without an extension (`CON`, `nul.txt`, `COM1`). */
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\.|$)/i;

/** A name that is safe as a file or folder name on Windows, macOS and Linux. */
export function sanitizeFileName(value: string): string {
    // Windows also refuses names that end in a dot or a space.
    const sanitized = value.replace(INVALID_FILE_NAME_CHARACTER, '_').trimStart().replace(/[.\s]+$/, '');

    if (sanitized === '') {
        return 'Unnamed';
    }

    // `CON` becomes `CON_`, `nul.txt` becomes `nul_.txt`.
    return sanitized.replace(WINDOWS_RESERVED_NAME, (_match, name: string, dot: string) => `${name}_${dot}`);
}
