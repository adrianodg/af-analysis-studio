import * as vscode from 'vscode';
import { absoluteAttributeReference, absoluteElementPath, relativeAttributeReference } from '../af/afPaths';
import { describeAttributeUse, findAttributeUses } from '../af/analysisLookup';
import type { AttributeUse } from '../af/analysisLookup';
import { describeGrouping, groupAttributes, groupingSetting, NO_GROUPING, parseGrouping, sortAttributes } from '../af/attributeGrouping';
import type { AttributeGroup, AttributeGrouping, AttributeGroupKey, AttributeTreeEntry } from '../af/attributeGrouping';
import type { AfAttributeInfo, AfElementInfo, AfElementTemplateInfo } from '../af/protocol';
import { errorMessage } from './afSession';
import type { AfSession } from './afSession';
import type { WorkspaceIndex } from '../workspace/workspaceIndex';
import { isPiAnalysisDocument } from './convert';
import type { LocationConverter } from './navigationProvider';

export type ElementNode =
    | { readonly kind: 'database'; readonly system: string; readonly database: string }
    | { readonly kind: 'element'; readonly info: AfElementInfo }
    | { readonly kind: 'templates' }
    | { readonly kind: 'template'; readonly info: AfElementTemplateInfo };

/** The element or element template whose attributes the Attributes view lists. */
export type AttributeOwner =
    | { readonly kind: 'element'; readonly path: string; readonly label: string; /** Element template of the element, or empty. */ readonly template: string }
    | { readonly kind: 'template'; readonly name: string; readonly label: string };

export interface AttributeNode {
    readonly kind: 'attribute';
    readonly owner: AttributeOwner;
    readonly info: AfAttributeInfo;
}

/** A `Category: …` or `Template: …` folder of the Group by setting. */
export interface AttributeGroupNode {
    readonly kind: 'group';
    readonly owner: AttributeOwner;
    readonly group: AttributeGroup;
    /** Stable tree id, so a folder keeps its expanded state when the view refreshes. */
    readonly id: string;
}

export type AttributeTreeNode = AttributeNode | AttributeGroupNode;

const GROUP_BY_SETTING = 'attributeGroupBy';

function ownerKey(owner: AttributeOwner): string {
    return owner.kind === 'element' ? `element:${owner.path}` : `template:${owner.name}`;
}

function sameOwner(a: AttributeOwner, b: AttributeOwner): boolean {
    return ownerKey(a).toLowerCase() === ownerKey(b).toLowerCase();
}

function readGrouping(): AttributeGrouping {
    return parseGrouping(vscode.workspace.getConfiguration('piAnalysis.af').get<unknown>(GROUP_BY_SETTING));
}

function reportBrowseError(output: vscode.OutputChannel, error: unknown): void {
    output.appendLine(`[af] ${errorMessage(error)}`);
    void vscode.window.showErrorMessage(`PI AF: ${errorMessage(error)}`);
}

/** Database, element hierarchy and element templates, loaded one level at a time. */
export class AfElementsProvider implements vscode.TreeDataProvider<ElementNode> {
    private readonly changed = new vscode.EventEmitter<ElementNode | undefined>();

    public readonly onDidChangeTreeData = this.changed.event;

    public constructor(
        private readonly session: AfSession,
        private readonly output: vscode.OutputChannel
    ) {}

    public refresh(): void {
        this.changed.fire(undefined);
    }

    public getTreeItem(node: ElementNode): vscode.TreeItem {
        switch (node.kind) {
            case 'database': {
                const item = new vscode.TreeItem(node.database, vscode.TreeItemCollapsibleState.Expanded);

                item.description = node.system;
                item.iconPath = new vscode.ThemeIcon('database');
                item.contextValue = 'afDatabase';

                return item;
            }
            case 'element': {
                const item = new vscode.TreeItem(
                    node.info.name,
                    node.info.hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
                );

                item.description = node.info.template;
                item.tooltip = [node.info.path, node.info.description].filter((line) => line !== '').join('\n');
                item.iconPath = new vscode.ThemeIcon('symbol-class');
                item.contextValue = 'afElement';

                return item;
            }
            case 'templates': {
                const item = new vscode.TreeItem('Element Templates', vscode.TreeItemCollapsibleState.Collapsed);

                item.iconPath = new vscode.ThemeIcon('library');
                item.contextValue = 'afTemplates';

                return item;
            }
            case 'template': {
                const item = new vscode.TreeItem(node.info.name, vscode.TreeItemCollapsibleState.None);
                const count = node.info.analysisTemplateCount;

                item.description = count === 0 ? '' : `${count} ${count === 1 ? 'analysis' : 'analyses'}`;
                item.tooltip = [node.info.description, node.info.baseTemplate ? `Base template: ${node.info.baseTemplate}` : ''].filter((line) => line !== '').join('\n');
                item.iconPath = new vscode.ThemeIcon('symbol-interface');
                item.contextValue = count > 0 ? 'afTemplate.withAnalyses' : 'afTemplate';

                return item;
            }
        }
    }

    public async getChildren(node?: ElementNode): Promise<ElementNode[]> {
        const af = this.session.current;

        if (!af) {
            return [];
        }

        try {
            if (!node) {
                return [{ kind: 'database', system: af.system, database: af.database }];
            }

            switch (node.kind) {
                case 'database':
                    return [...(await af.connection.listElements(af.database)).map((info): ElementNode => ({ kind: 'element', info })), { kind: 'templates' }];
                case 'element':
                    return (await af.connection.listElements(af.database, node.info.path)).map((info) => ({ kind: 'element', info }));
                case 'templates':
                    return (await af.connection.listElementTemplates(af.database)).map((info) => ({ kind: 'template', info }));
                case 'template':
                    return [];
            }
        } catch (error: unknown) {
            reportBrowseError(this.output, error);

            return [];
        }
    }
}

/**
 * Attributes of the element or template selected in the Elements view, with
 * their child attributes, optionally grouped by category and/or template.
 */
export class AfAttributesProvider implements vscode.TreeDataProvider<AttributeTreeNode> {
    private readonly changed = new vscode.EventEmitter<AttributeTreeNode | undefined>();
    private owner: AttributeOwner | undefined;
    private groupingValue: AttributeGrouping = NO_GROUPING;
    /** Top-level attributes of the current owner, kept so a new grouping needs no server round trip. */
    private topLevel: { readonly owner: AttributeOwner; readonly attributes: Promise<AfAttributeInfo[]> } | undefined;

    public readonly onDidChangeTreeData = this.changed.event;

    public constructor(
        private readonly session: AfSession,
        private readonly output: vscode.OutputChannel
    ) {}

    public get currentOwner(): AttributeOwner | undefined {
        return this.owner;
    }

    public get grouping(): AttributeGrouping {
        return this.groupingValue;
    }

    public setOwner(owner: AttributeOwner | undefined): void {
        this.owner = owner;
        this.topLevel = undefined;
        this.changed.fire(undefined);
    }

    /** Regroups the attributes already listed; does not read the server again. */
    public setGrouping(grouping: AttributeGrouping): void {
        this.groupingValue = grouping;
        this.changed.fire(undefined);
    }

    public refresh(): void {
        this.topLevel = undefined;
        this.changed.fire(undefined);
    }

    public getTreeItem(node: AttributeTreeNode): vscode.TreeItem {
        if (node.kind === 'group') {
            const { group } = node;
            const item = new vscode.TreeItem(group.label, vscode.TreeItemCollapsibleState.Collapsed);

            item.id = node.id;
            item.description = `${group.attributeCount}`;
            item.tooltip = `${group.attributeCount} ${group.attributeCount === 1 ? 'attribute' : 'attributes'}`;
            item.iconPath = new vscode.ThemeIcon(group.by === 'category' ? 'folder' : 'symbol-interface');
            item.contextValue = 'afAttributeGroup';

            return item;
        }

        const { info } = node;
        const item = new vscode.TreeItem(info.name, info.hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        const tooltip = new vscode.MarkdownString();

        tooltip.appendText(`${info.path}\n`);

        for (const [label, value] of [
            ['Type', info.type],
            ['UOM', info.uom],
            ['Data reference', info.dataReference],
            ['Configuration', info.configString],
            ['Defined by', info.template],
            ['Categories', info.categories.join(', ')],
            ['Description', info.description]
        ] as const) {
            if (value !== '') {
                tooltip.appendMarkdown(`\n\n**${label}:** `);
                tooltip.appendText(value);
            }
        }

        item.description = [info.type, info.uom].filter((part) => part !== '').join(' · ');
        item.tooltip = tooltip;
        item.iconPath = new vscode.ThemeIcon(info.dataReference === '' ? 'symbol-field' : 'tag');
        // Templates have no element, so only a relative reference can be inserted.
        item.contextValue = node.owner.kind === 'element' ? 'afAttribute.element' : 'afAttribute.template';

        return item;
    }

    public async getChildren(node?: AttributeTreeNode): Promise<AttributeTreeNode[]> {
        const af = this.session.current;
        const owner = node?.owner ?? this.owner;

        if (!af || !owner) {
            return [];
        }

        if (node?.kind === 'group') {
            return this.toNodes(node.group.children, owner, node.id);
        }

        try {
            if (!node) {
                return this.toNodes(groupAttributes(await this.topLevelAttributes(owner), this.groupingValue), owner, `attributes:${ownerKey(owner)}`);
            }

            // Child attributes are never grouped: they stay under their parent.
            const attributes = await af.connection.listAttributes({
                database: af.database,
                ...(owner.kind === 'element' ? { elementPath: owner.path } : { elementTemplate: owner.name }),
                parentAttribute: node.info.path
            });

            return sortAttributes(attributes).map((info) => ({ kind: 'attribute', owner, info }));
        } catch (error: unknown) {
            reportBrowseError(this.output, error);

            return [];
        }
    }

    private topLevelAttributes(owner: AttributeOwner): Promise<AfAttributeInfo[]> {
        const af = this.session.current;

        if (!af) {
            return Promise.resolve([]);
        }

        if (this.topLevel && sameOwner(this.topLevel.owner, owner)) {
            return this.topLevel.attributes;
        }

        const attributes = af.connection.listAttributes({
            database: af.database,
            ...(owner.kind === 'element' ? { elementPath: owner.path } : { elementTemplate: owner.name })
        });
        const entry = { owner, attributes };

        this.topLevel = entry;
        // A failed listing is not kept, so the next expansion tries the server again.
        attributes.catch(() => {
            if (this.topLevel === entry) {
                this.topLevel = undefined;
            }
        });

        return attributes;
    }

    private toNodes(entries: readonly AttributeTreeEntry[], owner: AttributeOwner, parentId: string): AttributeTreeNode[] {
        return entries.map((entry): AttributeTreeNode =>
            entry.kind === 'attribute'
                ? { kind: 'attribute', owner, info: entry.info }
                : { kind: 'group', owner, group: entry, id: `${parentId}/${entry.by}:${entry.name.toLowerCase()}` }
        );
    }
}

/** The PI System Explorer "Group by: ☐ Category ☐ Template" check boxes, as a multi-select pick. */
async function pickGrouping(current: AttributeGrouping): Promise<void> {
    const items: (vscode.QuickPickItem & { readonly key: AttributeGroupKey })[] = [
        {
            key: 'category',
            label: 'Category',
            description: 'A folder per attribute category; an attribute with several categories appears in each',
            picked: current.category
        },
        {
            key: 'template',
            label: 'Template',
            description: 'A folder per element template that defines the attribute',
            picked: current.template
        }
    ];
    const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        title: 'Group attributes by',
        placeHolder: 'Check Category, Template or both. Clear both for a flat list.'
    });

    if (!picked) {
        return;
    }

    const grouping: AttributeGrouping = { category: picked.some((item) => item.key === 'category'), template: picked.some((item) => item.key === 'template') };
    const configuration = vscode.workspace.getConfiguration('piAnalysis.af');
    const inspected = configuration.inspect<unknown>(GROUP_BY_SETTING);
    // Change the value where it is set, so a workspace value does not hide the change.
    const target =
        inspected?.workspaceFolderValue !== undefined
            ? vscode.ConfigurationTarget.WorkspaceFolder
            : inspected?.workspaceValue !== undefined
              ? vscode.ConfigurationTarget.Workspace
              : vscode.ConfigurationTarget.Global;

    await configuration.update(GROUP_BY_SETTING, groupingSetting(grouping), target);
}

/** Inserts text at every cursor of the active analysis editor; without one, copies it to the clipboard. */
async function insertReference(text: string): Promise<void> {
    const editor = vscode.window.activeTextEditor;

    if (!editor || !isPiAnalysisDocument(editor.document)) {
        await vscode.env.clipboard.writeText(text);
        void vscode.window.showInformationMessage(`No analysis editor is active. Copied ${text} to the clipboard.`);
        return;
    }

    await editor.edit((builder) => {
        for (const selection of editor.selections) {
            builder.replace(selection, text);
        }
    });
    // Leave each cursor after the inserted reference, ready to keep typing.
    editor.selections = editor.selections.map((selection) => new vscode.Selection(selection.end, selection.end));
    await vscode.window.showTextDocument(editor.document, editor.viewColumn);
}

interface AttributeUseItem extends vscode.QuickPickItem {
    readonly use: AttributeUse;
}

/**
 * Opens the extracted analysis that writes the attribute (its output mapping)
 * or reads it. With several, the user picks one; writers are listed first.
 */
async function goToAnalysis(session: AfSession, navigation: AfExplorerNavigation, node: AttributeNode): Promise<void> {
    const af = session.current;

    if (!af) {
        return;
    }

    const { owner, info } = node;
    const uses = findAttributeUses(navigation.index, {
        database: af.database,
        elementTemplates: [owner.kind === 'element' ? owner.template : owner.name, info.template],
        attributePath: info.path,
        ...(owner.kind === 'element' ? { absolute: { system: af.system, elementPath: owner.path } } : {})
    });

    if (uses.length === 0) {
        void vscode.window.showInformationMessage(
            `No extracted analysis in this workspace writes or reads '${info.path}'. Extract the analysis templates of ${owner.label} to find it.`
        );
        return;
    }

    const open = async (use: AttributeUse): Promise<void> => {
        const location = await navigation.locations.toVsLocation({ uri: use.uri, range: use.range });

        await vscode.window.showTextDocument(location.uri, { selection: location.range, preview: false });
    };
    const [only] = uses;

    if (uses.length === 1 && only) {
        await open(only);
        return;
    }

    const items = uses.map(
        (use): AttributeUseItem => ({
            label: vscode.workspace.asRelativePath(vscode.Uri.parse(use.uri), false).replace(/\.piafexp$/i, ''),
            description: describeAttributeUse(use),
            iconPath: new vscode.ThemeIcon(use.role === 'output' ? 'arrow-left' : 'arrow-right'),
            use
        })
    );
    const picked = await vscode.window.showQuickPick(items, {
        title: `Analyses using '${info.path}'`,
        placeHolder: 'Analyses that write the attribute are listed first',
        matchOnDescription: true
    });

    if (picked) {
        await open(picked.use);
    }
}

/** What "Go to Analysis" needs to find and open extracted analyses. */
export interface AfExplorerNavigation {
    readonly index: WorkspaceIndex;
    readonly locations: LocationConverter;
}

export interface AfExplorer {
    readonly disposables: vscode.Disposable[];
    readonly attributes: AfAttributesProvider;
}

/** `onReload` runs with "Reload Elements and Attributes", after the views are told to read the server again. */
export function registerAfExplorer(
    session: AfSession,
    output: vscode.OutputChannel,
    navigation: AfExplorerNavigation,
    onReload: () => void = () => undefined
): AfExplorer {
    const elements = new AfElementsProvider(session, output);
    const attributes = new AfAttributesProvider(session, output);
    const elementsView = vscode.window.createTreeView('piAnalysis.afElements', { treeDataProvider: elements, showCollapseAll: true });
    const attributesView = vscode.window.createTreeView('piAnalysis.afAttributes', { treeDataProvider: attributes, showCollapseAll: true });
    const describeOwner = (): void => {
        const owner = attributes.currentOwner;
        const grouping = describeGrouping(attributes.grouping);

        attributesView.description = [owner?.label ?? '', grouping === '' ? '' : `grouped by ${grouping}`].filter((part) => part !== '').join(' · ');
        attributesView.message = owner ? '' : 'Select an element or an element template to list its attributes.';
    };

    attributes.setGrouping(readGrouping());
    describeOwner();

    return {
        attributes,
        disposables: [
            elementsView,
            attributesView,
            session.onDidChange(() => {
                attributes.setOwner(undefined);
                describeOwner();
                elements.refresh();
            }),
            elementsView.onDidChangeSelection((event) => {
                const node = event.selection[0];

                if (node?.kind === 'element') {
                    attributes.setOwner({ kind: 'element', path: node.info.path, label: node.info.name, template: node.info.template });
                } else if (node?.kind === 'template') {
                    attributes.setOwner({ kind: 'template', name: node.info.name, label: `${node.info.name} (template)` });
                } else {
                    return;
                }

                describeOwner();
            }),
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration(`piAnalysis.af.${GROUP_BY_SETTING}`)) {
                    attributes.setGrouping(readGrouping());
                    describeOwner();
                }
            }),
            vscode.commands.registerCommand('piAnalysis.af.groupAttributes', () => pickGrouping(attributes.grouping)),
            vscode.commands.registerCommand('piAnalysis.af.refreshExplorer', () => {
                elements.refresh();
                attributes.refresh();
                onReload();
            }),
            vscode.commands.registerCommand('piAnalysis.af.insertRelative', async (node?: AttributeTreeNode) => {
                if (node?.kind === 'attribute') {
                    await insertReference(relativeAttributeReference(node.info.path));
                }
            }),
            vscode.commands.registerCommand('piAnalysis.af.insertAbsolute', async (node?: AttributeTreeNode) => {
                const af = session.current;

                if (node?.kind === 'attribute' && node.owner.kind === 'element' && af) {
                    await insertReference(absoluteAttributeReference(af.system, af.database, node.owner.path, node.info.path));
                }
            }),
            vscode.commands.registerCommand('piAnalysis.af.goToAnalysis', async (node?: AttributeTreeNode) => {
                if (node?.kind === 'attribute') {
                    await goToAnalysis(session, navigation, node);
                }
            }),
            vscode.commands.registerCommand('piAnalysis.af.copyElementPath', async (node?: ElementNode) => {
                const af = session.current;

                if (node?.kind === 'element' && af) {
                    await vscode.env.clipboard.writeText(absoluteElementPath(af.system, af.database, node.info.path));
                }
            })
        ]
    };
}
