import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { formatDocument } from '../src/formatter/formatter';
import { tokenize } from '../src/language/tokenizer';
import { createFunctionRegistry } from '../src/metadata/functionRegistry';
import { printLossless } from '../src/language/serializer';
import { analyzeDocument } from '../src/services/documentAnalysis';
import { completionsAt } from '../src/services/completion';
import { hoverAt } from '../src/services/hoverContent';
import { DocumentAnalysisCache } from '../src/services/documentAnalysisCache';
import { REPRESENTATIVE, registry } from './helpers';

const root = (relative: string): string => fileURLToPath(new URL(`../${relative}`, import.meta.url));

/**
 * Regression tests for defects found in the legacy JavaScript implementation.
 */
describe('legacy defect regressions', () => {
    it('#1 extension entry point has no module-scope editor code', () => {
        const source = readFileSync(root('src/extension.ts'), 'utf8');
        const file = ts.createSourceFile('extension.ts', source, ts.ScriptTarget.ES2022, true);
        const topLevel = file.statements.map((statement) => ts.SyntaxKind[statement.kind]);

        expect(topLevel.every((kind) => kind === 'ImportDeclaration' || kind === 'FunctionDeclaration')).toBe(true);
        expect(source).not.toMatch(/\beditor\b/);
        expect(existsSync(root('extension.js'))).toBe(false);
    });

    it('#2 the tokenizer has a named export that the formatter actually uses', () => {
        expect(typeof tokenize).toBe('function');
        expect(formatDocument('a:=1+2;')).toBe('a := 1 + 2;');
    });

    it('#3 formatting never converts single quotes to double quotes or back', () => {
        const input = `x := IF 'Valve|State' <> 'Open' AND 'Mode' = "Auto" THEN 1 ELSE 0;`;

        expect(formatDocument(input)).toBe(input);
    });

    it('#4 formatting works on statements, not lines', () => {
        const input = 'x := IF a\n  THEN 1\n  ELSE 2;\ny := Max(1,\n  2);';

        expect(formatDocument(input)).toBe('x := IF a THEN 1 ELSE 2;\ny := Max(1, 2);');
    });

    it('#5 the tokenizer understands :=, ;, <br>, || mappings and ranges', () => {
        const kinds = new Set(tokenize('// AnalysisRuleVariableMapping:\n// a||P|Q;\n<br>\na := 2 In (1...3);').map((t) => t.kind));

        for (const kind of ['MappingSeparator', 'HtmlBreak', 'Assign', 'Semicolon', 'Range'] as const) {
            expect(kinds.has(kind)).toBe(true);
        }
    });

    it('#6 providers share one cached analysis instead of re-tokenizing', () => {
        const cache = new DocumentAnalysisCache(registry);
        const input = { uri: 'file:///x.piafexp', version: 3, text: REPRESENTATIVE };

        for (let consumer = 0; consumer < 4; consumer += 1) {
            cache.get(input);
        }

        expect(cache.computationCount).toBe(1);
    });

    it('#7 the grammar highlights the exported header instead of //v and //o', () => {
        const grammar = readFileSync(root('syntaxes/pi-analysis.tmLanguage.json'), 'utf8');

        expect(grammar).toContain('AnalysisRuleVariableMapping');
        expect(grammar).not.toContain('^//v');
        expect(grammar).not.toContain('^//o');
    });

    it('#8 package.json points at the compiled bundle and defines the scripts', () => {
        const pkg = JSON.parse(readFileSync(root('package.json'), 'utf8')) as { main: string; scripts: Record<string, string> };

        expect(pkg.main).toBe('./dist/extension.js');

        for (const script of ['typecheck', 'lint', 'test', 'build', 'watch', 'package']) {
            expect(pkg.scripts[script]).toBeDefined();
        }

        expect(existsSync(root('.vscode/launch.json'))).toBe(true);
        expect(existsSync(root('launch.json'))).toBe(false);
    });

    it('keeps the language core independent from VS Code', () => {
        const coreDirs = ['src/language', 'src/semantics', 'src/formatter', 'src/metadata', 'src/services', 'src/workspace'];
        const offenders = coreDirs.flatMap((dir) =>
            readdirSync(root(dir))
                .filter((file) => file.endsWith('.ts'))
                .filter((file) => /from ['"]vscode['"]|require\(['"]vscode['"]\)/.test(readFileSync(root(`${dir}/${file}`), 'utf8')))
                .map((file) => `${dir}/${file}`)
        );

        expect(offenders).toEqual([]);
    });

    it('removed every legacy JavaScript source file', () => {
        for (const legacy of ['extension.js', 'parser/tokenizer.js', 'parser/parser.js', 'linter/linter.js', 'formatter/formatter.js', 'providers/hoverProvider.js']) {
            expect(existsSync(root(legacy))).toBe(false);
        }
    });

    it('packages only runtime assets, never local data such as confidential examples', () => {
        // Run vsce's JavaScript entry with Node: node_modules/.bin/vsce is a shell script that Windows cannot execute (it has vsce.cmd).
        const listing = execFileSync(process.execPath, [root('node_modules/@vscode/vsce/vsce'), 'ls', '--no-dependencies'], { cwd: root('.'), encoding: 'utf8' })
            .split(/\r?\n/)
            .map((line) => line.trim().replace(/\\/g, '/'))
            .filter((line) => line !== '' && !line.startsWith('npm '));
        const allowed = /^(dist\/extension\.js|function_reference\/[^/]+\.json|syntaxes\/pi-analysis\.tmLanguage\.json|language-configuration\.json|package\.json|README\.md|CHANGELOG\.md|LICENSE|NOTICE|media\/(pi-af\.svg|icon\.png)|bridge\/bin\/PiAfBridge\.exe(\.config)?)$/i;
        // dist/extension.js exists only after a build; CI and fresh clones run the tests first.
        const required = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'NOTICE', 'media/icon.png', ...(existsSync(root('dist/extension.js')) ? ['dist/extension.js'] : [])];

        expect(listing.filter((path) => !allowed.test(path))).toEqual([]);
        expect(required.filter((path) => !listing.includes(path))).toEqual([]);
        expect(listing.filter((path) => path.startsWith('function_reference/'))).toHaveLength(existsSync(root('function_reference')) ? readdirSync(root('function_reference')).filter((file) => file.toLowerCase().endsWith('.json')).length : 0);
        // The AF helper ships as the built program only: no C# sources, no AF SDK assemblies.
        expect(listing.filter((path) => /\.(cs|csproj|dll|pdb)$/i.test(path))).toEqual([]);
        // vsce package refuses a .vscodeignore next to a package.json "files" allowlist.
        expect(existsSync(root('.vscodeignore'))).toBe(false);
    }, 30_000);
});


describe('security regressions', () => {
    interface Manifest {
        capabilities?: { untrustedWorkspaces?: { supported?: unknown; restrictedConfigurations?: unknown } };
        contributes: {
            configuration: { properties: Record<string, { scope?: string }> };
            commands: { command: string; enablement?: string }[];
        };
    }

    const manifest = JSON.parse(readFileSync(root('package.json'), 'utf8')) as Manifest;
    const helperSettings = ['piAnalysis.af.bridgePath', 'piAnalysis.af.bridgeArgs'];

    it('S1 a workspace cannot choose the program that Connect starts', () => {
        for (const setting of helperSettings) {
            expect(manifest.contributes.configuration.properties[setting]?.scope).toBe('machine');
        }

        expect(manifest.capabilities?.untrustedWorkspaces?.supported).toBe('limited');
        expect(manifest.capabilities?.untrustedWorkspaces?.restrictedConfigurations).toEqual(helperSettings);

        // The session reads only the user's own value, never a workspace or folder value.
        const session = readFileSync(root('src/providers/afSession.ts'), 'utf8');

        expect(session).toMatch(/vscode\.workspace\.isTrusted/);
        expect(session).toMatch(/inspect<string>\('bridgePath'\)\?\.globalValue/);
        expect(session).toMatch(/inspect<string\[\]>\('bridgeArgs'\)\?\.globalValue/);
        expect(session).not.toMatch(/get<string>\('bridgePath'/);
    });

    it('S1 every PI AF command is disabled in an untrusted workspace', () => {
        const afCommands = manifest.contributes.commands.filter((command) => command.command.startsWith('piAnalysis.af.'));

        expect(afCommands.length).toBeGreaterThan(10);
        expect(afCommands.filter((command) => command.enablement !== 'isWorkspaceTrusted').map((command) => command.command)).toEqual([]);
    });
});

describe('confidential data', () => {
    it('keeps names from local plant data out of every tracked file', () => {
        let tracked: string[];

        try {
            tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root('.'), encoding: 'utf8' }).split('\0').filter((path) => path !== '');
        } catch {
            // Not a git checkout (for example an unpacked source archive): nothing to check.
            return;
        }

        // Local folders that are never committed, and naming patterns from real plant data that the examples must not reuse.
        const forbidden = /Pair[0-9]|B1Comb|_dg\b|[Mm]elter|confidential_examples|af_database_connection/;
        const skip = new Set(['.gitignore', 'test/regressions.test.ts', 'package-lock.json']);
        const hits = tracked
            .filter((path) => !skip.has(path) && !path.startsWith('function_reference/') && existsSync(root(path)))
            .filter((path) => forbidden.test(readFileSync(root(path), 'utf8')));

        expect(hits).toEqual([]);
    });
});

describe('function reference is optional (L1)', () => {
    // function_reference/ holds AVEVA documentation text. Removing the folder must never need a code change.
    it.each(['empty', 'missing'])('works with an %s function_reference folder', (state) => {
        const parent = mkdtempSync(join(tmpdir(), 'af-analysis-studio-'));
        const directory = join(parent, 'function_reference');

        try {
            if (state === 'empty') {
                execFileSync(process.execPath, ['-e', `require('node:fs').mkdirSync(${JSON.stringify(directory)})`]);
            }

            const empty = createFunctionRegistry(directory);

            expect(empty.size).toBe(0);
            expect(empty.issues).toHaveLength(state === 'missing' ? 1 : 0);

            const analysis = analyzeDocument({ uri: 'file:///w/Db/T/A.piafexp', version: 1, text: REPRESENTATIVE }, empty);
            const all = [...analysis.syntaxDiagnostics, ...analysis.semanticDiagnostics];

            // Without documentation no call can be judged unknown, so none is reported, and nothing else changes.
            expect(all.filter((diagnostic) => diagnostic.code === 'undefined-function')).toEqual([]);
            expect(all.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
            expect(analysis.mappings.links).toHaveLength(7);
            expect(printLossless(analysis.document)).toBe(REPRESENTATIVE);
            expect(formatDocument(REPRESENTATIVE)).toBe(formatDocument(REPRESENTATIVE));
            // Time arguments are still recognised from the built-in table in src/metadata.
            expect(empty.roleOf('TimeGT', 1)).toBe(registry.roleOf('TimeGT', 1));

            for (let offset = 0; offset <= REPRESENTATIVE.length; offset += 7) {
                hoverAt(analysis, offset, empty);
                completionsAt(analysis, offset, empty);
            }
        } finally {
            rmSync(parent, { recursive: true, force: true });
        }
    });
});
