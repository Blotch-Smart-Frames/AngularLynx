/**
 * When the main thread's `fetch` streams a response's body as it arrives,
 * rather than in one piece once the whole body has come.
 *
 * Lynx's own `fetch` streams only through its fetch module's standard
 * streaming flag (background-fetch.ts), and a streamed request costs more
 * than a buffered one: a message from the background thread for each chunk,
 * and on iOS an `NSURLSession` of its own (no shared connections). Most
 * requests read their whole body anyway, as `HttpClient`'s JSON calls do. So
 * a request streams only when something wants its chunks, and that has to be
 * known when it's sent, since a request can't switch once it's running:
 *
 * - `HttpClient` asks for download progress (`reportProgress`, or
 *   `reportDownloadProgress`), which `httpResource`'s `progress` reads too;
 * - an `XMLHttpRequest` has a `progress` listener when it's sent;
 * - the request accepts `text/event-stream`, as `EventSource` and the
 *   libraries that read server-sent events over `fetch` send;
 * - the request sets Lynx's own flag,
 *   `lynxExtension: { enableFetchAPIStandardStreaming: true }`;
 * - or the app says so with provideFetchStreaming().
 *
 * Every other request goes as it always has, in one message.
 */

/** A rule for which requests stream, besides those that always do. */
export type FetchStreamingRule = (request: {
  readonly url: string;
  readonly method: string;
  readonly headers: { get(name: string): string | null };
}) => boolean;

/** What provideFetchStreaming() takes. */
export type FetchStreaming = 'auto' | 'always' | 'never' | FetchStreamingRule;

let mode: FetchStreaming = 'auto';

/** How many streaming scopes the current call runs in (streamingScope()). */
let scopes = 0;

/**
 * Sets which requests stream (provideFetchStreaming() documents the values).
 *
 * @param streaming - Which requests stream.
 * @returns What it replaces.
 */
export const setFetchStreaming = (
  streaming: FetchStreaming,
): FetchStreaming => {
  const replaced = mode;
  mode = streaming;
  return replaced;
};

/**
 * Runs `run` so that the main thread's `fetch` streams the requests it sends
 * during the call (synchronously). `HttpClient`'s relay wraps `FetchBackend`
 * in one for a request with download progress, since `FetchBackend` gives
 * `fetch` nothing to tell such a request by, and `XMLHttpRequest` does the
 * same when it has a `progress` listener.
 *
 * @param run - What sends the request.
 * @returns What `run` returns.
 */
export const streamingScope = <T>(run: () => T): T => {
  scopes++;
  try {
    return run();
  } finally {
    scopes--;
  }
};

/** Whether provideFetchStreaming() turned streaming off. */
export const streamingDisabled = (): boolean => mode === 'never';

const EVENT_STREAM = 'text/event-stream';

/**
 * Whether a request the main thread's `fetch` is sending should stream its
 * response.
 *
 * @param request - The request.
 * @param lynxExtension - The `lynxExtension` of its `RequestInit`, if any.
 * @returns Whether it streams.
 */
export const shouldStream = (
  request: Parameters<FetchStreamingRule>[0],
  lynxExtension: unknown,
): boolean => {
  if (mode === 'never') return false;
  if (mode === 'always' || scopes > 0) return true;
  if (
    typeof lynxExtension === 'object' &&
    lynxExtension !== null &&
    (lynxExtension as { enableFetchAPIStandardStreaming?: unknown })
      .enableFetchAPIStandardStreaming === true
  ) {
    return true;
  }
  const accept = request.headers.get('accept');
  if (accept !== null && accept.toLowerCase().includes(EVENT_STREAM)) {
    return true;
  }
  return typeof mode === 'function' && mode(request);
};
