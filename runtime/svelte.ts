export { createClient, narrow } from './client'
export type {
  Client,
  ClientOptions,
  Result,
  Ok,
  Fail,
  MetaBase,
  AnyMeta,
  MetaOf,
  ResponseOf,
  ErrorOf,
  VariantOf,
  ExpandedItem,
  ResolvedResponseOf,
  VariantParamOf,
  DefaultItemOf,
  UploadProgress,
  RequestOptions,
  ClientOperationInfo,
  ClientOperations,
  NimError,
  ErrorKind,
  AnyOp,
  Method,
  PathsBase,
  OpsFor,
  ListPath,
  ListItemOf,
  QueryParamsOf,
  PathParamsOf,
  BodyPath,
  BodyOf
} from './client'

export { validateSchema, fieldFacts, standardSchema, formatIssue } from './validate'
export type {
  SchemaObject,
  SchemaTable,
  SchemaIssue,
  SchemaIssueKind,
  SchemaFieldFact,
  StandardSchemaLike,
  StandardSchemaOptions,
  ValidateOptions
} from './validate'
export { skip } from './query'
export { createQueryClient, clearStore } from './svelte.svelte'
export type {
  SvelteKind,
  QueryClient,
  QueryResult,
  InfiniteQueryResult,
  MutationResult,
  QueryOptions,
  UseQueryOptions,
  InfiniteQueryOptions,
  WindowedQueryOptions,
  WindowedQueryResult
} from './svelte.svelte'
export type {
  Skip,
  MutateResult,
  PersistOptions,
  PersistStorage,
  QueryClientOptions,
  QueryMeta,
  MutationMeta,
  QueryStatus,
  FetchStatus,
  RequestContext,
  QueryContext,
  MutationContext,
  OperationInfo,
  OperationsMap,
  EntitiesMap,
  Inspection,
  QuerySnapshot,
  MutationSnapshot,
  Inspectable
} from './query'
/**
 * The engine's generic query result, the one `narrow` returns. A consumer that
 * emits declarations names an inferred query result through it.
 */
export type { QueryResult as EngineQueryResult } from './query'
