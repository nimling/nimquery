/* The framework binding the engine suites run against. The vue project
 * resolves this module; the svelte project aliases it to binding.svelte.ts,
 * which exports the same names over the Svelte entry. */
export { effectScope, nextTick, ref, type EffectScope } from 'vue'
export { createQueryClient, clearStore, inspectStore } from '../runtime/vue'
