import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BridgeAfConnection } from '../af/afConnection';
import type { AfConnection } from '../af/afConnection';
import type { FileStore } from '../af/extraction';
import type { ConnectResult } from '../af/protocol';

export interface ActiveAf {
    readonly connection: AfConnection;
    readonly system: string;
    readonly database: string;
    readonly user: string;
}

/** A connection to a PI System with no database selected. */
export interface ServerConnection {
    readonly connection: AfConnection;
    readonly system: string;
    /** Call when done. Ends the helper unless it belongs to the session. */
    release(): void;
}

const CONNECTED_CONTEXT = 'piAnalysis.af.connected';

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The connection to PI AF shared by the explorer views and the commands.
 * Nothing connects on activation: the helper starts when the user asks.
 */
export class AfSession implements vscode.Disposable {
    private active: ActiveAf | undefined;
    private readonly changed = new vscode.EventEmitter<void>();

    public readonly onDidChange = this.changed.event;

    public constructor(
        private readonly extensionPath: string,
        private readonly output: vscode.OutputChannel
    ) {}

    public get current(): ActiveAf | undefined {
        return this.active;
    }

    /** The current connection, or a new one made by asking the user. */
    public async ensure(): Promise<ActiveAf | undefined> {
        return this.active ?? this.connect();
    }

    /** The PI System of the current connection, or one the user picks. Never asks for a database. */
    public async ensureServer(): Promise<ServerConnection | undefined> {
        if (this.active) {
            return { connection: this.active.connection, system: this.active.system, release: () => undefined };
        }

        return this.open((connection, { system }) =>
            Promise.resolve({
                connection,
                system,
                release: () => {
                    connection.dispose();
                }
            })
        );
    }

    public async connect(): Promise<ActiveAf | undefined> {
        return this.open(async (connection, connected) => {
            const database = vscode.workspace.getConfiguration('piAnalysis.af').get<string>('database', '').trim() || (await this.pickDatabase(connection));

            if (database === undefined) {
                return undefined;
            }

            this.disconnect();
            this.active = { connection, system: connected.system, database, user: connected.user };
            this.output.appendLine(`[af] Connected to ${connected.system} / ${database}${connected.user ? ` as ${connected.user}` : ''}.`);
            void vscode.commands.executeCommand('setContext', CONNECTED_CONTEXT, true);
            this.changed.fire();

            return this.active;
        });
    }

    /** Starts a helper and connects it to a PI System. The helper is ended when `use` returns nothing or anything fails. */
    private async open<T>(use: (connection: AfConnection, connected: ConnectResult) => Promise<T | undefined>): Promise<T | undefined> {
        const helper = this.helperCommand();

        if (!helper) {
            return undefined;
        }

        const connection = new BridgeAfConnection({
            ...helper,
            log: (message) => {
                this.output.appendLine(message);
            }
        });

        try {
            const system = vscode.workspace.getConfiguration('piAnalysis.af').get<string>('system', '').trim() || (await this.pickSystem(connection));

            if (system === undefined) {
                connection.dispose();
                return undefined;
            }

            const connected = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `Connecting to PI System ${system === '' ? '(default)' : system}…` },
                () => connection.connect(system === '' ? undefined : system)
            );
            const result = await use(connection, connected);

            if (result === undefined) {
                connection.dispose();
            }

            return result;
        } catch (error: unknown) {
            connection.dispose();
            this.output.appendLine(`[af] Connection failed: ${errorMessage(error)}`);
            void vscode.window.showErrorMessage(`Cannot connect to PI AF: ${errorMessage(error)}`);

            return undefined;
        }
    }

    public disconnect(): void {
        if (!this.active) {
            return;
        }

        this.active.connection.dispose();
        this.active = undefined;
        void vscode.commands.executeCommand('setContext', CONNECTED_CONTEXT, false);
        this.changed.fire();
    }

    public dispose(): void {
        this.disconnect();
        this.changed.dispose();
    }

    private helperCommand(): { command: string; args: string[] } | undefined {
        // The helper is a program on this machine. Never start it for a workspace the user has not trusted.
        if (!vscode.workspace.isTrusted) {
            void vscode.window.showErrorMessage('PI AF commands are disabled in Restricted Mode. Trust this workspace to connect.');

            return undefined;
        }

        // Both settings are machine-scoped (package.json), so only the user's own settings can set them; read the user value
        // explicitly as well, so a workspace value can never start a program even in a VS Code that ignores the scope.
        const configuration = vscode.workspace.getConfiguration('piAnalysis.af');
        const configured = (configuration.inspect<string>('bridgePath')?.globalValue ?? '').trim();
        const args = configuration.inspect<string[]>('bridgeArgs')?.globalValue ?? [];

        if (configured !== '') {
            return { command: configured, args };
        }

        const bundled = path.join(this.extensionPath, 'bridge', 'bin', 'PiAfBridge.exe');

        if (process.platform !== 'win32' || !fs.existsSync(bundled)) {
            void vscode.window.showErrorMessage(
                process.platform === 'win32'
                    ? `The PI AF helper was not found at ${bundled}. Build it with "npm run build:bridge" or set piAnalysis.af.bridgePath.`
                    : 'Connecting to PI AF needs the PI AF SDK, which runs on Windows only. Set piAnalysis.af.bridgePath to use another helper.'
            );

            return undefined;
        }

        return { command: bundled, args };
    }

    /** The system name to connect to; empty for the machine default; `undefined` when cancelled. */
    private async pickSystem(connection: AfConnection): Promise<string | undefined> {
        const systems = await connection.listSystems();

        if (systems.length <= 1) {
            return systems[0]?.name ?? '';
        }

        const picked = await vscode.window.showQuickPick(
            systems.map((system) => ({ label: system.name, description: system.isDefault ? 'default' : '' })),
            { title: 'PI AF: Asset Server', placeHolder: 'Select the PI System (AF server) to connect to' }
        );

        return picked?.label;
    }

    private async pickDatabase(connection: AfConnection): Promise<string | undefined> {
        const databases = await connection.listDatabases();

        if (databases.length === 0) {
            throw new Error('The PI System has no AF database you can read.');
        }

        const picked = await vscode.window.showQuickPick(
            databases.map((database) => ({ label: database.name, description: database.description })),
            { title: 'PI AF: Database', placeHolder: 'Select the AF database' }
        );

        return picked?.label;
    }
}

/** Files of a workspace folder. An editor's unsaved text counts as the file's content, so it is never overwritten. */
export class WorkspaceFileStore implements FileStore {
    public constructor(public readonly root: vscode.Uri) {}

    /** The file's location. Throws for a path that would leave the workspace folder (`..`, absolute, backslashes). */
    public uri(relativePath: string): vscode.Uri {
        const segments = relativePath.split('/');

        if (relativePath.includes('\\') || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
            throw new Error(`Refusing the path "${relativePath}": it is not inside the workspace folder.`);
        }

        const uri = vscode.Uri.joinPath(this.root, ...segments);
        const rootPath = this.root.path.endsWith('/') ? this.root.path : `${this.root.path}/`;

        if (uri.scheme !== this.root.scheme || uri.authority !== this.root.authority || !uri.path.startsWith(rootPath)) {
            throw new Error(`Refusing the path "${relativePath}": it is not inside the workspace folder.`);
        }

        return uri;
    }

    public async read(relativePath: string): Promise<string | undefined> {
        const uri = this.uri(relativePath);
        const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString() && document.isDirty);

        if (open) {
            return open.getText();
        }

        try {
            return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
        } catch (error: unknown) {
            if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
                return undefined;
            }

            throw error;
        }
    }

    public async write(relativePath: string, text: string): Promise<void> {
        const uri = this.uri(relativePath);

        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    }
}

/** The workspace folder analyses are extracted into; asks when there are several. */
export async function pickExtractionRoot(): Promise<WorkspaceFileStore | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];

    if (folders.length === 0) {
        void vscode.window.showErrorMessage('Open a folder first: extracted analyses are saved in the workspace folder.');
        return undefined;
    }

    const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Folder that holds the extracted analyses' });

    return folder ? new WorkspaceFileStore(folder.uri) : undefined;
}
