import { setupDevtoolsPlugin } from '@vue/devtools-api'
import { devtoolsContext, getInspector } from '@vue/devtools-kit'
import { effectScope, watchEffect, type App } from 'vue'
import type { Inspectable } from './query'
import { inspectStore, detachRecordById } from './store'

const INSPECTOR_ID = 'nimquery-cache'
const GREEN = 0x42b883
const GREY = 0x999999
const ORANGE = 0xe0a020
const RED = 0xef4444

type AnyFn = (...args: unknown[]) => unknown

export function setupNimqueryDevtools(app: App, client: Inspectable): void {
  setupDevtoolsPlugin(
    {
      id: 'nimquery',
      label: 'nimquery',
      packageName: 'nimquery',
      homepage: 'https://github.com/nimling/nimquery',
      app
    },
    (api) => {
      api.addInspector({
        id: INSPECTOR_ID,
        label: 'nimquery',
        icon: 'storage',
        treeFilterPlaceholder: 'Filter queries and entities',
        nodeActions: [
          {
            icon: 'refresh',
            tooltip: 'Refetch (invalidate)',
            action: (nodeId: string) => {
              if (nodeId.startsWith('query:')) client.invalidate(nodeId.slice('query:'.length))
            }
          },
          {
            icon: 'delete',
            tooltip: 'Drop (query from cache / mutation from log)',
            action: (nodeId: string) => {
              if (nodeId.startsWith('query:')) client.drop(nodeId.slice('query:'.length))
              else if (nodeId.startsWith('mutation:')) client.dropMutation(Number(nodeId.slice('mutation:'.length)))
            }
          },
          {
            icon: 'hourglass_empty',
            tooltip: 'Force loading (refetch to clear)',
            action: (nodeId: string) => {
              if (!nodeId.startsWith('query:')) return
              const key = nodeId.slice('query:'.length)
              client.drop(key)
              client.setLoading(key, true)
            }
          },
          {
            icon: 'playlist_remove',
            tooltip: 'Detach from cached lists (entity nodes)',
            action: (nodeId: string) => {
              if (nodeId.startsWith('entity:')) detachRecordById(nodeId.slice('entity:'.length))
            }
          },
          {
            icon: 'error_outline',
            tooltip: 'Force error (refetch to clear)',
            action: (nodeId: string) => {
              if (!nodeId.startsWith('query:')) return
              client.drop(nodeId.slice('query:'.length))
              client.setError(nodeId.slice('query:'.length), {
                kind: 'network',
                status: null,
                message: 'Forced by devtools',
                response: null
              })
            }
          }
        ]
      })

      function buildTree(rawFilter: string) {
        const filter = rawFilter.toLowerCase()
        const { queries, mutations } = client.inspect()
        const { entities } = inspectStore()
        const recordSet = new Set(entities.map((entry) => entry.entity))
        const storageTag = (data: unknown) => {
          if (data === undefined) return null
          if (Array.isArray(data)) {
            if (!data.length) return null
            return data.some((row) => recordSet.has(row))
              ? { label: 'entities', textColor: 0xffffff, backgroundColor: GREY }
              : { label: 'document', textColor: 0xffffff, backgroundColor: GREY }
          }
          return recordSet.has(data as Record<string, unknown>)
            ? { label: 'entity', textColor: 0xffffff, backgroundColor: GREY }
            : { label: 'document', textColor: 0xffffff, backgroundColor: GREY }
        }
        const groups = new Map<string, { id: string; label: string }[]>()
        for (const entry of entities) {
          if (!entry.id.toLowerCase().includes(filter)) continue
          const type = entry.id.slice(0, entry.id.indexOf(':'))
          const node = { id: `entity:${entry.id}`, label: entry.id.slice(type.length + 1) }
          const bucket = groups.get(type)
          if (bucket) bucket.push(node)
          else groups.set(type, [node])
        }
        return [
          {
            id: 'queries',
            label: `Queries (${queries.length})`,
            children: [...queries]
              .sort((a, b) => a.key.localeCompare(b.key))
              .filter((query) => query.key.toLowerCase().includes(filter))
              .map((query) => ({
                id: `query:${query.key}`,
                label: query.key,
                tags: [
                  query.fetchStatus === 'fetching'
                    ? query.status === 'success'
                      ? { label: 'refetching', textColor: 0xffffff, backgroundColor: GREEN }
                      : { label: 'loading', textColor: 0xffffff, backgroundColor: GREEN }
                    : query.status === 'error'
                      ? { label: 'error', textColor: 0xffffff, backgroundColor: RED }
                      : query.status === 'pending'
                        ? { label: 'pending', textColor: 0xffffff, backgroundColor: GREY }
                        : query.stale
                          ? { label: 'stale', textColor: 0xffffff, backgroundColor: ORANGE }
                          : { label: 'fresh', textColor: 0xffffff, backgroundColor: GREY },
                  { label: `${query.observers} obs`, textColor: 0xffffff, backgroundColor: GREY },
                  ...(() => {
                    const tag = storageTag(query.data)
                    return tag ? [tag] : []
                  })()
                ]
              }))
          },
          {
            id: 'mutations',
            label: `Mutations (${mutations.length})`,
            children: mutations
              .filter((mutation) => mutation.path.toLowerCase().includes(filter))
              .map((mutation) => ({
                id: `mutation:${mutation.id}`,
                label: `${mutation.method.toUpperCase()} ${mutation.path}`,
                tags: [
                  mutation.status === 'pending'
                    ? { label: 'pending', textColor: 0xffffff, backgroundColor: GREEN }
                    : mutation.status === 'error'
                      ? { label: 'error', textColor: 0xffffff, backgroundColor: RED }
                      : { label: 'success', textColor: 0xffffff, backgroundColor: GREY },
                  ...(mutation.optimistic
                    ? [{ label: 'optimistic', textColor: 0xffffff, backgroundColor: ORANGE }]
                    : []),
                  ...(mutation.rolledBack
                    ? [{ label: 'rolled back', textColor: 0xffffff, backgroundColor: RED }]
                    : [])
                ]
              }))
          },
          {
            id: 'entities',
            label: `Entities (${entities.length})`,
            children: [...groups.entries()]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([type, nodes]) => ({
                id: `entity-group:${type}`,
                label: `${type} (${nodes.length})`,
                children: nodes
              }))
          }
        ]
      }

      api.on.getInspectorTree((payload) => {
        if (payload.inspectorId !== INSPECTOR_ID) return
        payload.rootNodes = buildTree(payload.filter ?? '')
      })

      function buildState(nodeId: string): Record<string, unknown[]> | null {
        if (nodeId.startsWith('query:')) {
          const key = nodeId.slice('query:'.length)
          const query = client.inspect().queries.find((entry) => entry.key === key)
          if (!query) return null
          return {
            state: [
              { key: 'key', value: query.key },
              { key: 'status', value: query.status },
              { key: 'fetchStatus', value: query.fetchStatus },
              { key: 'error', value: query.error },
              { key: 'fetchedAt', value: query.fetchedAt ? new Date(query.fetchedAt).toISOString() : null },
              { key: 'stale', value: query.stale },
              { key: 'staleAt', value: query.staleAt ? new Date(query.staleAt).toISOString() : null }
            ],
            subscribers: [
              { key: 'count', value: query.observers },
              { key: 'components', value: query.subscribers }
            ],
            data: [{ key: 'data', value: query.data, editable: true }]
          }
        }
        if (nodeId.startsWith('mutation:')) {
          const id = Number(nodeId.slice('mutation:'.length))
          const mutation = client.inspect().mutations.find((entry) => entry.id === id)
          if (!mutation) return null
          return {
            mutation: [
              { key: 'method', value: mutation.method },
              { key: 'path', value: mutation.path },
              { key: 'status', value: mutation.status },
              { key: 'optimistic', value: mutation.optimistic ?? false },
              { key: 'rolledBack', value: mutation.rolledBack ?? false },
              { key: 'error', value: mutation.error },
              { key: 'startedAt', value: new Date(mutation.startedAt).toISOString() },
              { key: 'duration', value: mutation.finishedAt ? `${mutation.finishedAt - mutation.startedAt}ms` : null }
            ],
            vars: [{ key: 'vars', value: mutation.vars }]
          }
        }
        if (nodeId.startsWith('entity:')) {
          const id = nodeId.slice('entity:'.length)
          const { entities, queries } = inspectStore()
          const found = entities.find((entry) => entry.id === id)
          if (!found) return null
          const referencedBy = queries.filter(
            ({ data }) =>
              data === found.entity || (Array.isArray(data) && data.includes(found.entity))
          )
          return {
            entity: Object.entries(found.entity).map(([key, value]) => ({ key, value, editable: true })),
            'referenced by': referencedBy.length
              ? referencedBy.map(({ key }, index) => ({ key: String(index), value: key }))
              : [{ key: 'none', value: 'no cached query references this record' }]
          }
        }
        return null
      }

      api.on.getInspectorState((payload) => {
        if (payload.inspectorId !== INSPECTOR_ID) return
        const state = buildState(payload.nodeId)
        if (state) payload.state = state as typeof payload.state
      })

      function setAtPath(target: unknown, path: string[], value: unknown): void {
        let cursor = target as Record<string, unknown>
        for (let index = 0; index < path.length - 1; index++) {
          cursor = cursor[path[index]] as Record<string, unknown>
        }
        cursor[path[path.length - 1]] = value
      }

      function removeAtPath(liveTarget: unknown, path: string[]): void {
        let cursor = liveTarget as Record<string, unknown>
        for (let index = 0; index < path.length - 1; index++) {
          cursor = cursor[path[index]] as Record<string, unknown>
          if (!cursor || typeof cursor !== 'object') return
        }
        if (Array.isArray(cursor)) return
        delete cursor[path[path.length - 1]]
      }

      api.on.editInspectorState((payload) => {
        if (payload.inspectorId !== INSPECTOR_ID) return
        const remove = (payload.state as { remove?: boolean }).remove === true
        // Records and stored results are live reactive objects — editing them
        // in place propagates to every query referencing them.
        if (payload.nodeId.startsWith('entity:')) {
          const id = payload.nodeId.slice('entity:'.length)
          const entity = inspectStore().entities.find((entry) => entry.id === id)?.entity
          if (!entity) return
          if (remove) removeAtPath(entity, payload.path)
          else setAtPath(entity, payload.path, payload.state.value)
        } else if (payload.nodeId.startsWith('query:')) {
          const key = payload.nodeId.slice('query:'.length)
          const snapshot = client.inspect().queries.find((entry) => entry.key === key)
          if (!snapshot || snapshot.data === undefined) return
          const path = payload.path[0] === 'data' ? payload.path.slice(1) : payload.path
          if (!path.length) return
          if (remove) removeAtPath(snapshot.data, path)
          else setAtPath(snapshot.data, path, payload.state.value)
        }
      })

      // Upstream bug workaround: @vue/devtools-kit funnels every plugin's
      // sendInspectorTree through ONE shared last-args-wins debounce per kit
      // instance, so a chattier same-instance plugin (vue-router sends on every
      // navigation) overwrites our refresh before it runs. We therefore build
      // the tree ourselves and emit it directly to the client bridge, skipping
      // the shared channel. Reproduced minimally: one plugin sending on
      // router.afterEach loses to vue-router's own send every time.
      const emitToClient = (hookName: string, payload: unknown) => {
        const hooks = (devtoolsContext as unknown as { hooks?: { callHookWith?: AnyFn } })?.hooks
        if (!hooks?.callHookWith) return
        hooks.callHookWith(
          async (callbacks: AnyFn[]) => {
            await Promise.all(callbacks.map((cb) => cb(payload)))
          },
          hookName
        )
      }

      const emitTree = () => {
        const filter = (getInspector(INSPECTOR_ID, app) as { treeFilter?: string } | undefined)?.treeFilter ?? ''
        emitToClient('sendInspectorTreeToClient', { inspectorId: INSPECTOR_ID, rootNodes: buildTree(filter) })
      }

      const emitState = () => {
        const nodeId = (getInspector(INSPECTOR_ID, app) as { selectedNodeId?: string } | undefined)?.selectedNodeId
        if (!nodeId) return
        const state = buildState(nodeId)
        if (state) emitToClient('sendInspectorStateToClient', { inspectorId: INSPECTOR_ID, nodeId, state })
      }

      let staleTimer: ReturnType<typeof setTimeout> | undefined

      const scheduleStaleRefresh = () => {
        if (staleTimer) clearTimeout(staleTimer)
        const boundaries = client
          .inspect()
          .queries.map((query) => query.staleAt)
          .filter((at): at is number => at !== undefined && at > Date.now())
        if (!boundaries.length) return
        staleTimer = setTimeout(send, Math.min(...boundaries) - Date.now() + 10)
      }

      const send = () => {
        emitTree()
        emitState()
        scheduleStaleRefresh()
      }

      const scope = effectScope(true)
      scope.run(() => watchEffect(send))
    }
  )
}
