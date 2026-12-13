import { afterEach, describe, expect, it } from 'vitest';
import { describeGrouping, groupAttributes, groupingSetting, groupLabel, NO_GROUPING, parseGrouping, sortAttributes } from '../src/af/attributeGrouping';
import type { AttributeTreeEntry } from '../src/af/attributeGrouping';
import { readResult } from '../src/af/protocol';
import type { AfAttributeInfo } from '../src/af/protocol';
import { fakeBridge } from './afHelpers';
import type { FakeBridge } from './afHelpers';

const info = (name: string, extra: Partial<AfAttributeInfo> = {}): AfAttributeInfo => ({
    name,
    path: name,
    description: '',
    type: 'Double',
    uom: '',
    dataReference: '',
    configString: '',
    hasChildren: false,
    template: '',
    categories: [],
    ...extra
});

/** The tree as nested labels: a group is `[label, children]`, an attribute its path. */
type Shape = string | [string, Shape[]];

function shape(entries: readonly AttributeTreeEntry[]): Shape[] {
    return entries.map((entry): Shape => (entry.kind === 'attribute' ? entry.info.path : [entry.label, shape(entry.children)]));
}

const ATTRIBUTES: AfAttributeInfo[] = [
    info('Status', { template: 'BaseEquipment', categories: ['Equipment'] }),
    info('Burner1', { template: 'FurnaceTemplate', categories: ['Combustion'], hasChildren: true }),
    info('Burner2', { template: 'FurnaceTemplate', categories: ['combustion'], hasChildren: true }),
    info('System', { template: 'FurnaceTemplate' }),
    info('CombustionDashboard', { template: 'FurnaceTemplate', categories: ['KPI', 'CombustionDashboard', 'kpi'], hasChildren: true }),
    info('Notes')
];

describe('attribute grouping', () => {
    it('keeps the flat list when nothing is checked', () => {
        expect(shape(groupAttributes(ATTRIBUTES, NO_GROUPING))).toEqual(['Burner1', 'Burner2', 'CombustionDashboard', 'Notes', 'Status', 'System']);
    });

    it('groups by category like PI System Explorer: <None> first, then by name, an attribute in each of its categories', () => {
        expect(shape(groupAttributes(ATTRIBUTES, { category: true, template: false }))).toEqual([
            ['Category: <None>', ['Notes', 'System']],
            // Category names compare without case; the first spelling names the folder.
            ['Category: Combustion', ['Burner1', 'Burner2']],
            ['Category: CombustionDashboard', ['CombustionDashboard']],
            ['Category: Equipment', ['Status']],
            // A category listed twice on one attribute puts it in the folder once.
            ['Category: KPI', ['CombustionDashboard']]
        ]);
    });

    it('groups by the element template that defines each attribute', () => {
        expect(shape(groupAttributes(ATTRIBUTES, { category: false, template: true }))).toEqual([
            ['Template: <None>', ['Notes']],
            ['Template: BaseEquipment', ['Status']],
            ['Template: FurnaceTemplate', ['Burner1', 'Burner2', 'CombustionDashboard', 'System']]
        ]);
    });

    it('nests template folders inside category folders when both are checked', () => {
        const tree = groupAttributes(ATTRIBUTES, { category: true, template: true });

        expect(shape(tree)).toEqual([
            ['Category: <None>', [['Template: <None>', ['Notes']], ['Template: FurnaceTemplate', ['System']]]],
            ['Category: Combustion', [['Template: FurnaceTemplate', ['Burner1', 'Burner2']]]],
            ['Category: CombustionDashboard', [['Template: FurnaceTemplate', ['CombustionDashboard']]]],
            ['Category: Equipment', [['Template: BaseEquipment', ['Status']]]],
            ['Category: KPI', [['Template: FurnaceTemplate', ['CombustionDashboard']]]]
        ]);
        expect(tree[0]).toMatchObject({ kind: 'group', by: 'category', name: '', attributeCount: 2 });
        expect(tree[1]).toMatchObject({ by: 'category', name: 'Combustion', attributeCount: 2 });
    });

    it('lists attributes alphabetically ignoring case, whatever order the server sends them in', () => {
        const unsorted = [info('b'), info('Zeta'), info('alpha'), info('B'), info('Alpha2'), info('_x'), info('10Hz'), info('9Hz')];
        const expected = ['10Hz', '9Hz', '_x', 'alpha', 'Alpha2', 'B', 'b', 'Zeta'];

        expect(shape(groupAttributes(unsorted, NO_GROUPING))).toEqual(expected);
        expect(shape(groupAttributes([...unsorted].reverse(), NO_GROUPING))).toEqual(expected);
        expect(sortAttributes(unsorted).map((attribute) => attribute.name)).toEqual(expected);
        // The input list is not reordered in place.
        expect(unsorted[0]?.name).toBe('b');
        expect(shape(groupAttributes(unsorted.map((attribute) => ({ ...attribute, categories: ['One'] })), { category: true, template: false }))).toEqual([['Category: One', expected]]);
    });

    it('treats blank category and template names as <None>', () => {
        expect(shape(groupAttributes([info('A', { categories: ['  ', ''], template: ' ' })], { category: true, template: true }))).toEqual([
            ['Category: <None>', [['Template: <None>', ['A']]]]
        ]);
        expect(groupAttributes([], { category: true, template: true })).toEqual([]);
    });

    it('reads and writes the Group by setting, ignoring unknown entries', () => {
        expect(parseGrouping(undefined)).toEqual(NO_GROUPING);
        expect(parseGrouping('category')).toEqual(NO_GROUPING);
        expect(parseGrouping(['Template', 42, 'element', 'CATEGORY'])).toEqual({ category: true, template: true });
        expect(groupingSetting({ category: false, template: true })).toEqual(['template']);
        // Category is always the outer level, whatever order the setting lists them in.
        expect(groupingSetting(parseGrouping(['template', 'category']))).toEqual(['category', 'template']);
        expect(describeGrouping({ category: true, template: true })).toBe('Category, Template');
        expect(describeGrouping(NO_GROUPING)).toBe('');
        expect(groupLabel('template', '')).toBe('Template: <None>');
    });
});

describe('attribute categories on the wire', () => {
    const bridges: FakeBridge[] = [];

    afterEach(() => {
        bridges.splice(0).forEach((bridge) => {
            bridge.dispose();
        });
    });

    it('defaults to no categories for helpers that do not report them, and rejects malformed ones', () => {
        expect(readResult('listAttributes', [{ name: 'Status', path: 'Status' }])[0]?.categories).toEqual([]);
        expect(readResult('listAttributes', [{ name: 'Status', path: 'Status', categories: null }])[0]?.categories).toEqual([]);
        expect(readResult('listAttributes', [{ name: 'Status', path: 'Status', categories: ['Equipment'] }])[0]?.categories).toEqual(['Equipment']);
        expect(() => readResult('listAttributes', [{ name: 'Status', path: 'Status', categories: 'Equipment' }])).toThrow(
            'listAttributes[0].categories must be an array of strings.'
        );
        expect(() => readResult('listAttributes', [{ name: 'Status', path: 'Status', categories: ['Equipment', 3] }])).toThrow(
            'listAttributes[0].categories must be an array of strings.'
        );
    });

    it('groups what the helper lists for an element template and for an element', async () => {
        const bridge = fakeBridge();

        bridges.push(bridge);

        const af = bridge.connection();

        await af.connect();

        const template = await af.listAttributes({ database: 'Plant', elementTemplate: 'FurnaceTemplate' });
        const expected: Shape[] = [
            ['Category: <None>', ['System']],
            ['Category: Combustion', ['Burner1', 'Burner2']],
            ['Category: CombustionDashboard', ['CombustionDashboard']],
            ['Category: Equipment', ['Status']],
            ['Category: KPI', ['CombustionDashboard']]
        ];

        expect(shape(groupAttributes(template, { category: true, template: false }))).toEqual(expected);
        expect(shape(groupAttributes(await af.listAttributes({ database: 'Plant', elementPath: 'Site\\Furnace1' }), { category: true, template: false }))).toEqual(expected);
        expect(shape(groupAttributes(template, { category: false, template: true }))).toEqual([
            ['Template: BaseEquipment', ['Status']],
            ['Template: FurnaceTemplate', ['Burner1', 'Burner2', 'CombustionDashboard', 'System']]
        ]);
        // Child attributes are listed under their parent, with their own categories, and are not grouped.
        expect((await af.listAttributes({ database: 'Plant', elementTemplate: 'FurnaceTemplate', parentAttribute: 'Burner1' })).map((child) => child.categories)).toEqual([[], [], []]);
    });
});
