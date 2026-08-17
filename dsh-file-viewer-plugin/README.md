# dsh-file-viewer-plugin

A [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/develop/basic/) bundle that lets the Web UI open a produced file in a right-side reader when [File Viewer](https://github.com/flyfish-dev/file-viewer) supports its extension.

![DeepSeek Harness 文件产物在右侧预览](docs/preview.png)

## What it does

- Replaces the produced-files turn-tail contribution at a higher chain priority (`-10`).
- Checks the produced path against File Viewer's `DEFAULT_SUPPORTED_EXTENSIONS`.
- Supported paths open a right-side `shell.overlay` panel; unsupported paths fall back to Harness's original Host `openFile` behavior.
- Streams preview bytes from `/api/dsh-file-viewer/file`.
- Resolves the path against the named live session's `cwd`, then requires the final **realpath** to remain under that workspace. Symlink escapes, arbitrary absolute paths, directories, and files over the size limit are rejected.
- Supports normal and Range responses so PDF/media fetchers can stream.

The plugin intentionally changes the produced-file chips shown at the end of a turn. Markdown inline-code mentions continue to use the built-in `chatFileMentions` service.

## Install into a Harness profile

From a checkout:

```sh
npm install
npm run build
dsh plugin --profile web add ./dsh-file-viewer-plugin
dsh --profile web
```

The package carries both plugin halves required by a Harness Web bundle:

- `.` — the Node half, exported as `lib/index.js`;
- `./client` — the browser half, declared by `dsh.client` and exported as `lib/client.js`;
- `cordis.patch.yml` — the installable bundle layer.

For source development, build the browser bundle after every client change:

```sh
npm run build
```

Git installs run the package's `prepare` build. With pnpm 10+, authorize that build in the profile's `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  dsh-file-viewer-plugin: true
`` 

## Choose a File Viewer runtime

File Viewer's renderers and WASM/worker assets are intentionally not bundled into this plugin.

### Private/local runtime (recommended)

Install the full runtime beside the plugin:

```sh
dsh plugin --profile web add @file-viewer/web-full@2.2.9
```

Then use [`examples/local-runtime.patch.yml`](examples/local-runtime.patch.yml) values. The Node half serves the installed package's `dist/` from `/dsh-file-viewer/runtime/`.

If you use a source checkout of Harness with a linked plugin, make sure `@file-viewer/web-full` is resolvable from either this package or the active profile directory.

### CDN runtime

After installing this bundle, apply [`examples/cdn-runtime.patch.yml`](examples/cdn-runtime.patch.yml) as a profile or `--patch` overlay:

```sh
pnpm dsh --profile web --patch /absolute/path/to/dsh-file-viewer-plugin/examples/cdn-runtime.patch.yml
```

The preview file itself is always fetched from your Harness origin; only renderer code and static runtime assets come from the configured host. `unpkg` is used in the example because the current `2.2.9` jsDelivr edge response is not executable.

## Configuration

The Schemastery schema is exported by the Node half:

| Key | Default | Meaning |
| --- | ---: | --- |
| `maxFileSizeMb` | `100` | Maximum size served to the browser viewer. |
| `serveRuntime` | `true` | Whether the local `/dsh-file-viewer/runtime*` routes are enabled. |
| `runtimeUrl` | `/dsh-file-viewer/runtime.js` | Browser runtime script URL. Root-relative or `http(s)`. |
| `assetBaseUrl` | `/dsh-file-viewer/runtime/` | Renderer/WASM/worker asset base URL. Root-relative or `http(s)`. |

The browser half reads these values from `/api/dsh-file-viewer/config`; Harness client bundles do not receive the Node plugin row's config directly.

## Development checks

```sh
npx tsc --noEmit
npm test
npm run build
```

The implementation was also exercised against the real Harness Web composition with a seeded produced-file turn: clicking `preview.md` opened the right-side panel, loaded the File Viewer web component, and rendered the Markdown content.
