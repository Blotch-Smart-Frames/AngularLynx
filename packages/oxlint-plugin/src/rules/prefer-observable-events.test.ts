import { RuleTester } from 'oxlint/plugins-dev';
import { describe, it } from 'vitest';
import rule from './prefer-observable-events.mjs';

/**
 * Parsed with oxlint's own RuleTester, as no-redundant-on-push's tests are:
 * the rule reads decorators, parameter types and JSDoc comments, which only a
 * real parse gives it.
 */
RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: 'ts' } },
});

const error = (name: string) => ({
  messageId: 'preferObservable',
  data: { name },
});

tester.run('prefer-observable-events', rule as never, {
  valid: [
    {
      name: 'an Observable of the events',
      code: `@Injectable({ providedIn: 'root' })
class Modules {
  events(name: string): Observable<unknown[]> { return EMPTY; }
}`,
    },
    {
      name: 'a deprecated method, with the Observable beside it',
      code: `@Injectable({ providedIn: 'root' })
class BackButton {
  readonly presses = new Observable<void>();
  /**
   * @deprecated Subscribe to presses instead.
   */
  on(handler: () => void): () => void { return () => {}; }
}`,
    },
    {
      name: 'an alias in a namespace or a function, which could shadow a module-level one',
      code: `type Handler = string;
namespace Data {
  export type Handler = () => void;
}
const make = () => {
  type Handler = () => void;
  return 0;
};
@Injectable()
class Events {
  on(callback: Handler): void {}
}`,
    },
    {
      name: 'a deprecated overload',
      code: `@Injectable()
class Modules {
  /** @deprecated Use events(). */
  on(name: string, callback: () => void): void;
  on(name: string, callback: () => void, extra: number): void;
  on(...args: unknown[]): void {}
}`,
    },
    {
      name: 'a class without an Angular decorator',
      code: `@Other()
class Emitter {
  on(name: string, callback: () => void): void {}
}
class Plain {
  addEventListener(name: string, listener: () => void): void {}
}`,
    },
    {
      name: 'type and interface declarations of an outside contract',
      code: `type GlobalEventEmitter = {
  addListener(name: string, listener: (...args: any[]) => void): void;
};
interface Target {
  addEventListener(name: string, listener: () => void): void;
}`,
    },
    {
      name: 'a decorator the rule cannot name',
      code: `@(decorators['Injectable'])()
class Modules {
  on(callback: () => void): void {}
}`,
    },
    {
      name: 'private, protected and computed members',
      code: `@Service()
class Relay {
  #on(callback: () => void): void {}
  private listen(callback: () => void): void {}
  protected subscribe(callback: () => void): void {}
  ['watch'](callback: () => void): void {}
  0(callback: () => void): void {}
  static { void 0; }
}`,
    },
    {
      name: 'names that are not a subscription',
      code: `@Component({ template: '' })
class Screen {
  once(callback: () => void): void {}
  online(callback: () => void): void {}
  watcher(callback: () => void): void {}
  addition(callback: () => void): void {}
  addListeners(callback: () => void): void {}
  get on(): number { return 1; }
}`,
    },
    {
      name: 'subscription names that take no function',
      code: `@Directive({ selector: '[x]' })
class Tracker {
  on(name: string, options: { once: boolean }): void {}
  watchPosition(options?: Options): Observable<Position> { return EMPTY; }
  subscribe(): void {}
  listen = 1;
  addHandler = (name: string) => {};
  addListener = this.make();
  watch(input: Imported): void {}
  watchAll(input: ns.Callback): void {}
  watchUntyped(callback): void {}
}`,
    },
    {
      name: 'an alias that is not a function, or names itself',
      code: `type Options = { once: boolean };
type Loop = Loop | string;
@Injectable()
class Tracker {
  on(options: Options): void {}
  listen(loop: Loop): void {}
}`,
    },
  ],
  invalid: [
    {
      name: 'on() with a callback, as LynxNativeModule.on() was',
      code: `@Injectable({ providedIn: 'root' })
class Modules {
  on(name: string, callback: (...args: unknown[]) => void): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'each subscription name',
      code: `@ng.Service()
class Sensors {
  listen(fn: Function): void {}
  subscribe(fn?: () => void): void {}
  watch(fn: () => void = () => {}): void {}
  watchHeading(...fns: Array<never> | (() => void)): void {}
  addListener(fn: (() => void) | null): void {}
  addChangeListener(fn: () => void): void {}
  addHandler(fn: () => void): void {}
  addBackHandler(fn: () => void): void {}
  'on'(fn: () => void): void {}
}`,
      errors: [
        error('listen'),
        error('subscribe'),
        error('watch'),
        error('watchHeading'),
        error('addListener'),
        error('addChangeListener'),
        error('addHandler'),
        error('addBackHandler'),
        error('on'),
      ],
    },
    {
      name: 'a callback typed by an alias in the same file, declared after the class',
      code: `@Directive
class Tracker {
  public on(handler: Handler): void {}
}
type Handler = Nested;
type Nested = () => void;`,
      errors: [error('on')],
    },
    {
      name: 'a property holding a function, and a class expression',
      code: `const Tracker = @Component({ template: '' }) class {
  readonly on = (fn: () => void) => {};
  listen = function (fn: () => void) {};
};`,
      errors: [error('on'), error('listen')],
    },
    {
      name: 'overloads, reported once',
      code: `@Injectable()
class Modules {
  on(name: string, callback: () => void): void;
  on(name: string): void;
  on(...args: unknown[]): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'an exported module-level alias, with a namespace one of the same name',
      code: `export type Handler = () => void;
namespace Data {
  export type Handler = string;
}
@Injectable()
class Events {
  on(callback: Handler): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'a deprecated static method beside an instance one of the same name',
      code: `@Injectable()
class Events {
  /** @deprecated Use events(). */
  static on(callback: () => void): void {}
  on(callback: () => void): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'a TSDoc comment that mentions the tag without being one',
      code: `@Injectable()
class Modules {
  /** Use \`@deprecated\` to flag members, once events() replaces on(). */
  on(callback: () => void): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'a plain block comment saying deprecated is not TSDoc',
      code: `@Injectable()
class Modules {
  /* @deprecated */
  on(callback: () => void): void {}
}`,
      errors: [error('on')],
    },
    {
      name: 'a line comment saying deprecated is not JSDoc',
      code: `@Injectable()
class Modules {
  // @deprecated
  on(callback: () => void): void {}
}`,
      errors: [error('on')],
    },
  ],
});
