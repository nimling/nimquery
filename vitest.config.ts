import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // The generated test fixtures import '@nimling/nimquery' (as consumers do);
    // inside this repo that name must resolve to the runtime source.
    // The subpath aliases must come first: vite matches in order.
    alias: [
      {
        find: '@nimling/nimquery/testing',
        replacement: fileURLToPath(new URL('./runtime/testing.ts', import.meta.url))
      },
      {
        find: '@nimling/nimquery/svelte',
        replacement: fileURLToPath(new URL('./runtime/svelte.ts', import.meta.url))
      },
      {
        find: '@nimling/nimquery',
        replacement: fileURLToPath(new URL('./runtime/index.ts', import.meta.url))
      }
    ]
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'vue',
          include: ['test/**/*.test.ts'],
          typecheck: {
            enabled: true,
            include: ['test/**/*.test-d.ts']
          }
        }
      },
      {
        // The engine suites again, through the Svelte entry: ./binding
        // resolves to its svelte side, and the client environment compiles
        // runes for the browser runtime without a DOM.
        extends: true,
        plugins: [svelte()],
        resolve: {
          conditions: ['browser'],
          alias: [
            {
              find: /^\.\/binding$/,
              replacement: fileURLToPath(new URL('./test/binding.svelte.ts', import.meta.url))
            }
          ]
        },
        test: {
          name: 'svelte',
          include: ['test/engine.test.ts', 'test/infinite.test.ts', 'test/windowed.test.ts', 'test/persist.test.ts'],
          environment: './test/client.environment.ts'
        }
      }
    ]
  }
})
