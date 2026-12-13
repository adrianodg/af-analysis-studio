/**
 * "Group by" for attribute lists, as on the Attributes tab of PI System
 * Explorer: with Category checked, the top-level attributes are placed in one
 * `Category: <name>` folder per attribute category (`Category: <None>` for
 * attributes without one, and an attribute with several categories in each of
 * them); with Template checked, in one `Template: <name>` folder per element
 * template that defines them. With both checked, template folders sit inside
 * the category folders. Child attributes are never grouped: they stay under
 * their parent attribute, wherever it appears. Attributes are listed in
 * alphabetical order at every level, folders included.
 */
import type { AfAttributeInfo } from './protocol';

export type AttributeGroupKey = 'category' | 'template';

/** The two "Group by" check boxes. */
export interface AttributeGrouping {
    readonly category: boolean;
    readonly template: boolean;
}

export const NO_GROUPING: AttributeGrouping = { category: false, template: false };

/** Outermost level first, the order PI System Explorer nests them in. */
const LEVELS: readonly AttributeGroupKey[] = ['category', 'template'];

const TITLES: { readonly [K in AttributeGroupKey]: string } = { category: 'Category', template: 'Template' };

/** Label of a group without a name, as PI System Explorer shows it. */
export const NONE_LABEL = '<None>';

export interface AttributeGroup {
    readonly kind: 'group';
    readonly by: AttributeGroupKey;
    /** Category or element template name; empty for the `<None>` group. */
    readonly name: string;
    /** `Category: CombustionDashboard`, `Template: <None>`. */
    readonly label: string;
    /** Number of top-level attributes in the group, nested groups included. */
    readonly attributeCount: number;
    readonly children: readonly AttributeTreeEntry[];
}

export interface GroupedAttribute {
    readonly kind: 'attribute';
    readonly info: AfAttributeInfo;
}

export type AttributeTreeEntry = AttributeGroup | GroupedAttribute;

export function isGrouped(grouping: AttributeGrouping): boolean {
    return grouping.category || grouping.template;
}

/**
 * Reads the `piAnalysis.af.attributeGroupBy` setting. Unknown entries are
 * ignored, so a hand-edited value can never break the view.
 */
export function parseGrouping(value: unknown): AttributeGrouping {
    if (!Array.isArray(value)) {
        return NO_GROUPING;
    }

    const keys = (value as unknown[]).filter((item): item is string => typeof item === 'string').map((item) => item.toLowerCase());

    return { category: keys.includes('category'), template: keys.includes('template') };
}

/** The setting value for a grouping: the enabled levels, outermost first. */
export function groupingSetting(grouping: AttributeGrouping): AttributeGroupKey[] {
    return LEVELS.filter((level) => grouping[level]);
}

/** `Category, Template`, or empty when nothing is grouped. */
export function describeGrouping(grouping: AttributeGrouping): string {
    return groupingSetting(grouping)
        .map((level) => TITLES[level])
        .join(', ');
}

export function groupLabel(by: AttributeGroupKey, name: string): string {
    return `${TITLES[by]}: ${name === '' ? NONE_LABEL : name}`;
}

/** Group names of one attribute for a level; `''` stands for `<None>`. Case-insensitive, like AF names. */
function groupNames(info: AfAttributeInfo, by: AttributeGroupKey): string[] {
    if (by === 'template') {
        return [info.template.trim()];
    }

    const names: string[] = [];

    for (const category of info.categories) {
        const name = category.trim();

        if (name !== '' && !names.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
            names.push(name);
        }
    }

    return names.length === 0 ? [''] : names;
}

/** Alphabetical, ignoring case; deterministic, independent of the host locale. Names equal but for case keep a fixed order. */
export function compareNames(a: string, b: string): number {
    const left = a.toLowerCase();
    const right = b.toLowerCase();

    if (left !== right) {
        return left < right ? -1 : 1;
    }

    return a < b ? -1 : a > b ? 1 : 0;
}

/** `<None>` first, then by name. */
function compareGroupNames(a: string, b: string): number {
    if (a === '' || b === '') {
        return a === b ? 0 : a === '' ? -1 : 1;
    }

    return compareNames(a, b);
}

/** A sorted copy of an attribute list, in alphabetical order of the attribute names. */
export function sortAttributes(attributes: readonly AfAttributeInfo[]): AfAttributeInfo[] {
    return [...attributes].sort((a, b) => compareNames(a.name, b.name) || compareNames(a.path, b.path));
}

function groupLevel(attributes: readonly AfAttributeInfo[], levels: readonly AttributeGroupKey[]): AttributeTreeEntry[] {
    const [by, ...rest] = levels;

    if (by === undefined) {
        return attributes.map((info) => ({ kind: 'attribute', info }));
    }

    // Keyed by lower-case name; the first spelling seen names the group.
    const groups = new Map<string, { name: string; members: AfAttributeInfo[] }>();

    for (const info of attributes) {
        for (const name of groupNames(info, by)) {
            const key = name.toLowerCase();
            const group = groups.get(key);

            if (group) {
                group.members.push(info);
            } else {
                groups.set(key, { name, members: [info] });
            }
        }
    }

    return [...groups.values()]
        .sort((a, b) => compareGroupNames(a.name, b.name))
        .map(
            ({ name, members }): AttributeGroup => ({
                kind: 'group',
                by,
                name,
                label: groupLabel(by, name),
                attributeCount: members.length,
                children: groupLevel(members, rest)
            })
        );
}

/**
 * Arranges the top-level attributes of an element or element template in the
 * folders of the grouping, in alphabetical order inside each folder. Without
 * grouping, the result is the alphabetical flat list.
 */
export function groupAttributes(attributes: readonly AfAttributeInfo[], grouping: AttributeGrouping): AttributeTreeEntry[] {
    return groupLevel(sortAttributes(attributes), groupingSetting(grouping));
}
