import type { FunctionRegistry } from '../metadata/functionRegistry';
import { analyzeDocument } from './documentAnalysis';
import type { DocumentAnalysis, DocumentInput } from './documentAnalysis';

export type Analyzer = (input: DocumentInput, registry: FunctionRegistry) => DocumentAnalysis;

/**
 * Caches one analysis per document URI, keyed by document version. Any
 * consumer asking for the same URI and version receives the same object, so
 * tokenizing and parsing happen once per edit regardless of how many
 * providers run.
 */
export class DocumentAnalysisCache {
    private readonly entries = new Map<string, DocumentAnalysis>();
    private computations = 0;

    public constructor(
        private readonly registry: FunctionRegistry,
        private readonly analyzer: Analyzer = analyzeDocument
    ) {}

    public get(input: DocumentInput): DocumentAnalysis {
        const cached = this.entries.get(input.uri);

        if (cached?.version === input.version && cached.text.length === input.text.length) {
            return cached;
        }

        const analysis = this.analyzer(input, this.registry);

        this.computations += 1;

        // Never let an older version replace a newer cached result.
        if (!cached || cached.version <= input.version) {
            this.entries.set(input.uri, analysis);
        }

        return analysis;
    }

    /** Cached analysis for a URI, regardless of version. */
    public peek(uri: string): DocumentAnalysis | undefined {
        return this.entries.get(uri);
    }

    public invalidate(uri: string): void {
        this.entries.delete(uri);
    }

    public delete(uri: string): void {
        this.entries.delete(uri);
    }

    public clear(): void {
        this.entries.clear();
    }

    public get size(): number {
        return this.entries.size;
    }

    /** Number of analyses computed since creation (for tests and telemetry). */
    public get computationCount(): number {
        return this.computations;
    }
}

export interface Timers {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

const defaultTimers: Timers = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
    }
};

/**
 * Per-key debouncer. Scheduling a key again cancels its pending task, so only
 * the latest edit of a document is analysed.
 */
export class DebouncedScheduler {
    private readonly pending = new Map<string, unknown>();

    public constructor(private readonly timers: Timers = defaultTimers) {}

    public schedule(key: string, delayMs: number, task: () => void): void {
        this.cancel(key);

        const handle = this.timers.setTimeout(() => {
            this.pending.delete(key);
            task();
        }, delayMs);

        this.pending.set(key, handle);
    }

    public cancel(key: string): void {
        const handle = this.pending.get(key);

        if (handle !== undefined) {
            this.timers.clearTimeout(handle);
            this.pending.delete(key);
        }
    }

    public isPending(key: string): boolean {
        return this.pending.has(key);
    }

    public dispose(): void {
        for (const handle of this.pending.values()) {
            this.timers.clearTimeout(handle);
        }

        this.pending.clear();
    }
}

/**
 * True when an analysis still describes the live document. Providers check
 * this before publishing results computed asynchronously.
 */
export function isCurrentAnalysis(analysis: DocumentAnalysis, liveVersion: number): boolean {
    return analysis.version === liveVersion;
}
