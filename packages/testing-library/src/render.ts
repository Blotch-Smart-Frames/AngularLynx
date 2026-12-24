/**
 * render() — bootstraps an Angular standalone component through the full
 * Lynx dual-thread pipeline and returns a container element (JSDOM) with
 * @testing-library/dom queries. renderDirective() does the same for a
 * standalone directive, on an element of its own under the page.
 *
 * Pipeline:
 *   1. switchToMainThread() → PAPI globals (__CreatePage, __CreateView, …) active
 *   2. createApplication({ provideRenderer(), … }), then
 *      appRef.bootstrap(component, { bindings }) with options.inputs as
 *      bindings, followed by options.bindings
 *      → LynxDocument.createRootElement() → __CreatePage → JSDOM <page> in body
 *      → Angular renders tree → __CreateView/Text/… → JSDOM children
 *      → LynxRendererFactory2.end() → __FlushElementTree() (no-op in tests)
 *   3. appRef.tick() forces synchronous CD so all signal-driven updates land
 *   4. Return JSDOM container + queries (@testing-library/dom's, with the
 *      Lynx-aware *ByRole and *ByAccessibilityLabel; see queries.ts)
 */

import {
  type ApplicationRef,
  type Binding,
  type ComponentMirror,
  type ComponentRef,
  createComponent,
  type EnvironmentProviders,
  ErrorHandler,
  importProvidersFrom,
  type Injector,
  type InputSignalWithTransform,
  type Provider,
  inputBinding,
  reflectComponentType,
  RendererFactory2,
  signal,
  type Type,
  ViewEncapsulation,
  resolveForwardRef,
  ɵgetComponentDef as getComponentDef,
  ɵgetDirectiveDef as getDirectiveDef,
  type ɵDirectiveDef as DirectiveDef,
  ɵɵdefineComponent as defineComponent,
} from '@angular/core';
import { getTestBed } from '@angular/core/testing';
import { BrowserModule, createApplication } from '@angular/platform-browser';
import { BrowserTestingModule } from '@angular/platform-browser/testing';
import {
  type BoundFunctions,
  type Queries,
  getQueriesForElement,
} from '@testing-library/dom';
import { type FakePlatform, reportPlatform } from './platform.js';
import {
  provideRenderer,
  ɵenableBlob,
  ɵenableAnimationTiming,
  ɵenableAppleSignInButton,
  ɵenableCanvas,
  ɵenableCanvas2D,
  ɵenableCanvasGlobals,
  ɵenableEventSource,
  ɵenableEventTarget,
  ɵenableFetch,
  ɵenableGetRandomValues,
  ɵenableIntersectionObserver,
  ɵenableList,
  ɵenablePointerEvents,
  ɵenableReadableStream,
  ɵenableResizeObserver,
  ɵenableStructuredClone,
  ɵenableTextDecoder,
  ɵenableTextEncoder,
  ɵenableVideo,
  ɵenableXMLHttpRequest,
  ɵhideSplashScreenUnlessProvided,
  ɵprovideLynxDomRendererFactory2,
} from '@blotch/angular-lynx';
import { type BoundLynxQueries, type LynxQueries, queries } from './queries.js';

// An app's build gives its main thread fetch, XMLHttpRequest, EventSource,
// IntersectionObserver, TextEncoder, TextDecoder, ReadableStream, Blob, the
// canvas and its 2D context, the classes WebGL libraries check against
// (HTMLCanvasElement, WebGL2RenderingContext and the like), ResizeObserver,
// crypto.getRandomValues, structuredClone,
// EventTarget, <list>, the drawn <apple-sign-in-button>, <video>'s wrapper,
// pointer events and what resolves an animation timing's var() only where a
// module names them (the build plugin's on-demand.ts). Tests
// aren't built by the plugin, so they get them all, as the runtime gave every
// app before: a component that observes its elements, or one with
// `@defer (on viewport)`, renders as it does in the app. Each keeps the
// environment's own where it has one (jsdom's XMLHttpRequest, Node's fetch,
// Blob, crypto, structuredClone and EventTarget).
ɵenableFetch();
ɵenableXMLHttpRequest();
ɵenableEventSource();
ɵenableIntersectionObserver();
ɵenableTextEncoder();
ɵenableTextDecoder();
ɵenableReadableStream();
ɵenableBlob();
ɵenableCanvas();
ɵenableCanvas2D();
ɵenableCanvasGlobals();
ɵenableResizeObserver();
ɵenableList();
ɵenableAppleSignInButton();
ɵenableVideo();
ɵenablePointerEvents();
ɵenableAnimationTiming();
ɵenableGetRandomValues();
ɵenableStructuredClone();
ɵenableEventTarget();

/**
 * The value an input takes from a test: what a signal input or model accepts
 * (its transform's input type, if it has one), or the property's own type for
 * an `@Input()` or an input listed in `inputs` metadata.
 */
type InputValue<T> =
  // `any`, not `unknown`: the read type is invariant (the signal's node both
  // takes and returns it), so InputSignal<string> doesn't extend
  // InputSignalWithTransform<unknown, …>.
  T extends InputSignalWithTransform<any, infer Write> ? Write : T;

/**
 * Inputs for `render()` and `rerender()`, keyed by the name a template binds.
 *
 * Each of the component's properties is typed with the value its input takes,
 * so `inputs: { count: 'three' }` fails to compile for `count = input(0)`. Any
 * other name is allowed too, because an aliased input's name (such as `class`
 * for `input('', { alias: 'class' })`) isn't one of the component's
 * properties. `render()` checks each name against the component's inputs, so a
 * misspelled one still fails the test, at run time.
 */
export type RenderInputs<C = unknown> = {
  [K in keyof C]?: InputValue<C[K]>;
} & Record<string, unknown>;

export type RenderOptions<Q extends Queries = LynxQueries, C = unknown> = {
  /**
   * Providers for this render's app, after the ones every render() has: the
   * test environment's (under `ng test`, angular.json's `providersFile`). A
   * provider here overrides one of those for the same token.
   */
  providers?: (Provider | EnvironmentProviders)[];
  /**
   * Custom query helpers to merge with the library's queries (see queries.ts).
   * Each helper receives the container as its first argument when bound.
   * Workaround if omitted: call `getQueriesForElement(container, customQueries)` directly.
   */
  queries?: Q;
  /**
   * Values for the component's inputs, as a parent template would bind them.
   *
   * They're set before the first change detection, so a required input has
   * its value when the template first reads it, and `ngOnInit` sees them all.
   * Change them afterwards with `rerender({ inputs })`.
   *
   * render() passes them to Angular as `inputBinding()`s, which needs the
   * input metadata ahead-of-time compilation registers. `ng test` compiles
   * tests that way. Under plain Vitest, which compiles just in time, Angular
   * sees `@Input()` and `inputs` metadata, but not `input()` or `model()`.
   */
  inputs?: RenderInputs<C>;
  /**
   * Angular's bindings, as `TestBed.createComponent()`,
   * `TestBed.createDirective()` and `createComponent()` take them:
   * `outputBinding()` to hear an output, `twoWayBinding()` to bind a
   * `model()` to a signal, and `inputBinding()`.
   *
   * Angular creates them with the component, so an output it emits during
   * its first change detection, such as in `ngOnInit`, reaches the listener.
   * Subscribing on `componentRef.instance` after render() resolves would miss
   * it.
   *
   * Angular fails render() for an output the component doesn't have
   * (NG0316). An input binding's name can't be read from the binding, so
   * render() doesn't check it as it checks `inputs`, and a wrong one only
   * goes to the ErrorHandler. Give an input its value in `inputs`, unless it
   * comes from a signal of the test's or is bound two ways.
   *
   * As for `inputs`, plain Vitest compiles just in time, where Angular sees
   * `@Input()`, `@Output()` and `inputs` and `outputs` metadata, but not
   * `input()`, `model()` or `output()`.
   */
  bindings?: Binding[];
  /**
   * The link that started the app, such as `myapp://orders/42`, as when the
   * person opens the app from a link with one of angular.json's
   * `deepLinkSchemes` while it's closed.
   *
   * `LynxLinking.getInitialURL()` returns it, and with `provideRouter()` the
   * app's first screen is the link's route, with nothing under it to go back
   * to. A link whose route the router can't find starts the app at `/`
   * instead. Left out, the app starts from its icon: `getInitialURL()` is
   * `null`. A link that arrives while the app is open is `openLink()`'s.
   */
  initialURL?: string;
  /**
   * The platform the phone reports, such as `'Android'`, spelled as Lynx's
   * `SystemInfo.platform` spells it.
   *
   * It's set on both threads before the app starts, so the page's platform
   * class (`platform-android`), `LynxSystemInfo.platform` and code on the
   * background thread all read it, and a spec can render each platform's
   * design of a screen. Like setPlatform(), it holds from this render to the
   * end of the test, as a phone doesn't change platform between screens: a
   * later render() or rerender() that leaves it out keeps it. Left out, the
   * render keeps what the test last set, which is the environment's iPhone
   * (`'iOS'`) until the test sets one. Each test starts on iOS again.
   */
  platform?: FakePlatform;
};

/**
 * The global prop the shells hand the link that started the app in, which
 * `LynxLinking.getInitialURL()` reads (see the runtime's linking.ts).
 */
const INITIAL_URL_PROP = 'initialURL';

type LynxGlobals = { lynx: { __globalProps?: Record<string, unknown> } };

/**
 * Hands the app the link that started it, or none, as the shells do: in the
 * global props, on both threads, before the app's code runs.
 *
 * Each render() sets it or clears it, so a rerender() with another component
 * starts the app the way its own options say rather than with the last
 * render's link. The environment's reset after each test gives each thread a
 * new `lynx`, so nothing carries over to the next test either.
 */
const setInitialURL = (env: any, url: string | undefined): void => {
  // The environment gives both threads a `lynx`, but no global props: the
  // first render() of a test creates them.
  for (const thread of [env.mainThread, env.backgroundThread]) {
    const props = ((thread.globalThis as LynxGlobals).lynx.__globalProps ??=
      {});
    if (url === undefined) {
      delete props[INITIAL_URL_PROP];
    } else {
      props[INITIAL_URL_PROP] = url;
    }
  }
};

export type RenderResult<Q extends Queries = LynxQueries, C = unknown> = {
  /**
   * The JSDOM root element (page element) containing all rendered children.
   */
  container: Element;
  /**
   * Unmount the current Angular app.
   */
  unmount: () => void;
  /**
   * Change inputs that `render()` set, keeping the component and its state,
   * then run change detection. Inputs left out keep their values: Angular has
   * no way to put an input back to its initial value.
   *
   * Only inputs `render()` set can change. Angular sets those through
   * `inputBinding()`, and a component with input bindings refuses
   * `setInput()`, so there's no way to set another input later. Give
   * `render()` the input's starting value to change it here.
   */
  rerender(update: { inputs: RenderInputs<C> }): Promise<RenderResult<Q, C>>;
  /**
   * Re-render a (possibly different) component into the same body position,
   * replacing the running app without manually calling cleanup() first.
   */
  rerender<R extends Queries = Q, D = unknown>(
    component: Type<D>,
    options?: RenderOptions<R, NoInfer<D>>,
  ): Promise<RenderResult<R, D>>;
  /**
   * Returns a DocumentFragment snapshot of the container — use for snapshot testing.
   */
  asFragment: () => DocumentFragment;
  /**
   * The Angular ComponentRef for the bootstrapped root component.
   *
   * Key uses:
   *   - `componentRef.injector.get(Token)` — retrieve a service provided to the app.
   *   - `componentRef.instance.someSignal.set(v)` — drive writable signal state directly.
   *
   * Note: `componentRef.setInput()` needs the input metadata that ahead-of-time
   * compilation registers for signal inputs (input()) and @Input() decorators.
   * `ng test` compiles tests that way, so it works there. Under plain Vitest,
   * which compiles components just in time, that metadata isn't available;
   * expose writable signals on the component instance instead.
   *
   * After `render()` with `inputs`, change inputs with `rerender({ inputs })`:
   * Angular refuses `setInput()` on a component whose inputs are bound
   * (NG0317), and so with an `inputBinding()` or `twoWayBinding()` in
   * `bindings`. Output bindings leave it.
   */
  componentRef: ComponentRef<C>;
} & BoundLynxQueries &
  BoundFunctions<Q>;

export type RenderDirectiveOptions<
  Q extends Queries = LynxQueries,
  D = unknown,
> = RenderOptions<Q, D> & {
  /**
   * The element the directive goes on, such as `'view'`, as for Angular's
   * `TestBed.createDirective()`.
   *
   * Left out, it's the element the directive's selector names: `'text'` for
   * `text[appBold]`. renderDirective() refuses a selector that names none
   * (`[appHighlight]`) or several (`view[appX], text[appX]`), as Angular
   * does, and this picks one.
   */
  tagName?: string;
};

export type RenderDirectiveResult<
  Q extends Queries = LynxQueries,
  D = unknown,
> = {
  /**
   * The JSDOM root element (page element). The directive's element is its
   * only child, `container.firstElementChild`.
   */
  container: Element;
  /**
   * The directive, as `DirectiveFixture.directiveInstance` is for
   * `TestBed.createDirective()`.
   */
  directiveInstance: D;
  /**
   * The injector of the directive's element: `injector.get(Token)` reaches
   * the directive's own providers and the app's services, as
   * `componentRef.injector` does for render().
   */
  injector: Injector;
  /**
   * Unmount the current Angular app, destroying the directive.
   */
  unmount: () => void;
  /**
   * Change inputs that `renderDirective()` set, keeping the directive and its
   * state, then run change detection. Inputs left out keep their values, and
   * only inputs `renderDirective()` set can change, as for render()'s
   * `rerender({ inputs })`.
   */
  rerender(update: {
    inputs: RenderInputs<D>;
  }): Promise<RenderDirectiveResult<Q, D>>;
  /**
   * Returns a DocumentFragment snapshot of the container — use for snapshot testing.
   */
  asFragment: () => DocumentFragment;
} & BoundLynxQueries &
  BoundFunctions<Q>;

type EnvironmentProvider = Provider | EnvironmentProviders;

/**
 * The providers importProvidersFrom() collects from `sources`, in its order.
 * It keeps each provider a module declares as the same object, and returns
 * them in `ɵproviders`, the list Angular's own injector reads.
 */
const collectProviders = (sources: unknown[]): EnvironmentProvider[] =>
  (
    importProvidersFrom(sources as Type<unknown>[]) as unknown as {
      ɵproviders: EnvironmentProvider[];
    }
  ).ɵproviders;

let browserProviders: Set<EnvironmentProvider> | undefined;

/**
 * The providers BrowserTestingModule and the BrowserModule it imports
 * declare, which render() leaves out of the environment's: BrowserModule's
 * DOM renderer and ErrorHandler would replace Lynx's. Collected once, since
 * they're the same objects each time.
 */
const browserModuleProviders = (): Set<EnvironmentProvider> =>
  (browserProviders ??= new Set(
    collectProviders([BrowserTestingModule, BrowserModule]),
  ));

/**
 * The providers of TestBed's test environment, other than the browser's, as
 * TestBed gives every TestBed test.
 *
 * `ng test` puts angular.json's `providersFile` there: Angular's unit-test
 * builder declares the file's providers in an NgModule and passes it to
 * `initTestEnvironment()` next to BrowserTestingModule. render() bootstraps an
 * app of its own rather than TestBed's, so without this a spec rendered with
 * none of them, and had to repeat the app's `provideIcons()` (#1055).
 *
 * Angular collects the environment's modules in one pass, as for TestBed, so
 * the order, `forRoot()` providers, `forwardRef()`s and modules imported
 * twice come out as there. Then the browser modules' providers come out,
 * wherever they were imported: directly, as the builder passes it, or
 * through another module, as the older BrowserDynamicTestingModule does.
 * Their module classes stay registered, which is harmless: constructing them
 * does nothing without their providers.
 *
 * Read at each render(), since a spec can reset the environment or set up
 * another.
 */
const testEnvironmentProviders = (): EnvironmentProvider[] => {
  // null until initTestEnvironment(), as under plain Vitest without a setup
  // that calls it.
  const ngModule = getTestBed().ngModule as unknown;
  if (!ngModule) return [];
  const browser = browserModuleProviders();
  return collectProviders([ngModule]).filter(
    (provider) => !browser.has(provider),
  );
};

let currentAppRef: ApplicationRef | null = null;

/**
 * Whether TestBed has created its test module, which `TestBed.inject()` does
 * first. It's the check TestBed's own `overrideProvider()` makes before it
 * throws "Cannot override provider when the test module has already been
 * instantiated", and the only one that holds for every service: the module's
 * injector keeps each one it creates, along with the SystemInfo it read.
 * render() doesn't create it (its app is its own), and Angular's reset after
 * each test, or `TestBed.resetTestingModule()`, drops it. TestBed has no
 * public way to ask, so this reads the field that check reads; a missing
 * field reads as no module, so a later Angular that renames it lets the call
 * through, as before this check, rather than throwing in every spec.
 */
const testBedModuleCreated = (): boolean =>
  (getTestBed() as unknown as { _testModuleRef?: unknown })._testModuleRef !=
  null;

export const cleanup = (): void => {
  if (currentAppRef) {
    const ref = currentAppRef;
    currentAppRef = null;
    ref.destroy();
  }
};

/**
 * Makes the phone report `platform`, such as `'Android'`, for the rest of the
 * test, so a spec can check what each platform's design of a screen shows.
 * render()'s `platform` option does the same, from that render to the end of
 * the test.
 *
 * Set it before render(), or before a spec that renders nothing creates a
 * service with `TestBed.inject()`: on a phone the platform never changes
 * while the app runs, so the page's platform class and `LynxSystemInfo` read
 * it once, as the app starts. That's why it throws while an app render()
 * started is running, and once TestBed has created its test module, as
 * `TestBed.overrideProvider()` does. Each test starts on iOS, the
 * environment's iPhone.
 *
 * It changes only the platform `SystemInfo` reports: the rest, such as its
 * `osVersion`, stays the environment's.
 *
 * @example
 * ```ts
 * setPlatform('Android');
 * const { container } = await render(Settings);
 * expect(container).toHaveClass('platform-android');
 * ```
 *
 * @param platform - The platform, spelled as Lynx's `SystemInfo.platform`
 *   spells it: `'Android'`, `'iOS'`, `'Harmony'`, `'macOS'` or `'windows'`.
 *   Not `'web'`, which it throws for.
 */
export const setPlatform = (platform: FakePlatform): void => {
  if (currentAppRef) {
    throw new Error(
      "setPlatform() can't change the platform of the app render() started: it read the platform as it started, as an app does on a phone. " +
        "Call setPlatform() before render(), or pass render()'s platform option.",
    );
  }
  if (testBedModuleCreated()) {
    throw new Error(
      "setPlatform() can't change the platform of the services TestBed has created: LynxSystemInfo read the platform as it was created, as an app does on a phone. " +
        'Call setPlatform() before TestBed.inject(), for example in beforeEach.',
    );
  }
  const env = (globalThis as any).lynxTestingEnv;
  // The global is the main thread's SystemInfo only while it's the main
  // thread's turn (see reportPlatform()).
  env.switchToMainThread();
  reportPlatform(env, platform);
};

/**
 * The microtask turns that passed between bootstrap and an
 * `await bootstrapApplication()` resuming, as measured on Angular 22.2: the
 * promise chain its bootstrap returns through.
 */
const BOOTSTRAP_MICROTASK_TURNS = 6;

/**
 * Lets the microtasks the first change detection queued run, as many turns as
 * awaiting bootstrapApplication() did, so render() keeps its timing.
 *
 * Only microtasks: waiting for a timer would hang a test that turned on fake
 * timers, and would run the component's own timers before render() returns.
 */
const settleBootstrapMicrotasks = async (): Promise<void> => {
  for (let turn = 0; turn < BOOTSTRAP_MICROTASK_TURNS; turn++) {
    await Promise.resolve();
  }
};

/**
 * What render() or renderDirective() renders: the class, what it is, and the
 * inputs a template binds, which `inputs` and `rerender({ inputs })` are
 * checked against.
 */
type Rendered = {
  readonly caller: 'render()' | 'renderDirective()';
  readonly kind: 'component' | 'directive';
  readonly name: string;
  readonly inputs: readonly RenderedInput[];
};

/** An input, by its property and the name a template binds. */
type RenderedInput = {
  readonly propName: string;
  readonly templateName: string;
};

/**
 * The inputs a definition's `hostDirectives` expose on it, by the name a
 * template binds: `{ directive: Color, inputs: ['color: tone'] }` exposes
 * Color's `color` as `tone`. A template can bind those, and so can an
 * inputBinding(), so render() and renderDirective() accept them too.
 *
 * Only a host directive's own inputs can be exposed: Angular refuses one it
 * has from its own host directives (NG0311). The definitions hold the host
 * directives as Angular's HostDirectivesFeature leaves them: resolved, or,
 * when they're written with forwardRef(), a function that returns the
 * configs, which this reads as Angular's createHostDirectiveDef() does.
 */
const hostDirectiveInputs = (
  definition: Pick<DirectiveDef<unknown>, 'hostDirectives'>,
): RenderedInput[] =>
  (definition.hostDirectives ?? [])
    .flatMap((entry) =>
      typeof entry === 'function'
        ? entry().map((config) =>
            typeof config === 'function'
              ? { directive: resolveForwardRef(config), inputs: {} }
              : {
                  directive: resolveForwardRef(config.directive),
                  inputs: bindingPairsToMap(config.inputs),
                },
          )
        : [entry],
    )
    .flatMap(({ directive, inputs: exposed }) => {
      const hostDirective = getDirectiveDef(directive);
      // Not a directive: Angular says so when it renders it.
      if (!hostDirective) return [];
      const available = directiveInputs(hostDirective);
      // Only the inputs it lists are exposed, each under its alias.
      return Object.entries(exposed).flatMap(([publicName, alias]) =>
        available
          .filter(({ templateName }) => templateName === publicName)
          .map(({ propName }) => ({ propName, templateName: alias })),
      );
    });

/**
 * A config's `inputs` as Angular's bindingArrayToMap() reads them: pairs of
 * the host directive's name and the name it's exposed under.
 */
const bindingPairsToMap = (
  pairs: readonly string[] = [],
): Record<string, string> => {
  const map: Record<string, string> = {};
  for (let i = 0; i < pairs.length; i += 2) map[pairs[i]] = pairs[i + 1];
  return map;
};

/**
 * A directive definition's own inputs, keyed by the name a template binds,
 * each with its property first.
 */
const directiveInputs = (
  definition: Pick<DirectiveDef<unknown>, 'inputs'>,
): RenderedInput[] =>
  Object.entries(definition.inputs).map(([templateName, [propName]]) => ({
    propName,
    templateName,
  }));

/**
 * Returns the component's mirror, after the check bootstrapApplication() makes:
 * that it's a standalone component. appRef.bootstrap() doesn't check, and given
 * a plain class it fails reading the missing definition, with a TypeError that
 * doesn't say what's wrong.
 */
const reflectRootComponent = <C>(component: Type<C>): ComponentMirror<C> => {
  const mirror = reflectComponentType(component);
  if (!mirror) {
    // A directive is the likely mix-up, since both are classes Angular
    // compiled: say which function renders one.
    throw new Error(
      getDirectiveDef(component)
        ? `render() can't render ${component.name}: it's a directive. Render it with renderDirective().`
        : `render() can't render ${component.name}: it isn't an Angular component. Give it the @Component decorator.`,
    );
  }
  if (!mirror.isStandalone) {
    throw new Error(
      `render() can't render ${component.name}: it isn't standalone, and render() bootstraps it as an app's root component. Remove standalone: false.`,
    );
  }
  return mirror;
};

/**
 * Throws unless each name is one of the inputs of what's rendered, as a
 * template binds it.
 *
 * Angular reports a binding to a missing input during the first change
 * detection, which bootstrap runs inside a try/catch that hands the error to
 * the ErrorHandler and carries on. The test would go on with the input unset,
 * and LynxErrorHandler reports through lynx.reportError, which prints nothing
 * in a test, so render() checks first and names the inputs the component has.
 */
const assertInputsExist = (
  rendered: Rendered,
  names: string[],
  caller: string,
): void => {
  const templateNames = new Set(
    rendered.inputs.map((input) => input.templateName),
  );
  const missing = names.find((name) => !templateNames.has(name));
  if (missing === undefined) return;

  const { name } = rendered;
  // An aliased input's property name is the natural thing to type, since
  // that's what the component's code reads; say which name to use instead.
  const aliased = rendered.inputs.find((input) => input.propName === missing);
  if (aliased) {
    throw new Error(
      `${caller} can't set "${missing}": it's the property of ${name}'s "${aliased.templateName}" input. Use "${aliased.templateName}", the name a template binds.`,
    );
  }
  const known = rendered.inputs
    .map((input) => `"${input.templateName}"`)
    .join(', ');
  throw new Error(
    `${caller} can't set "${missing}": ${name} has no input by that name. ` +
      (known ? `Its inputs are ${known}. ` : 'It has no inputs. ') +
      `Plain Vitest compiles ${rendered.kind}s just in time, where Angular sees no input() or model() inputs; ng test compiles them ahead of time.`,
  );
};

/**
 * The app render() or renderDirective() started, with what both results
 * share.
 */
type RenderedApp = {
  /** container, unmount, asFragment and the queries. */
  readonly shared: {
    container: Element;
    unmount: () => void;
    asFragment: () => DocumentFragment;
  };
  /** Changes inputs the render bound, then runs change detection. */
  readonly changeInputs: (changed: Record<string, unknown>) => void;
};

/**
 * Starts a Lynx app for render() or renderDirective(): `mount` puts what's
 * rendered in it, with `options.inputs` as `bindings` and then
 * `options.bindings`, where render() calls appRef.bootstrap(). It resolves
 * once the first change detection has run.
 */
const renderApp = async (
  rendered: Rendered,
  options: RenderOptions<Queries, unknown>,
  mount: (appRef: ApplicationRef, bindings: Binding[]) => void,
): Promise<RenderedApp> => {
  const { caller, kind } = rendered;
  const inputs: Record<string, unknown> = { ...options.inputs };
  const boundNames = new Set(Object.keys(inputs));
  assertInputsExist(rendered, [...boundNames], caller);

  // Switch to main thread so PAPI functions (__CreatePage, __CreateView, …)
  // are available as globals. LynxDocument requires them to create elements.
  const env = (globalThis as any).lynxTestingEnv;
  env.switchToMainThread();

  // Before createApplication(): provideRouter() reads the link while the
  // app's providers start, to pick the router's first route.
  setInitialURL(env, options.initialURL);
  // Before createApplication() too: the page takes its platform class as the
  // app's root element is created, and LynxSystemInfo keeps the SystemInfo it
  // first reads.
  if (options.platform !== undefined) reportPlatform(env, options.platform);

  // Clear JSDOM body so previous render's elements are gone.
  const doc = (globalThis as any).document as Document;
  doc.body.innerHTML = '';

  // Each input reads its value from this signal. A binding is evaluated in the
  // root view on every change detection, so rerender({ inputs }) only has to
  // set the signal: reading it marks the root view for refresh, and Angular
  // passes the new value on as a parent template's binding would. With no
  // inputs there are no input bindings, so componentRef.setInput() still
  // works, unless options.bindings has some.
  const inputValues = signal(inputs);
  const bindings = [
    ...[...boundNames].map((name) =>
      inputBinding(name, () => inputValues()[name]),
    ),
    ...(options.bindings ?? []),
  ];

  // bootstrapApplication() takes no bindings, and setting inputs after it
  // returns would be too late: bootstrap runs the first change detection, so
  // ngOnInit would see the defaults and reading an unset required input would
  // throw (NG0950). createApplication() plus appRef.bootstrap() is the same
  // bootstrap, split so the bindings can go in.
  const appRef = await createApplication({
    // No provideZonelessChangeDetection(): zoneless is Angular's default
    // without Zone.js, so the app boots as an app's config boots it.
    providers: [
      provideRenderer(),
      // BrowserModule's providers include Angular's DOM renderer factory,
      // which an app on Lynx doesn't have: a library that wraps it, as
      // angular-three does, wraps Lynx's renderer there (the runtime's
      // ɵenableDomRenderer()), and so it does here.
      ɵprovideLynxDomRendererFactory2(),
      // After render()'s own, as an app's config follows them, and ahead of
      // the spec's, so a spec can override one.
      ...testEnvironmentProviders(),
      ...(options.providers ?? []),
    ],
  });

  // Set before bootstrapping, so cleanup() destroys the app even when the
  // component throws while it's created.
  currentAppRef = appRef;

  // LynxDocument.createRootElement() runs during bootstrap, calling
  // __CreatePage which appends the <page> element to document.body.
  mount(appRef, bindings);
  // What bootstrapApplication() does next: the splash screen goes at the
  // first frame, unless the app's provideSplashScreen() says when. A spec
  // reads LynxSplashScreen.visible() to see that it went.
  ɵhideSplashScreenUnlessProvided(appRef);

  // Force a synchronous CD cycle so signal-initialized state is reflected in
  // the DOM before we return. bootstrap already triggers one CD, but work it
  // starts may defer follow-up updates to a microtask: ngModel writes its
  // value a microtask later, and the control only shows it at the next CD.
  // Awaiting bootstrapApplication() let those run first, so wait as long.
  await settleBootstrapMicrotasks();
  appRef.tick();

  // elementTree.root is the JSDOM <page> element created by __CreatePage.
  const container = (globalThis as any).elementTree.root as Element;

  /**
   * rerender({ inputs }): updates the bound inputs in place and runs change
   * detection, so the DOM shows them when the promise resolves.
   */
  const changeInputs = (changed: Record<string, unknown>): void => {
    // A result whose app was unmounted, or replaced by a later render(), has
    // no component left to change. Setting the signal would do nothing, and
    // the tick would only warn that the app is destroyed.
    if (currentAppRef !== appRef) {
      throw new Error(
        `rerender({ inputs }) has no ${kind} to change: it was unmounted, or a later render() replaced it.`,
      );
    }
    const names = Object.keys(changed);
    assertInputsExist(rendered, names, 'rerender({ inputs })');
    const unbound = names.find((name) => !boundNames.has(name));
    if (unbound !== undefined) {
      throw new Error(
        `rerender({ inputs }) can only change inputs ${caller} set, and ${caller} didn't set "${unbound}". ` +
          `Give it a starting value in ${caller}'s inputs: Angular sets those through input bindings, and a ${kind} with input bindings can't take other inputs.`,
      );
    }
    inputValues.update((values) => ({ ...values, ...changed }));
    appRef.tick();
  };

  return {
    shared: {
      container,
      unmount: () => cleanup(),
      asFragment: () =>
        document.createRange().createContextualFragment(container.outerHTML),
      ...(getQueriesForElement(
        container as HTMLElement,
        {
          ...queries,
          ...options.queries,
        } as any,
      ) as object),
    },
    changeInputs,
  };
};

/**
 * Renders `rootComponent` as a Lynx app's root component, with
 * `options.inputs` bound to its inputs and `options.bindings` to what they
 * name, and resolves once the first change detection has run.
 */
export const render = async <Q extends Queries = LynxQueries, C = unknown>(
  rootComponent: Type<C>,
  options: RenderOptions<Q, NoInfer<C>> = {},
): Promise<RenderResult<Q, C>> => {
  cleanup();

  const mirror = reflectRootComponent(rootComponent);
  let componentRef!: ComponentRef<C>;
  const app = await renderApp(
    {
      caller: 'render()',
      kind: 'component',
      name: rootComponent.name,
      inputs: [
        ...mirror.inputs,
        ...hostDirectiveInputs(getComponentDef(rootComponent)!),
      ],
    },
    options as RenderOptions<Queries, unknown>,
    (appRef, bindings) => {
      componentRef = appRef.bootstrap(rootComponent, { bindings });
    },
  );

  const result = {
    ...app.shared,
    rerender: async (
      componentOrUpdate: Type<unknown> | { inputs: Record<string, unknown> },
      newOptions?: RenderOptions<Queries, unknown>,
    ) => {
      // A component is a class, so a function; the update is a plain object.
      if (typeof componentOrUpdate === 'function') {
        return render(componentOrUpdate, newOptions);
      }
      app.changeInputs(componentOrUpdate.inputs);
      return result;
    },
    componentRef,
  } as unknown as RenderResult<Q, C>;
  return result;
};

/**
 * The tag name renderDirective() puts the directive on: `options.tagName`, or
 * else the one the directive's selector names. The same steps and errors as
 * Angular's `TestBed.createDirective()`.
 */
const directiveTagName = (
  directive: Type<unknown>,
  selectors: readonly (readonly unknown[])[],
  tagName: string | undefined,
): string => {
  if (tagName) return tagName;
  // Each selector of a list (`view[a], text[a]`) starts with its tag name,
  // empty when it names none (`[a]`).
  const tagNames = selectors
    .map(([selectorTagName]) => selectorTagName as string)
    .filter(Boolean);
  const [fromSelector] = tagNames;
  if (tagNames.some((name) => name !== fromSelector)) {
    throw new Error(
      `Directive ${directive.name} specifies multiple tag names in its selector ` +
        `(${tagNames.join(', ')}). Specify which tag name should be used via the \`tagName\` ` +
        `key in the options parameter.`,
    );
  }
  if (!fromSelector) {
    throw new Error(
      `Cannot determine tag name for ${directive.name}, because one was not set in ` +
        `the options object and the selector for ${directive.name} does not ` +
        `include a tag name. Specify which tag name should be used via the \`tagName\` ` +
        `key in the options parameter.`,
    );
  }
  return fromSelector;
};

/**
 * The root component renderDirective() bootstraps: an empty one, on the
 * `<page>`, as every Lynx app's root is. The directive goes on an element of
 * its own under it, since a `<page>` can't be a `<view>` or a `<text>`.
 *
 * Written as the definition the Angular compiler emits, as Angular's own
 * `DirectiveTestHost` in `@angular/core/testing` is: the library is compiled
 * by tsc, not the Angular compiler, and has no template to compile anyway.
 */
class DirectiveTestRoot {
  static ɵfac = (): DirectiveTestRoot => new DirectiveTestRoot();
  static ɵcmp = defineComponent({
    type: DirectiveTestRoot,
    selectors: [['ng-directive-test-root']],
    decls: 0,
    vars: 0,
    template: () => {},
    encapsulation: ViewEncapsulation.None,
  });
}

/** The DirectiveTestHost for each tag name, made the first time it's used. */
const directiveTestHosts = new Map<string, Type<unknown>>();

/**
 * An empty component whose element is a `<tagName>`, which renderDirective()
 * puts the directive on, as `TestBed.createDirective()` puts it on its
 * `DirectiveTestHost`.
 *
 * Angular makes a component's element from its selector's tag name when it
 * isn't given one, so there's one of these for each tag name. TestBed gives
 * its host an element it made first, but the Lynx renderer hands Angular the
 * app's `<page>` for any root element it asks for (selectRootElement()).
 */
const directiveTestHost = (tagName: string): Type<unknown> => {
  let host = directiveTestHosts.get(tagName);
  if (!host) {
    class DirectiveTestHost {
      static ɵfac = (): DirectiveTestHost => new DirectiveTestHost();
      static ɵcmp = defineComponent({
        type: DirectiveTestHost,
        selectors: [[tagName]],
        decls: 0,
        vars: 0,
        template: () => {},
        encapsulation: ViewEncapsulation.None,
      });
    }
    host = DirectiveTestHost;
    directiveTestHosts.set(tagName, host);
  }
  return host;
};

/**
 * Returns the directive's definition, after checking it's a standalone
 * directive. Angular's createComponent() applies only standalone ones to the
 * element it creates (NG0907), and a plain class or a component would fail
 * there without saying what's wrong.
 */
const directiveDefinition = <D>(directive: Type<D>) => {
  if (reflectComponentType(directive)) {
    throw new Error(
      `renderDirective() can't render ${directive.name}: it's a component. Render it with render().`,
    );
  }
  const definition = getDirectiveDef<D>(directive);
  if (!definition) {
    throw new Error(
      `renderDirective() can't render ${directive.name}: it isn't an Angular directive. Give it the @Directive decorator.`,
    );
  }
  if (!definition.standalone) {
    throw new Error(
      `renderDirective() can't render ${directive.name}: it isn't standalone, and Angular applies only standalone directives to an element it creates. Remove standalone: false.`,
    );
  }
  return definition;
};

/**
 * Renders `directive` on a Lynx element, as Angular's
 * `TestBed.createDirective()` renders one on the DOM: on an element of
 * `options.tagName`, or else of the tag its selector names, under the app's
 * `<page>`. `options.inputs` are bound to its inputs and `options.bindings` to
 * what they name, and it resolves once the first change detection has run.
 */
export const renderDirective = async <
  Q extends Queries = LynxQueries,
  D = unknown,
>(
  directive: Type<D>,
  options: RenderDirectiveOptions<Q, NoInfer<D>> = {},
): Promise<RenderDirectiveResult<Q, D>> => {
  cleanup();

  const definition = directiveDefinition(directive);
  const tagName = directiveTagName(
    directive,
    definition.selectors,
    options.tagName,
  );

  let hostRef!: ComponentRef<unknown>;
  const app = await renderApp(
    {
      caller: 'renderDirective()',
      kind: 'directive',
      name: directive.name,
      inputs: [
        ...directiveInputs(definition),
        ...hostDirectiveInputs(definition),
      ],
    },
    options as RenderOptions<Queries, unknown>,
    (appRef, bindings) => {
      const page = appRef.bootstrap(DirectiveTestRoot).location.nativeElement;
      // Angular creates the `<tagName>` and applies the directive to it, with
      // the inputs bound, as TestBed.createDirective() does.
      hostRef = createComponent(directiveTestHost(tagName), {
        environmentInjector: appRef.injector,
        directives: [{ type: directive, bindings }],
      });
      appRef.injector
        .get(RendererFactory2)
        .createRenderer(null, null)
        .appendChild(page, hostRef.location.nativeElement);
      // Destroyed before the page it's in, as an element of a template is, so
      // the directive's ngOnDestroy runs while its element is still there.
      appRef.onDestroy(() => hostRef.destroy());
      // Change detection checks the views attached to the app, so the
      // directive's host bindings and inputs update as a template's would.
      appRef.attachView(hostRef.hostView);
      // The first change detection, which bootstrap runs for the root
      // component, with bootstrap's handling: an error goes to the
      // ErrorHandler and the render carries on.
      try {
        appRef.tick();
      } catch (error) {
        appRef.injector.get(ErrorHandler).handleError(error);
      }
    },
  );

  const result = {
    ...app.shared,
    // Where TestBed.createDirective() finds it.
    directiveInstance: hostRef.injector.get(directive, undefined, {
      self: true,
    }),
    injector: hostRef.injector,
    rerender: async (update: { inputs: Record<string, unknown> }) => {
      app.changeInputs(update.inputs);
      return result;
    },
  } as unknown as RenderDirectiveResult<Q, D>;
  return result;
};

/**
 * Wait for all pending Angular reactive updates to flush through the pipeline.
 * Call this after programmatic signal changes that happen outside event handlers.
 */
export const waitForUpdate = async (): Promise<void> => {
  // Yield to the microtask/macrotask queue so zoneless CD scheduler can enqueue.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  // Then force synchronous CD to apply any queued updates to the DOM.
  currentAppRef?.tick();
};
