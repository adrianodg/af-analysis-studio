import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { parseResponseLine } from './protocol';

export type BridgeErrorCode =
    /** The helper could not be started (missing file, not executable). */
    | 'spawnFailed'
    /** The helper process ended while a request was waiting. */
    | 'bridgeExited'
    | 'timeout'
    | 'disposed'
    /** Any other value is an error code reported by the helper itself. */
    | (string & {});

export class BridgeError extends Error {
    public constructor(
        public readonly code: BridgeErrorCode,
        message: string
    ) {
        super(message);
        this.name = 'BridgeError';
    }
}

export interface BridgeClientOptions {
    readonly command: string;
    readonly args?: readonly string[];
    readonly cwd?: string;
    /** Default time a request may take before it fails with `timeout`. */
    readonly requestTimeoutMs?: number;
    readonly log?: (message: string) => void;
}

interface PendingRequest {
    readonly method: string;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: BridgeError) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const STDERR_TAIL_LINES = 5;

/**
 * Runs the AF helper as a child process and exchanges JSON lines with it.
 * The process starts on the first request and is started again after it
 * exits, so one crashed request does not end the session.
 */
export class BridgeClient {
    private child: ChildProcessWithoutNullStreams | undefined;
    private readonly pending = new Map<number, PendingRequest>();
    private nextId = 1;
    private stdoutBuffer = '';
    private stderrTail: string[] = [];
    private disposed = false;
    private starts = 0;

    public constructor(private readonly options: BridgeClientOptions) {}

    /** Number of times the helper has been started. Changes after a restart, when helper-side state is gone. */
    public get generation(): number {
        return this.starts;
    }

    public get running(): boolean {
        return this.child !== undefined;
    }

    public request(method: string, params: unknown = {}, timeoutMs?: number): Promise<unknown> {
        if (this.disposed) {
            return Promise.reject(new BridgeError('disposed', 'The AF helper connection was closed.'));
        }

        let child: ChildProcessWithoutNullStreams;

        try {
            child = this.ensureStarted();
        } catch (error: unknown) {
            return Promise.reject(new BridgeError('spawnFailed', `Cannot start the AF helper "${this.options.command}": ${describe(error)}`));
        }

        const id = this.nextId++;
        const limit = timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

        return new Promise<unknown>((resolve, reject) => {
            const timer = setTimeout(() => {
                // A late answer finds no pending entry and is dropped.
                this.pending.delete(id);
                reject(new BridgeError('timeout', `The AF helper did not answer "${method}" within ${limit} ms.`));
            }, limit);

            this.pending.set(id, { method, resolve, reject, timer });
            child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
        });
    }

    public dispose(): void {
        this.disposed = true;
        this.failAll(new BridgeError('disposed', 'The AF helper connection was closed.'));
        this.child?.kill();
        this.child = undefined;
    }

    private ensureStarted(): ChildProcessWithoutNullStreams {
        if (this.child) {
            return this.child;
        }

        const child = spawn(this.options.command, [...(this.options.args ?? [])], {
            ...(this.options.cwd !== undefined ? { cwd: this.options.cwd } : {}),
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        });

        this.child = child;
        this.starts += 1;
        this.stdoutBuffer = '';
        this.stderrTail = [];
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            this.onStdout(chunk);
        });
        child.stderr.on('data', (chunk: string) => {
            this.onStderr(chunk);
        });
        // Writing to a helper that has just died raises EPIPE here; the exit handler reports it.
        child.stdin.on('error', () => undefined);
        child.on('error', (error) => {
            this.onEnded(child, new BridgeError('spawnFailed', `Cannot start the AF helper "${this.options.command}": ${error.message}`));
        });
        child.on('exit', (code, signal) => {
            const reason = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
            const tail = this.stderrTail.length > 0 ? ` Last output: ${this.stderrTail.join(' | ')}` : '';

            this.onEnded(child, new BridgeError('bridgeExited', `The AF helper stopped (${reason}).${tail}`));
        });

        return child;
    }

    private onStdout(chunk: string): void {
        this.stdoutBuffer += chunk;

        let newline = this.stdoutBuffer.indexOf('\n');

        while (newline >= 0) {
            const line = this.stdoutBuffer.slice(0, newline);

            this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
            this.onLine(line);
            newline = this.stdoutBuffer.indexOf('\n');
        }
    }

    private onLine(line: string): void {
        if (line.trim() === '') {
            return;
        }

        const response = parseResponseLine(line);

        if (!response) {
            this.options.log?.(`[bridge] Ignored unexpected output: ${line.trim().slice(0, 200)}`);
            return;
        }

        const request = this.pending.get(response.id);

        if (!request) {
            return;
        }

        this.pending.delete(response.id);
        clearTimeout(request.timer);

        if (response.ok) {
            request.resolve(response.result);
        } else {
            request.reject(new BridgeError(response.code, response.message));
        }
    }

    private onStderr(chunk: string): void {
        for (const line of chunk.split(/\r?\n/)) {
            if (line.trim() === '') {
                continue;
            }

            this.options.log?.(`[bridge] ${line}`);
            this.stderrTail.push(line.trim());

            if (this.stderrTail.length > STDERR_TAIL_LINES) {
                this.stderrTail.shift();
            }
        }
    }

    private onEnded(child: ChildProcessWithoutNullStreams, error: BridgeError): void {
        // `error` and `exit` can both fire for one process; only the first one counts.
        if (this.child !== child) {
            return;
        }

        this.child = undefined;
        this.failAll(error);
    }

    private failAll(error: BridgeError): void {
        const requests = [...this.pending.values()];

        this.pending.clear();

        for (const request of requests) {
            clearTimeout(request.timer);
            request.reject(error);
        }
    }
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
