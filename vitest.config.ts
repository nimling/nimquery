import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // The generated test fixtures import '@nimling/nimquery' (as consumers do);
    // inside this repo that name must resolve to the runtime source.
    // The subpath alias must come first: vite matches in order.
    alias: [
      {
        find: '@nimling/nimquery/testing',
        replacement: fileURLToPath(new URL('./runtime/testing.ts', import.meta.url))
      },
      {
        find: '@nimling/nimquery',
        replacement: fileURLToPath(new URL('./runtime/index.ts', import.meta.url))
      }
    ]
  },
  test: {
    include: ['test/**/*.test.ts'],
    typecheck: {
      enabled: true,
      include: ['test/**/*.test-d.ts']
    }
  }
})
