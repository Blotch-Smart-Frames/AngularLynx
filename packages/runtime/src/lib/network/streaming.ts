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
 * - or the app says so with setFetchStreaming().
 *
 * Every other request goes as it always has, in one message.
 */

/** A rule for which requests stream, besides those that always do. */
export type FetchStreamingRule = (request: {
  readonly url: string;
  readonly method: string;
  readonly headers: { get(name: string): string | null };
}) => boolean;

/** What setFetchStreaming() takes. */
export type FetchStreaming = 'auto' | 'always' | 'never' | FetchStreamingRule;

let mode: FetchStreaming = 'auto';

/** How many streaming scopes the current call runs in (streamingScope()). */
let scopes = 0;

/**
 * Sets which of the main thread's `fetch` requests stream their response
 * body as it arrives, on iOS and Android. On the web the browser's own
 * `fetch` streams every response, and this changes nothing.
 *
 * - `'auto'` (the default): the requests that ask for their chunks, which
 *   are `HttpClient`'s with download progress, `XMLHttpRequest`s with a
 *   `progress` listener, requests that accept `text/event-stream` (so
 *   `EventSource`), and requests with
 *   `lynxExtension: { enableFetchAPIStandardStreaming: true }`.
 * - `'always'`: every request, for a library that reads `response.body` as a
 *   stream without asking for it in any of those ways. Each costs a message
 *   per chunk, and on iOS a URL session of its own.
 * - a function: the requests `'auto'` streams, and those it returns true
 *   for, such as a streaming API's URL.
 * - `'never'`: none. Every body arrives in one piece, as it did before
 *   responses could stream, and progress is reported once, at the end.
 *
 * @param streaming - Which requests stream.
 */
export const setFetchStreaming = (streaming: FetchStreaming): void => {
  mode = streaming;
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

/** Whether setFetchStreaming() turned streaming off. */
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
