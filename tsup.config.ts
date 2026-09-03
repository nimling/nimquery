import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'runtime/index.ts', devtools: 'runtime/devtools.ts' },
  format: ['esm'],
  dts: true,
  minify: true,
  treeshake: true,
  sourcemap: true,
  clean: true,
  external: ['vue', '@vue/devtools-api']
})
