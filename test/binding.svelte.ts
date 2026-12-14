import { flushSync } from 'svelte'
import type { Ref } from 'vue'
import type * as vue from './binding'
import * as svelte from '../runtime/svelte.svelte'

/* The svelte side of ./binding: the same names over the Svelte entry, so the
 * engine suites run unchanged. Svelte takes reactive inputs as getters, so a
 * ref here is a getter that also carries `.value`. The client is typed as the
 * Vue one: both hand out `.value` boxes at runtime, and the Svelte types are
 * proven in svelte.test-d.ts. */

export const createQueryClient = svelte.createQueryClient as unknown as typeof vue.createQueryClient
export const clearStore = svelte.clearStore
export const inspectStore = svelte.inspectStore

export function ref<T>(initial: T): Ref<T>
export function ref<T = undefined>(): Ref<T | undefined>
export function ref<T>(initial?: T): Ref<T> {
  let value = $state(initial as T)
  const box = () => value
  Object.defineProperty(box, 'value', {
    get: () => value,
    set: (next: T) => {
      value = next
    }
  })
  return box as unknown as Ref<T>
}

export interface EffectScope {
  run<T>(fn: () => T): T | undefined
  stop(): void
}

export function effectScope(): EffectScope {
  let teardown = () => {}
  return {
    run<T>(fn: () => T): T {
      let value: T | undefined
      teardown = $effect.root(() => {
        value = fn()
      })
      return value as T
    },
    stop() {
      teardown()
    }
  }
}

export async function nextTick(): Promise<void> {
  await Promise.resolve()
  flushSync()
}
