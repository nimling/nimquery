import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'runtime/index.ts', devtools: 'runtime/devtools.ts', testing: 'runtime/testing.ts' },
  format: ['esm'],
  /* Declarations come from `tsc -p tsconfig.build.json` (per-file, the
   * compiler's own faithful output); bundled d.ts rewrites types and has
   * broken consumers (unique-symbol nameability). */
  dts: false,
  minify: true,
  treeshake: true,
  sourcemap: true,
  clean: true,
  external: ['vue', '@vue/devtools-api']
})
