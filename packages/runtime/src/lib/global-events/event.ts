/**
 * `Event`, `CustomEvent` and `ErrorEvent` for Lynx's main thread, which has
 * none of them. Code that dispatches an event of its own on the window or
 * the document, such as `window.dispatchEvent(new Event('resize'))` to make
 * a layout library measure again, threw "Event is not defined" without them.
 * Each is installed only where it's missing (see installEventClasses), so the
 * web preview, a browser frame, keeps the browser's.
 */

type EventInitLike = {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
};

export class LynxEvent {
  static readonly NONE = 0;
  static readonly CAPTURING_PHASE = 1;
  static readonly AT_TARGET = 2;
  static readonly BUBBLING_PHASE = 3;

  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly timeStamp = Date.now();
  readonly isTrusted = false;
  // Set as the event is dispatched (see dispatchThrough in event-target.ts).
  target: object | null = null;
  currentTarget: object | null = null;
  eventPhase = 0;
  defaultPrevented = false;
  cancelBubble = false;

  constructor(type: string, init: EventInitLike = {}) {
    this.type = String(type);
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.composed = !!init.composed;
  }

  get srcElement(): object | null {
    return this.target;
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.cancelBubble = true;
  }

  stopImmediatePropagation(): void {
    this.cancelBubble = true;
  }

  composedPath(): object[] {
    return this.currentTarget ? [this.currentTarget] : [];
  }
}

export class LynxCustomEvent<T = unknown> extends LynxEvent {
  readonly detail: T | null;

  constructor(type: string, init: EventInitLike & { detail?: T } = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

type ErrorEventInitLike = EventInitLike & {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
};

/**
 * The event the window hears for an error nothing caught (see
 * uncaught-errors.ts), as a browser's `error` event is: Angular's
 * provideBrowserGlobalErrorListeners() reads its `error`, or its `message`
 * when it has none.
 */
export class LynxErrorEvent extends LynxEvent {
  readonly message: string;
  readonly filename: string;
  readonly lineno: number;
  readonly colno: number;
  readonly error: unknown;

  constructor(type: string, init: ErrorEventInitLike = {}) {
    super(type, init);
    this.message = init.message ?? '';
    this.filename = init.filename ?? '';
    this.lineno = init.lineno ?? 0;
    this.colno = init.colno ?? 0;
    this.error = init.error;
  }
}

/**
 * The event the window hears for a promise rejected with nothing handling it
 * (see unhandled-rejections.ts), as a browser's `unhandledrejection` event
 * is: Angular's provideBrowserGlobalErrorListeners() reads its `reason`.
 */
export class LynxPromiseRejectionEvent extends LynxEvent {
  readonly promise: Promise<unknown>;
  readonly reason: unknown;

  constructor(
    type: string,
    init: EventInitLike & { promise: Promise<unknown>; reason?: unknown },
  ) {
    super(type, init);
    this.promise = init.promise;
    this.reason = init.reason;
  }
}

/**
 * Installs `Event`, `CustomEvent` and `ErrorEvent` on `target` where it has
 * none.
 */
export const installEventClasses = (target: Record<string, unknown>): void => {
  if (typeof target['Event'] === 'undefined') target['Event'] = LynxEvent;
  if (typeof target['CustomEvent'] === 'undefined') {
    target['CustomEvent'] = LynxCustomEvent;
  }
  if (typeof target['ErrorEvent'] === 'undefined') {
    target['ErrorEvent'] = LynxErrorEvent;
  }
};

/**
 * A new event of `type` from the realm's own Event class, which on Lynx's
 * main thread is LynxEvent (see installEventClasses).
 */
export const createEvent = (type: string): LynxEvent => {
  const EventClass =
    (globalThis as { Event?: typeof LynxEvent }).Event ?? LynxEvent;
  return new EventClass(type);
};
