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

This package is a Harness **bundle**, not a standalone application. A runnable Web profile must compose:

1. `@deepseek-ai/dsh-base` — inserted automatically when `dsh plugin` creates a profile;
2. `@deepseek-ai/dsh-web-app` — the Web surface;
3. `dsh-file-viewer-plugin` — this preview bundle.

The commands below use a new profile named `file-viewer`.

Use the `@deepseek-ai/dsh-web-app` version matching your installed Harness release; at packaging-verification time, the `next` dist-tag resolved to `0.1.0-rc.7`.

### From a local checkout

Build first: a local directory is linked by pnpm, so its `prepare` lifecycle must not be relied upon to create `lib/`.

```sh
npm install
npm run build
dsh plugin --profile file-viewer add @deepseek-ai/dsh-web-app@next
dsh plugin --profile file-viewer add .
dsh --profile file-viewer --dump-config
```

The dump must contain a `# == dsh-file-viewer-plugin` layer with the `dsh-file-viewer` row.

Depending on the pnpm version and registry state, installing `dsh-web-app` can ask you to review another dependency build such as `koffi`. Put the exact key printed by pnpm under `allowBuilds` in that profile's `pnpm-workspace.yaml`, then rerun the failed `dsh plugin` command.

### From GitHub

Git installation follows the official Harness publish flow: the source is fetched, the package's `prepare` script builds `lib/`, and pnpm requires explicit authorization before running that script.

```sh
dsh plugin --profile file-viewer add @deepseek-ai/dsh-web-app@next
dsh plugin --profile file-viewer add github:liangxp1990/dsh-file-viewer-plugin#<commit-sha>
```

The second command is expected to fail the first time with a package-specific `allowBuilds` key. Add the exact key printed by pnpm — for example:

```yaml
allowBuilds:
  dsh-file-viewer-plugin@https://codeload.github.com/liangxp1990/dsh-file-viewer-plugin/tar.gz/<commit-sha>: true
```

Then rerun the same `dsh plugin ... add github:...` command. Pinning `<commit-sha>` is intentional: authorizing a build means allowing that source to execute on your machine during installation.

### From a tarball

A packed tarball already contains the built output and needs no Git build authorization:

```sh
npm pack
dsh plugin --profile file-viewer add ./dsh-file-viewer-plugin-0.1.0.tgz
```

The package carries both plugin halves required by a Harness Web bundle:

- `.` — the Node half, exported as `lib/index.js`;
- `./client` — the browser half, declared by `dsh.client` and exported as `lib/client.js`;
- `cordis.patch.yml` — the installable bundle layer.

For source development, build the browser bundle after every client change:

```sh
npm run build
```

## Choose a File Viewer runtime

File Viewer's renderers and WASM/worker assets are intentionally not bundled into this plugin.

### Private/local runtime (recommended)

Install the full runtime beside the plugin:

```sh
dsh plugin --profile file-viewer add @file-viewer/web-full@2.2.9
```

Then use [`examples/local-runtime.patch.yml`](examples/local-runtime.patch.yml) values. The Node half serves the installed package's `dist/` from `/dsh-file-viewer/runtime/`.

If you use a source checkout of Harness with a linked plugin, make sure `@file-viewer/web-full` is resolvable from either this package or the active profile directory.

### CDN runtime

After installing this bundle, apply [`examples/cdn-runtime.patch.yml`](examples/cdn-runtime.patch.yml) as a profile or `--patch` overlay:

```sh
dsh --profile file-viewer --patch /absolute/path/to/this-repo/examples/cdn-runtime.patch.yml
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
