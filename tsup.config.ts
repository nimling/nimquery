import { readFile } from 'node:fs/promises'
import { compileModule } from 'svelte/compiler'
import { defineConfig, type Options } from 'tsup'

type Plugin = NonNullable<Options['esbuildPlugins']>[number]

/* Svelte modules carry runes: strip the types, then let the Svelte compiler
 * turn the runes into calls on the client runtime the consumer installs. */
const svelteModules: Plugin = {
  name: 'svelte-modules',
  setup(build) {
    build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      const { code } = await build.esbuild.transform(await readFile(path, 'utf8'), { loader: 'ts', sourcefile: path })
      return { contents: compileModule(code, { filename: path, generate: 'client' }).js.code, loader: 'js' }
    })
  }
}

export default defineConfig({
  entry: { index: 'runtime/index.ts', devtools: 'runtime/devtools.ts', testing: 'runtime/testing.ts', svelte: 'runtime/svelte.ts' },
  format: ['esm'],
  /* Declarations come from `tsc -p tsconfig.build.json` (per-file, the
   * compiler's own faithful output); bundled d.ts rewrites types and has
   * broken consumers (unique-symbol nameability). */
  dts: false,
  minify: true,
  treeshake: true,
  sourcemap: true,
  clean: true,
  external: ['vue', '@vue/devtools-api', 'svelte'],
  esbuildPlugins: [svelteModules]
})
