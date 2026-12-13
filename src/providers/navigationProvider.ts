import * as vscode from 'vscode';
import { LineMap } from '../language/source';
import type { SourceRange } from '../language/source';
import type { DocumentAnalysisCache } from '../services/documentAnalysisCache';
import { definitionsAt, referencesAt } from '../services/navigation';
import type { Location } from '../services/navigation';
import type { WorkspaceIndex } from '../workspace/workspaceIndex';
import { toInput, toOffset, toVsRange } from './convert';

/**
 * Converts core locations to VS Code locations. Ranges in other documents
 * use those documents' cached analyses (open files) or their text on disk.
 */
export class LocationConverter {
    private readonly diskLineMaps = new Map<string, LineMap>();

    public constructor(private readonly cache: DocumentAnalysisCache) {}

    public async toVsLocation(location: Location): Promise<vscode.Location> {
        const uri = vscode.Uri.parse(location.uri);
        const lineMap = this.cache.peek(location.uri)?.lineMap ?? (await this.diskLineMap(uri));

        return new vscode.Location(uri, toVsRange(lineMap, location.range));
    }

    public async toVsLocations(locations: readonly Location[]): Promise<vscode.Location[]> {
        return Promise.all(locations.map((location) => this.toVsLocation(location)));
    }

    public forget(uri: string): void {
        this.diskLineMaps.delete(uri);
    }

    public rangeIn(lineMap: LineMap, range: SourceRange): vscode.Range {
        return toVsRange(lineMap, range);
    }

    private async diskLineMap(uri: vscode.Uri): Promise<LineMap> {
        const key = uri.toString();
        const cached = this.diskLineMaps.get(key);

        if (cached) {
            return cached;
        }

        const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === key);
        const text = open ? open.getText() : new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
        const lineMap = new LineMap(text);

        this.diskLineMaps.set(key, lineMap);

        return lineMap;
    }
}

export class PiAnalysisDefinitionProvider implements vscode.DefinitionProvider {
    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly index: WorkspaceIndex,
        private readonly locations: LocationConverter
    ) {}

    public async provideDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location[]> {
        const analysis = this.cache.get(toInput(document));

        return this.locations.toVsLocations(definitionsAt(analysis, toOffset(analysis, position), this.index));
    }
}

export class PiAnalysisReferenceProvider implements vscode.ReferenceProvider {
    public constructor(
        private readonly cache: DocumentAnalysisCache,
        private readonly index: WorkspaceIndex,
        private readonly locations: LocationConverter
    ) {}

    public async provideReferences(document: vscode.TextDocument, position: vscode.Position, context: vscode.ReferenceContext): Promise<vscode.Location[]> {
        const analysis = this.cache.get(toInput(document));

        return this.locations.toVsLocations(referencesAt(analysis, toOffset(analysis, position), context.includeDeclaration, this.index));
    }
}
