import type { Environment } from 'vitest/environments'

/* Node globals, Vite's client transform: Svelte modules compile and resolve
 * for the browser runtime, while the suites keep stubbing document and
 * localStorage themselves exactly as they do under node. */
export default {
  name: 'client',
  viteEnvironment: 'client',
  setup() {
    return { teardown() {} }
  }
} satisfies Environment
