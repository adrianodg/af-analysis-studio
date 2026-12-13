/**
 * Text of attribute references as they are written in an analysis expression.
 * Attribute references are single-quoted; double quotes would make a string.
 */

/** `\\System\Database\Root\Child`: the full path of an element. */
export function absoluteElementPath(system: string, database: string, elementPath: string): string {
    return `\\\\${system}\\${database}\\${elementPath}`;
}

/** A reference relative to the analysis' own element, for example `'Burner1|GasFlowError'`. */
export function relativeAttributeReference(attributePath: string): string {
    return `'${attributePath}'`;
}

/** A reference that names the element too, for example `'\\System\Database\Site\Furnace1|Burner1|GasFlowError'`. */
export function absoluteAttributeReference(system: string, database: string, elementPath: string, attributePath: string): string {
    return `'${absoluteElementPath(system, database, elementPath)}|${attributePath}'`;
}
