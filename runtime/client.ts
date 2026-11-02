export type ErrorKind = 'network' | 'http' | 'api'

/**
 * Discriminated by kind: network failures never have a response or body;
 * http errors carry the declared (generated) error body for the operation;
 * api errors are 2xx responses whose envelope carried an application error.
 */
export type NimError<E = { status: number; body: unknown }> =
  | { kind: 'network'; status: null; message: string; response: null; body?: undefined }
  | ({ kind: 'http'; message: string; response: Response | null } & (
      | E
      | { status: number & {}; body: unknown }
    ))
  | { kind: 'api'; status: number; message: string; response: Response | null; body: unknown }

export interface UploadProgress {
  loaded: number
  total: number | null
  percent: number | null
}

export interface RequestOptions {
  signal?: AbortSignal
  onProgress?: (progress: UploadProgress) => void
}

export interface ClientOperationInfo {
  contentType?: string
  /** Envelope payload key, compiled from the spec's x-envelope declaration. */
  payload?: string
  /** Envelope application-error key, compiled from the spec's x-envelope declaration. */
  error?: string
  [key: string]: unknown
}

export type ClientOperations = Record<string, Record<string, ClientOperationInfo> | undefined>

export interface MetaBase {
  response: Response | null
}

export type AnyMeta = MetaBase & Record<string, unknown>

export type Ok<T, M = object> = { data: T; error: null; meta: M & MetaBase }
export type Fail<E = { status: number; body: unknown }> = { data: null; error: NimError<E>; meta: null }
export type Result<T, M = object, E = { status: number; body: unknown }> = Ok<T, M> | Fail<E>

export interface ClientOptions {
  baseURL: string
  credentials?: RequestCredentials
  headers?: Record<string, string>
  operations?: ClientOperations
  onRequest?: (context: { url: string; init: RequestInit }) => void
  onResponse?: (response: Response) => void
  fetch?: typeof fetch
}

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

export interface AnyOp {
  path?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  payload?: PropertyKey
  responses?: Record<PropertyKey, unknown>
  variants?: { param: string; in?: 'query' | 'body'; cases: Record<string, unknown>; default: unknown }
  expands?: { param: string; tokens: Record<string, PropertyKey> }
}

type ResponsesOf<O> = O extends { responses: infer R } ? R : Record<never, never>
type SuccessKeys<R> = {
  [S in keyof R]: S extends number ? (`${S}` extends `2${string}` ? S : never) : never
}[keyof R]
type ErrorKeys<R> = {
  [S in keyof R]: S extends number ? (`${S}` extends `2${string}` ? never : S) : never
}[keyof R]
type PayloadKey<O> = O extends { payload: infer PK extends PropertyKey } ? PK : never
type UnwrapBody<B, PK extends PropertyKey> = [PK] extends [never]
  ? B
  : PK extends keyof B
    ? B[PK]
    : B

/** The success payload of an operation — its 2xx bodies, envelope-unwrapped. */
export type ResponseOf<O> = [SuccessKeys<ResponsesOf<O>>] extends [never]
  ? unknown
  : { [S in SuccessKeys<ResponsesOf<O>>]: UnwrapBody<ResponsesOf<O>[S], PayloadKey<O>> }[SuccessKeys<
      ResponsesOf<O>
    >]

/** The envelope of an operation's 2xx body, minus the payload. */
export type MetaOf<O> = [SuccessKeys<ResponsesOf<O>>] extends [never]
  ? Record<string, unknown>
  : [PayloadKey<O>] extends [never]
    ? Record<string, never>
    : {
        [S in SuccessKeys<ResponsesOf<O>>]: ResponsesOf<O>[S] extends object
          ? Omit<ResponsesOf<O>[S], PayloadKey<O>>
          : Record<string, never>
      }[SuccessKeys<ResponsesOf<O>>]

/** The declared non-2xx responses, status-discriminated. */
export type ErrorOf<O> = [ErrorKeys<ResponsesOf<O>>] extends [never]
  ? 'default' extends keyof ResponsesOf<O>
    ? { status: number & {}; body: ResponsesOf<O>['default'] }
    : { status: number; body: unknown }
  :
      | { [S in ErrorKeys<ResponsesOf<O>>]: { status: S; body: ResponsesOf<O>[S] } }[ErrorKeys<
          ResponsesOf<O>
        >]
      | ('default' extends keyof ResponsesOf<O>
          ? { status: number & {}; body: ResponsesOf<O>['default'] }
          : never)

export type PathsBase = Record<string, Record<string, AnyOp>>

/** The operations declaring method M, keyed by path (Paths filtered per method). */
export type OpsFor<P extends PathsBase, M extends Method> = {
  [K in keyof P as M extends keyof P[K] ? K : never]: M extends keyof P[K] ? P[K][M] : never
}

/*
 * Spec-shape utility types over a generated Paths map. For spec-informed
 * wrappers (a table composable over list endpoints, a form composable over
 * write operations) so each project stops re-deriving the Paths shape.
 */

/**
 * Paths whose GET declares an array response — the listable endpoints.
 * Intersects keyof OpsFor so a `K extends ListPath<P>` provably satisfies the
 * engine methods' key constraint (no casts at call sites).
 */
/** The element type of an array; distributes, so a union of arrays yields the union of elements. */
type ElementOf<T> = T extends readonly (infer E)[] ? E : never

/**
 * The response when the variant param is not sent: the default member, at the
 * item level for list operations or as the whole payload otherwise. Equals
 * ResponseOf for operations without variants.
 */
export type DefaultResponseOf<O> = O extends { variants: { default: infer D } }
  ? [ResponseOf<O>] extends [readonly unknown[]]
    ? D[]
    : D
  : ResponseOf<O>

export type ListPath<P extends PathsBase> = keyof {
  [K in keyof P as P[K] extends { get: infer G }
    ? DefaultResponseOf<G> extends readonly unknown[]
      ? K
      : never
    : never]: P[K]
} &
  keyof OpsFor<P, 'get'> &
  keyof P &
  string

/** The element type of a list endpoint's GET response. */
export type ListItemOf<P extends PathsBase, K extends keyof P> = P[K] extends { get: infer G }
  ? ElementOf<ResponseOf<G>>
  : never

/** The declared query params of an operation. */
export type QueryParamsOf<
  P extends PathsBase,
  K extends keyof P,
  M extends Method = 'get'
> = P[K] extends Record<M, { query?: infer Q }> ? NonNullable<Q> : Record<string, never>

/** The declared path params of an operation; undefined when none are declared. */
export type PathParamsOf<
  P extends PathsBase,
  K extends keyof P,
  M extends Method = 'get'
> = P[K] extends Record<M, { path: infer PP }> ? PP : undefined

/**
 * Paths on which method M declares a request body — the operations a form
 * can target. Intersects keyof OpsFor so a `K extends BodyPath<P, M>`
 * provably satisfies the engine methods' key constraint.
 */
export type BodyPath<P extends PathsBase, M extends Method> = keyof {
  [K in keyof P as M extends keyof P[K]
    ? P[K][M] extends { body: object }
      ? K
      : never
    : never]: P[K]
} &
  keyof OpsFor<P, M> &
  keyof P &
  string

/** The declared request body of a write operation. */
export type BodyOf<P extends PathsBase, K extends keyof P, M extends Method> = P[K] extends Record<
  M,
  { body: infer B }
>
  ? B
  : never

/*
 * Declared response variants + expansions, resolved against a CONCRETE init.
 * Both facts come from the generated op (asserted in the consumer's config or
 * the spec's x- declarations, never inferred); the resolvers only choose
 * among what the spec already declares. Literal inits resolve; widened inits
 * (getters, refs) fall back to the full declared union — no silent guesses.
 */

/** The member a concrete param value selects from the declared cases. */
type SelectedMember<Source, VP extends string, C, D, Fallback> = VP extends keyof Source
  ? `${Source[VP] & (string | number | boolean)}` extends infer KS extends string
    ? string extends KS
      ? Fallback
      : KS extends keyof C
        ? C[KS]
        : D
    : D
  : D

/** The union member the init's variant param selects; Fallback when unresolvable.
 * The param lives in the query string unless the generated fact says `in: "body"`. */
export type VariantOf<O, I, Fallback> = O extends {
  variants: { param: infer VP extends string; cases: infer C; default: infer D }
}
  ? O extends { variants: { in: 'body' } }
    ? I extends { body: infer B }
      ? SelectedMember<B, VP, C, D, Fallback>
      : D
    : I extends { query: infer Q }
      ? SelectedMember<Q, VP, C, D, Fallback>
      : D
  : Fallback

/** The item with the init's requested expansion fields made non-optional.
 * The expansion param name comes from the generated fact, never assumed.
 * Required<Pick<…>> keeps the map homomorphic, which is what makes `-?`
 * strip `undefined` from the field type (nullability stays). */
export type ExpandedItem<Item, O, I> = O extends {
  expands: { param: infer EP extends string; tokens: infer T }
}
  ? I extends { query: infer Q }
    ? EP extends keyof Q
      ? Q[EP] extends readonly (infer W)[]
        ? Item & Required<Pick<Item, T[Extract<W, keyof T>] & keyof Item>>
        : Item
      : Item
    : Item
  : Item

/** ResponseOf with the op's variants + expansions applied for a concrete init.
 * `never` for I (a getter/ref init — widened, unresolvable) falls back to the
 * declared response as-is. */
export type ResolvedResponseOf<O, I> = [I] extends [never]
  ? ResponseOf<O>
  : [ResponseOf<O>] extends [readonly (infer E)[]]
    ? ExpandedItem<VariantOf<O, I, E>, O, I>[]
    : ExpandedItem<VariantOf<O, I, ResponseOf<O>>, O, I>

/** The variant-selecting query param of an operation, if it declares one. */
export type VariantParamOf<O> = O extends { variants: { param: infer VP extends string } }
  ? VP
  : never

/** The list item type when the variant param is NOT sent (the table default). */
export type DefaultItemOf<P extends PathsBase, K extends keyof P> = P[K] extends { get: infer G }
  ? ElementOf<DefaultResponseOf<G>>
  : never

type Init<O> = Omit<O, 'responses' | 'payload' | 'variants' | 'expands'> & RequestOptions
type InitArgs<O> = {} extends Omit<O, 'responses' | 'payload' | 'variants' | 'expands'>
  ? [init?: Init<O>]
  : [init: Init<O>]

type ClientMethod<P extends PathsBase, M extends Method> = <K extends keyof OpsFor<P, M>>(
  path: K,
  ...init: InitArgs<OpsFor<P, M>[K]>
) => Promise<Result<ResponseOf<OpsFor<P, M>[K]>, MetaOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>>>

export interface Client<P extends PathsBase> {
  get: ClientMethod<P, 'get'>
  post: ClientMethod<P, 'post'>
  put: ClientMethod<P, 'put'>
  patch: ClientMethod<P, 'patch'>
  delete: ClientMethod<P, 'delete'>
}

/**
 * Constrained narrowing for raw-client results, for responses the spec can
 * only express as an undiscriminated union (format-dispatch endpoints).
 * Curried so the response generic can be supplied while the union is
 * inferred: api.get(...).then(narrow<Graph>()). Extract keeps it honest —
 * a target outside the declared union collapses to never.
 */
export function narrow<U>() {
  return <T, M, E>(result: Result<T, M, E>): Result<Extract<T, U>, M, E> =>
    result as Result<Extract<T, U>, M, E>
}

/** Best-effort human message from an error body; consumers read the typed body for structure. */
function messageOf(json: unknown, fallback: string): string {
  const body = json as { error?: { message?: string }; message?: string } | null
  return body?.error?.message ?? body?.message ?? fallback
}

function splitEnvelope(
  json: unknown,
  info: ClientOperationInfo | undefined,
  response: Response
): { data: unknown; apiError: unknown; meta: AnyMeta } {
  const payloadKey = info?.payload
  if (!payloadKey) {
    return { data: json, apiError: undefined, meta: { response } }
  }
  const body = (json ?? {}) as Record<string, unknown>
  const { [payloadKey]: data, ...rest } = body
  let apiError: unknown
  const errorKey = info?.error
  if (errorKey && errorKey in rest) {
    apiError = rest[errorKey]
    delete rest[errorKey]
  }
  return { data, apiError, meta: { ...rest, response } }
}

function toFormData(body: unknown): FormData {
  if (body instanceof FormData) return body
  const form = new FormData()
  if (body && typeof body === 'object') {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (value === undefined || value === null) continue
      if (value instanceof Blob) {
        form.append(key, value)
      } else if (Array.isArray(value)) {
        for (const entry of value) form.append(key, entry instanceof Blob ? entry : String(entry))
      } else {
        form.append(key, String(value))
      }
    }
  }
  return form
}

function syntheticResponse(status: number, text: string): Response {
  const bodyAllowed = status !== 204 && status !== 205 && status !== 304
  return new Response(bodyAllowed ? text : null, { status })
}

function buildUrl(
  baseURL: string,
  path: string,
  pathParams?: Record<string, unknown>,
  query?: Record<string, unknown>
): string {
  let filled = path
  if (pathParams) {
    for (const key of Object.keys(pathParams)) {
      filled = filled.replace(`{${key}}`, encodeURIComponent(String(pathParams[key])))
    }
  }
  const url = new URL(baseURL.replace(/\/$/, '') + filled)
  if (query) {
    for (const key of Object.keys(query)) {
      const value = query[key]
      if (value == null) continue
      if (Array.isArray(value)) {
        for (const entry of value) url.searchParams.append(key, String(entry))
      } else {
        url.searchParams.set(key, String(value))
      }
    }
  }
  return url.toString()
}

/**
 * Creates the typed fetch client for a generated `Paths` map. Every call
 * resolves `{ data, error, meta }` and never rejects.
 * With `operations` supplied, envelopes split per the compiled facts
 * (payload extracted, the rest of the body becomes the meta), declared
 * multipart ops upload via XHR (progress events), and non-JSON responses
 * resolve as `Blob`.
 */
export function createClient<P extends PathsBase>(options: ClientOptions): Client<P> {
  const {
    baseURL,
    credentials,
    headers,
    operations,
    onRequest,
    onResponse,
    fetch: doFetch = fetch
  } = options

  function classify(
    json: unknown,
    status: number,
    statusText: string,
    response: Response,
    info: ClientOperationInfo | undefined
  ): Result<unknown, Record<string, unknown>, { status: number; body: unknown }> {
    if (status < 200 || status >= 300) {
      return {
        data: null,
        error: {
          kind: 'http',
          status,
          message: messageOf(json, statusText),
          response,
          body: json
        },
        meta: null
      }
    }
    const { data, apiError, meta } = splitEnvelope(json, info, response)
    if (apiError) {
      return {
        data: null,
        error: {
          kind: 'api',
          status,
          message: messageOf({ error: apiError }, 'API error'),
          response,
          body: apiError
        },
        meta: null
      }
    }
    return { data, error: null, meta }
  }

  function requestMultipart(
    method: string,
    url: string,
    form: FormData,
    requestOptions: RequestOptions,
    info: ClientOperationInfo | undefined
  ): Promise<Result<unknown, Record<string, unknown>, { status: number; body: unknown }>> {
    return new Promise((resolve) => {
      const { signal, onProgress } = requestOptions
      if (signal?.aborted) {
        resolve({ data: null, error: { kind: 'network', status: null, message: 'aborted', response: null }, meta: null })
        return
      }

      const xhr = new XMLHttpRequest()
      xhr.open(method.toUpperCase(), url)
      xhr.withCredentials = credentials === 'include'
      for (const [key, value] of Object.entries(headers ?? {})) {
        if (key.toLowerCase() !== 'content-type') xhr.setRequestHeader(key, value)
      }

      if (onProgress) {
        xhr.upload.addEventListener('progress', (event) => {
          const total = event.lengthComputable ? event.total : null
          onProgress({
            loaded: event.loaded,
            total,
            percent: total ? Math.round((event.loaded / total) * 100) : null
          })
        })
      }
      signal?.addEventListener('abort', () => xhr.abort())

      xhr.addEventListener('error', () =>
        resolve({ data: null, error: { kind: 'network', status: null, message: 'Network error', response: null }, meta: null })
      )
      xhr.addEventListener('abort', () =>
        resolve({ data: null, error: { kind: 'network', status: null, message: 'aborted', response: null }, meta: null })
      )
      xhr.addEventListener('load', () => {
        let json: unknown
        try {
          json = JSON.parse(xhr.responseText)
        } catch {
          json = undefined
        }
        const response = syntheticResponse(xhr.status, xhr.responseText)
        resolve(classify(json, xhr.status, xhr.statusText, response, info))
      })

      xhr.send(form)
    })
  }

  async function request(
    method: string,
    path: string,
    init?: Init<AnyOp>
  ): Promise<Result<unknown, Record<string, unknown>, { status: number; body: unknown }>> {
    const url = buildUrl(baseURL, path, init?.path, init?.query)
    const requestOptions: RequestOptions = { signal: init?.signal, onProgress: init?.onProgress }
    const info = operations?.[path]?.[method]

    if (info?.contentType === 'multipart/form-data' || init?.body instanceof FormData) {
      return requestMultipart(method, url, toFormData(init?.body), requestOptions, info)
    }

    const hasBody = init?.body !== undefined
    const requestInit: RequestInit = {
      method: method.toUpperCase(),
      credentials,
      signal: requestOptions.signal,
      headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
      body: hasBody ? JSON.stringify(init?.body) : undefined
    }

    onRequest?.({ url, init: requestInit })

    let response: Response
    try {
      response = await doFetch(url, requestInit)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      return { data: null, error: { kind: 'network', status: null, message, response: null }, meta: null }
    }

    onResponse?.(response)

    const responseContentType = response.headers.get('content-type') ?? ''
    if (response.ok && responseContentType && !responseContentType.includes('json')) {
      const blob = await response.blob()
      return { data: blob, error: null, meta: { response } }
    }

    let json: unknown
    try {
      json = await response.json()
    } catch {
      json = undefined
    }

    return classify(json, response.status, response.statusText, response, info)
  }

  const method =
    (verb: Method) =>
    (path: string, init?: Init<AnyOp>) =>
      request(verb, path, init)

  return {
    get: method('get') as unknown as Client<P>['get'],
    post: method('post') as unknown as Client<P>['post'],
    put: method('put') as unknown as Client<P>['put'],
    patch: method('patch') as unknown as Client<P>['patch'],
    delete: method('delete') as unknown as Client<P>['delete']
  }
}
