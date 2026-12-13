# Building from source

## Prerequisites

| For | You need |
| --- | --- |
| Editor features (any OS) | Node.js 20 or later, npm, VS Code 1.85 or later, git. |
| The PI AF helper (Windows only) | Everything above, plus PI AF Client (PI System Explorer), which installs the PI AF SDK, and the .NET SDK 6 or later. The helper targets .NET Framework 4.8; install the .NET Framework 4.8 Developer Pack if the build reports missing reference assemblies. |

## Install

```sh
git clone https://github.com/adrianodg/af-analysis-studio.git
cd af-analysis-studio
npm ci
```

`npm ci` installs exactly the versions in `package-lock.json`. The extension
has no runtime dependencies; everything installed is a development tool.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` with `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. |
| `npm run lint` | ESLint (`typescript-eslint` strict, type-checked). Also forbids `vscode` imports outside `src/extension.ts` and `src/providers/**`. |
| `npm test` | vitest. Runs in plain Node; no VS Code and no PI System needed. |
| `npm run test:watch` | vitest in watch mode. |
| `npm run build` | esbuild bundles `src/extension.ts` into `dist/extension.js` (CommonJS, `vscode` external) with a source map. |
| `npm run watch` | Same, rebuilding on every change. |
| `npm run package` | Builds a minified bundle and packages a universal `.vsix`. |
| `npm run package:win` | Packages a `win32-x64` `.vsix` with the PI AF helper. Fails if the helper is not built. |
| `npm run vsce:ls` | Lists the files that would be packaged. |
| `npm run build:bridge` | Builds the C# helper into `bridge\bin\PiAfBridge.exe` (Windows). |

The full check, as run in CI:

```sh
npm ci && npm run typecheck && npm run lint && npm test && npm run build && npm run package
```

## Debug

1. Open the repository folder in VS Code.
2. Press **F5** (*Run Extension* in `.vscode/launch.json`). The
   `npm: build` task runs first.
3. In the Extension Development Host window, open a folder that contains
   `.piafexp` files, for example `test/fixtures`.

Breakpoints in `src/**/*.ts` work through the source map. Run
`npm run watch` in a terminal to rebuild while you edit, then reload the
host window (**Developer: Reload Window**).

Unit tests are the fastest loop for anything outside `src/providers`:
`npm run test:watch`, or the vitest extension for VS Code.

## Build the PI AF helper (Windows)

```bat
npm ci
npm run build:bridge
```

The build ends with `Build succeeded` and writes `bridge\bin\PiAfBridge.exe`.
If the PI AF SDK is not at
`%PIHOME%\AF\PublicAssemblies\4.0\OSIsoft.AFSDK.dll`, pass its location:

```bat
dotnet build bridge/PiAfBridge.csproj -c Release -p:AfSdkPath="C:\path\OSIsoft.AFSDK.dll"
```

`OSIsoft.AFSDK.dll` is referenced, never copied: `bridge\bin` must not contain
it. Quick check:

```bat
echo {"id":1,"method":"hello"} | bridge\bin\PiAfBridge.exe
```

prints one line with `"protocolVersion":1` and the AF SDK version. Then run
the [Windows checklist](windows-checklist.md).

## Package

There are two kinds of VSIX:

| VSIX | Built with | Contains | For |
| --- | --- | --- | --- |
| Universal | `npm run package` on a machine where `bridge\bin` is empty (for example CI) | Editor features. No helper. | Every platform. On Windows, PI AF features need `piAnalysis.af.bridgePath`. |
| `win32-x64` | `npm run build:bridge`, then `npm run package:win`, on Windows | Editor features and `bridge/bin/PiAfBridge.exe`. | Windows users of the PI AF features. |

The `files` list in `package.json` is the packaging allowlist (there is no
`.vscodeignore`), so local data in the working folder is never packaged.
Run `npm run vsce:ls` to see exactly what goes in. Note that a universal VSIX
built on a machine where the helper exists will include it, so build the
universal package where `bridge\bin` is empty.

When both are published to the Marketplace, VS Code on Windows x64 installs
the `win32-x64` package and every other platform installs the universal one.

## Install a VSIX locally

```sh
code --install-extension af-analysis-studio-0.3.0.vsix
```

or **Extensions: Install from VSIX...** in the Command Palette. Uninstall
any other copy of the extension first.
