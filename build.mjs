import { mkdir, rm } from 'node:fs/promises'
import { build } from 'esbuild'

const shared = {
  bundle: true,
  logLevel: 'info',
  sourcemap: true,
  target: 'es2022',
}

await rm('lib', { recursive: true, force: true })
await mkdir('lib', { recursive: true })

// Host half: an ordinary ESM plugin. Framework peer dependencies stay external.
await build({
  ...shared,
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  format: 'esm',
  platform: 'node',
  external: ['@deepseek-ai/cordis', '@deepseek-ai/schemastery'],
})

// Browser half: the exact closure-factory shape consumed by dsh-client-modules.
// React and the shared Harness slot contracts come from the frozen module table.
await build({
  ...shared,
  entryPoints: ['src/client.tsx'],
  outfile: 'lib/client.js',
  format: 'cjs',
  platform: 'browser',
  external: [
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-ui-slots',
  ],
  banner: {
    js: `window.__ModuleLoader__.load({ id: 'dsh-file-viewer-plugin', factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;`,
  },
  footer: { js: 'return module.exports; } });' },
})
