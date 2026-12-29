import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  CompileDiagnostic,
  CompileRequest,
} from '../testing/element-events-compiler.mjs';

// These types do their work in Angular's template type-checker, which Vitest
// doesn't run. So the test compiles components with the compiler `ng build`
// uses, with strictTemplates as `ng new` sets it, and reads its errors. All
// the components are in one fixture file, compiled once with the runtime's
// public API, which also type-checks the runtime's own host listeners.

const here = dirname(fileURLToPath(import.meta.url));
const fixtureFile = join(here, '__fixture__.ts');
const publicApi = join(here, '../../public-api.ts');
const compiler = join(here, '../testing/element-events-compiler.mts');

type Case = {
  readonly name: string;
  readonly template: string;
  /** The component class's body. */
  readonly members: string;
  /** The errors Angular reports for the component, in order. */
  readonly errors: readonly string[];
};

/**
 * A case that passes `$event` to a `never` parameter, so that the error names
 * the type Angular inferred for it.
 */
const probe = (template: string, type: string): Case => ({
  name: `${template} → ${type}`,
  template,
  members: 'protected $p(event: never): void {}',
  errors: [
    `Argument of type '${type}' is not assignable to parameter of type 'never'.`,
  ],
});

const cases: readonly Case[] = [
  // The events every element fires.
  probe('<view (bindtap)="$p($event)"></view>', 'TouchEvent'),
  probe('<view (capture-catchtouchmove)="$p($event)"></view>', 'TouchEvent'),
  probe('<view (global-bindtap)="$p($event)"></view>', 'TouchEvent'),
  probe('<view (bindmousedown)="$p($event)"></view>', 'MouseEvent'),
  probe('<view (global-bindmousedown)="$p($event)"></view>', 'MouseEvent'),
  probe(
    '<view (bindlayoutchange)="$p($event)"></view>',
    'LynxEvent<LayoutChangeDetail>',
  ),
  probe(
    '<image (capture-bindlayoutchange)="$p($event)" />',
    'LynxEvent<LayoutChangeDetail>',
  ),
  probe(
    '<input (bindlayoutchange)="$p($event)" />',
    'LynxEvent<LayoutChangeDetail>',
  ),
  probe(
    '<view (binduidisappear)="$p($event)"></view>',
    'LynxEvent<UIAppearanceDetail>',
  ),
  probe('<view (bindanimationend)="$p($event)"></view>', 'AnimationEvent'),
  probe('<view (bindtransitionstart)="$p($event)"></view>', 'TransitionEvent'),
  probe(
    '<view (bindaccessibilityaction)="$p($event)"></view>',
    'LynxEvent<AccessibilityActionDetail>',
  ),
  // Each element's own events, on a Lynx-only tag…
  probe('<image (bindload)="$p($event)" />', 'LynxEvent<ImageLoadDetail>'),
  probe('<image (binderror)="$p($event)" />', 'LynxEvent<ImageErrorDetail>'),
  probe('<image (bindstartplay)="$p($event)" />', 'LynxEvent'),
  probe('<svg (bindload)="$p($event)"></svg>', 'LynxEvent<ImageLoadDetail>'),
  probe(
    '<text (bindlayout)="$p($event)"></text>',
    'LynxEvent<TextLayoutDetail>',
  ),
  probe(
    '<text (bindselectionchange)="$p($event)"></text>',
    'LynxEvent<TextSelectionChangeDetail>',
  ),
  probe(
    '<scroll-view (bindscroll)="$p($event)"></scroll-view>',
    'LynxEvent<ScrollDetail>',
  ),
  probe(
    '<scroll-view (bindcontentsizechanged)="$p($event)"></scroll-view>',
    'LynxEvent<ScrollDetail>',
  ),
  probe(
    '<list (bindscroll)="$p($event)"></list>',
    'LynxEvent<ListScrollDetail>',
  ),
  probe(
    '<list (bindscrollstatechange)="$p($event)"></list>',
    'LynxEvent<ListScrollStateChangeDetail>',
  ),
  probe(
    '<list (bindlayoutcomplete)="$p($event)"></list>',
    'LynxEvent<ListLayoutCompleteDetail>',
  ),
  probe('<list (bindsnap)="$p($event)"></list>', 'LynxEvent<ListSnapDetail>'),
  probe(
    '<overlay (bindoverlaytouch)="$p($event)"></overlay>',
    'LynxEvent<OverlayTouchDetail>',
  ),
  probe(
    '<overlay (binderror)="$p($event)"></overlay>',
    'LynxEvent<OverlayErrorDetail>',
  ),
  probe(
    '<refresh (bindstartrefresh)="$p($event)"></refresh>',
    'LynxEvent<RefreshStartDetail>',
  ),
  probe(
    '<refresh (bindheaderoffset)="$p($event)"></refresh>',
    'LynxEvent<RefreshHeaderOffsetDetail>',
  ),
  probe(
    '<scroll-coordinator (bindoffset)="$p($event)"></scroll-coordinator>',
    'LynxEvent<ScrollCoordinatorOffsetDetail>',
  ),
  probe(
    '<viewpager (bindwillchange)="$p($event)"></viewpager>',
    'LynxEvent<ViewPagerChangeDetail>',
  ),
  probe(
    '<viewpager (bindoffsetchange)="$p($event)"></viewpager>',
    'LynxEvent<ViewPagerOffsetChangeDetail>',
  ),
  probe('<webview (bindload)="$p($event)" />', 'LynxEvent'),
  probe(
    '<webview (bindmessage)="$p($event)" />',
    'LynxEvent<WebViewMessageDetail>',
  ),
  probe(
    '<webview (bindlocationchange)="$p($event)" />',
    'LynxEvent<WebViewUrlDetail>',
  ),
  probe(
    '<map-view (bindmarkertap)="$p($event)" />',
    'LynxEvent<MapMarkerTapDetail>',
  ),
  probe('<map-view (bindmaptap)="$p($event)" />', 'LynxEvent<MapTapDetail>'),
  probe(
    '<map-view (bindcameraidle)="$p($event)" />',
    'LynxEvent<MapCameraIdleDetail>',
  ),
  probe('<map-view (binderror)="$p($event)" />', 'LynxEvent<MapErrorDetail>'),
  // …and on a tag HTML also has.
  probe('<input (bindinput)="$p($event)" />', 'LynxEvent<InputDetail>'),
  probe('<input (bindconfirm)="$p($event)" />', 'LynxEvent<InputValueDetail>'),
  probe(
    '<input (bindkeyboardheightchange)="$p($event)" />',
    'LynxEvent<KeyboardHeightDetail>',
  ),
  probe(
    '<textarea (bindbeforeinput)="$p($event)"></textarea>',
    'LynxEvent<BeforeInputDetail>',
  ),
  probe(
    '<textarea (bindline)="$p($event)"></textarea>',
    'LynxEvent<TextareaLineDetail>',
  ),
  // `line` is <textarea>'s alone.
  probe('<input (bindline)="$p($event)" />', 'Event'),
  probe(
    '<textarea (bindselection)="$p($event)"></textarea>',
    'LynxEvent<InputSelectionDetail>',
  ),
  probe(
    '<video (bindtimeupdate)="$p($event)"></video>',
    'LynxEvent<VideoTimeUpdateDetail>',
  ),
  probe(
    '<video (binderror)="$p($event)"></video>',
    'LynxEvent<VideoErrorDetail>',
  ),
  probe(
    '<frame (bindload)="$p($event)"></frame>',
    'LynxEvent<FrameLoadDetail>',
  ),
  probe(
    '<frame (bindloadmetrics)="$p($event)"></frame>',
    'LynxEvent<FrameLoadMetricsDetail>',
  ),
  // An event the element doesn't fire stays the DOM's Event.
  probe('<view (bindload)="$p($event)"></view>', 'Event'),
  // An element of the app's own, declared through the public API as a
  // host's own would be (see the fixture below).
  probe(
    '<native-switch (bindchange)="$p($event)" />',
    'LynxEvent<NativeSwitchChange>',
  ),
  probe('<native-switch (bindtap)="$p($event)" />', 'TouchEvent'),
  {
    name: "an app element's attribute, with its type",
    template: '<native-switch [checked]="on" />',
    members: 'protected on = true;',
    errors: [],
  },
  {
    name: "an app element's attribute, with the wrong type",
    template: '<native-switch [checked]="label" />',
    members: "protected label = 'on';",
    errors: [`Type 'string' is not assignable to type 'boolean | undefined'.`],
  },
  // A true/false input written as a static attribute: bare for true, or
  // spelled out.
  {
    name: 'a bare android-incognito',
    template: '<input type="email" android-incognito />',
    members: '',
    errors: [],
  },
  {
    name: 'android-incognito written as false',
    template: '<input type="email" android-incognito="false" />',
    members: '',
    errors: [],
  },
  // The fields' other true/false inputs, on both fields, as Angular's own
  // boolean inputs take `<x disabled>`. Bound, each still takes a boolean
  // and nothing else.
  // `<textarea>` isn't a void element, so it has a closing tag.
  ...(
    [
      ['input', ' />'],
      ['textarea', '></textarea>'],
    ] as const
  ).flatMap(([tag, end]) =>
    [
      'readonly',
      'disabled',
      'show-soft-input-on-focus',
      'ios-auto-correct',
      'ios-spell-check',
      'android-fullscreen-mode',
      ...(tag === 'textarea' ? ['bounces', 'enable-scroll-bar'] : []),
    ].flatMap((name): Case[] => [
      {
        name: `a bare ${name} on <${tag}>`,
        template: `<${tag} ${name}${end}`,
        members: '',
        errors: [],
      },
      {
        name: `${name} written as false on <${tag}>`,
        template: `<${tag} ${name}="false"${end}`,
        members: '',
        errors: [],
      },
      {
        name: `${name} bound to a boolean on <${tag}>`,
        template: `<${tag} [${name}]="on"${end}`,
        members: 'protected on = true;',
        errors: [],
      },
      {
        name: `${name} bound to a number on <${tag}>`,
        template: `<${tag} [${name}]="count"${end}`,
        members: 'protected count = 1;',
        errors: [
          `Type 'number' is not assignable to type 'boolean | "" | "true" | "false" | undefined'.`,
        ],
      },
    ]),
  ),
  // Every other element's true/false inputs (#1385), the same four ways.
  ...(
    [
      [
        'scroll-view',
        [
          'enable-scroll',
          'bounces',
          'scroll-bar-enable',
          'enable-nested-scroll',
          'experimental-android-enable-new-overflow',
        ],
      ],
      [
        'list',
        [
          'enable-scroll',
          'enable-nested-scroll',
          'bounces',
          'sticky',
          'scroll-bar-enable',
          'need-visible-item-info',
          'need-layout-complete-info',
          'enable-async-list',
          'enable-insert-platform-view-operation',
          'harmony-scroll-edge-effect',
        ],
      ],
      ['list-item', ['full-span', 'sticky-top', 'sticky-bottom', 'recyclable']],
      ['image', ['auto-size', 'autoplay', 'defer-src-invalidation']],
      ['video', ['loop', 'muted']],
      ['overlay', ['visible', 'ios-enable-swipe-back', 'events-pass-through']],
      [
        'text',
        [
          'text-selection',
          'custom-context-menu',
          'include-font-padding',
          'tail-color-convert',
          'text-fake-bold',
          'custom-text-selection',
          'android-emoji-compat',
        ],
      ],
      [
        'viewpager',
        [
          'enable-scroll',
          'bounces',
          'android-always-overscroll',
          'android-force-can-scroll',
          'ios-gesture-direction',
          'keep-item-view',
        ],
      ],
      [
        'scroll-coordinator',
        [
          'enable-scroll',
          'bounces',
          'header-over-slot',
          'enable-scroll-bar',
          'android-nested-scroll-as-child',
          'ios-force-scroll-detach',
          'ios-scrolls-to-top',
          'android-adapt-to-empty-slot',
        ],
      ],
      ['scroll-coordinator-slot-drag', ['enable-drag']],
      ['webview', ['bounces', 'scroll-bar-enable', 'enable-debug', 'use-osr']],
      ['frame', ['auto-width', 'auto-height', 'enable-multi-async-thread']],
      [
        'blur-view',
        [
          'enable-auto-blur',
          'experimental-update-blur-radius',
          'glass-interactive',
        ],
      ],
      ['refresh', ['enable-refresh']],
      ['title-bar-view', ['moveable']],
      ['map-view', ['show-location', 'enable-gestures']],
    ] as const
  ).flatMap(([tag, names]) =>
    names.flatMap((name): Case[] => [
      {
        name: `a bare ${name} on <${tag}>`,
        template: `<${tag} ${name}></${tag}>`,
        members: '',
        errors: [],
      },
      {
        name: `${name} written as false on <${tag}>`,
        template: `<${tag} ${name}="false"></${tag}>`,
        members: '',
        errors: [],
      },
      {
        name: `${name} bound to a boolean on <${tag}>`,
        template: `<${tag} [${name}]="on"></${tag}>`,
        members: 'protected on = true;',
        errors: [],
      },
      {
        name: `${name} bound to a number on <${tag}>`,
        template: `<${tag} [${name}]="count"></${tag}>`,
        members: 'protected count = 1;',
        errors: [
          `Type 'number' is not assignable to type 'boolean | "" | "true" | "false" | undefined'.`,
        ],
      },
    ]),
  ),
  {
    name: "a map's places, from an app's own objects",
    template:
      '<map-view [camera]="home" [markers]="shops" [lines]="[{ coordinates: shops }]" color-scheme="dark" />',
    members:
      "protected home = { latitude: 1, longitude: 2, zoom: 3 }; protected shops = [{ id: 'a', latitude: 1, longitude: 2, name: 'A' }];",
    errors: [],
  },
  {
    name: 'a map marker without an id',
    template: '<map-view [markers]="[{ latitude: 1, longitude: 2 }]" />',
    members: '',
    errors: [
      `Type '{ latitude: number; longitude: number; }' is not assignable to type 'LynxMapMarker'.`,
    ],
  },
  // The autocomplete tokens the app builds read, as on the web, and any other
  // string, which compiles as Angular's DOM schema lets it (the field gets no
  // hint on iOS and Android, and a warning in development).
  {
    name: 'autocomplete with a token the app builds read',
    template:
      '<input autocomplete="username" /><input type="password" autocomplete="current-password" />',
    members: '',
    errors: [],
  },
  {
    name: 'autocomplete bound to the type the field takes',
    template: '<input [autocomplete]="hint" />',
    members: "protected hint: LynxAutocomplete = 'one-time-code';",
    errors: [],
  },
  {
    name: "autocomplete with tokens the app builds don't read",
    template:
      '<input autocomplete="street-address" /><input autocomplete="username webauthn" />',
    members: '',
    errors: [],
  },
  {
    name: 'autocomplete bound to any string',
    template: '<input [autocomplete]="hint" />',
    members: "protected hint = 'given-name';",
    errors: [],
  },
  // The autocapitalize values the app builds read, as on the web, and any
  // other string, which compiles as Angular's DOM schema lets it (the field
  // keeps the platform's capitalization, and a warning in development).
  {
    name: 'autocapitalize with a value the app builds read',
    template:
      '<input autocapitalize="none" /><textarea autocapitalize="words"></textarea>',
    members: '',
    errors: [],
  },
  {
    name: 'autocapitalize bound to the type the field takes',
    template:
      '<input [autocapitalize]="caps" /><textarea [autocapitalize]="caps"></textarea>',
    members: "protected caps: LynxAutocapitalize = 'characters';",
    errors: [],
  },
  {
    name: 'autocapitalize bound to any string',
    template:
      '<input [autocapitalize]="caps" /><textarea [autocapitalize]="caps"></textarea>',
    members: "protected caps = 'shout';",
    errors: [],
  },
  {
    name: 'a handler declared apart from the template',
    template: '<image [src]="url" (bindload)="loaded($event)" />',
    members: `
      protected readonly url = 'https://example.com/a.png';
      protected size?: ImageLoadDetail;
      protected loaded({ detail }: LynxEvent<ImageLoadDetail>): void {
        this.size = detail;
      }`,
    errors: [],
  },
  {
    name: 'a field the detail lacks',
    template: '<image (bindload)="width = $event.detail.size" />',
    members: 'protected width = 0;',
    errors: [`Property 'size' does not exist on type 'ImageLoadDetail'.`],
  },
  {
    name: 'a DOM event field Lynx events lack',
    template: '<input (bindinput)="time = $event.timeStamp" />',
    members: 'protected time = 0;',
    errors: [
      `Property 'timeStamp' does not exist on type 'LynxEvent<InputDetail>'. Did you mean 'timestamp'?`,
    ],
  },
  {
    // What the docs said to write before these types: it no longer compiles.
    name: 'a handler that takes a DOM Event',
    template: '<input (bindinput)="onInput($event)" />',
    members: 'protected onInput(event: Event): void {}',
    errors: [
      `Argument of type 'LynxEvent<InputDetail>' is not assignable to parameter of type 'Event'.`,
    ],
  },
];

const fixtureSource = [
  "import { Component, Directive } from '@angular/core';",
  "import { LYNX_ELEMENTS } from '../lynx-elements';",
  "import type { ImageLoadDetail } from './element-events';",
  "import type { LynxEvent } from './lynx-event';",
  "import { type LynxAutocapitalize, type LynxAutocomplete, LynxElementAttributes, type LynxTagElement, type WithPrefixes } from '../../public-api';",
  // A native element of the app's own, `<native-switch>`, typed as the docs
  // say: its attributes from a directive, its events from the tag's entry.
  `
type NativeSwitchChange = { readonly checked: boolean };

@Directive({ selector: 'native-switch', inputs: ['checked'] })
export class NativeSwitch extends LynxElementAttributes {
  declare checked?: boolean;
}

declare global {
  interface HTMLElementTagNameMap {
    'native-switch': LynxTagElement<WithPrefixes<{ bindchange: LynxEvent<NativeSwitchChange> }>>;
  }
}`,
  ...cases.map(
    ({ template, members }, index) => `
@Component({
  selector: 'app-case-${index}',
  imports: [LYNX_ELEMENTS${template.includes('native-switch') ? ', NativeSwitch' : ''}],
  template: \`${template}\`,
})
export class Case${index} {
  ${members}
}`,
  ),
].join('\n');

/**
 * Which case's component a position in the fixture falls in.
 */
const caseAt = (position: number): number =>
  fixtureSource.slice(0, position).split("selector: 'app-case-").length - 2;

/**
 * Type-checks the fixture with the runtime, as `ng build` does, in a worker
 * thread that coverage doesn't slow (see testing/element-events-compiler.mts).
 */
const compile = (): Promise<readonly CompileDiagnostic[]> =>
  new Promise((resolve, reject) => {
    const request: CompileRequest = { fixtureFile, fixtureSource, publicApi };
    const worker = new Worker(compiler, { workerData: request });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) =>
      reject(new Error(`The compile worker exited with code ${code}`)),
    );
  });

describe('element event types', () => {
  let diagnostics: readonly CompileDiagnostic[];

  // The compile takes a second or two on its own, but CI runs every package's
  // tests at once on a few cores, where it has taken 40 to 60 seconds with
  // coverage (issue #741). The limit is there to catch a hung worker, so it
  // leaves room for a busy runner.
  beforeAll(async () => {
    diagnostics = await compile();
  }, 180_000);

  it('type-checks the runtime’s own templates and host listeners', () => {
    const elsewhere = diagnostics
      .filter(({ fileName }) => fileName !== fixtureFile)
      .map(({ fileName, message }) => `${fileName}: ${message}`);
    expect(elsewhere).toEqual([]);
  });

  it.each(cases.map((testCase, index) => ({ ...testCase, index })))(
    '$name',
    ({ index, errors }) => {
      const reported = diagnostics
        .filter(
          ({ fileName, start }) =>
            fileName === fixtureFile && caseAt(start ?? 0) === index,
        )
        .map(({ message }) => message);
      expect(reported).toEqual(errors);
    },
  );
});

describe('the event detail types', () => {
  // The element events page tells an app to import each detail type from
  // the package, for a handler declared apart from its template. Four of
  // them were left out of the public API, so importing one failed to compile
  // (issue #1609).
  it('are all exported from the public API', () => {
    const declared = ['element-events.ts', 'lynx-event.ts'].flatMap((file) =>
      [
        ...readFileSync(join(here, file), 'utf8').matchAll(
          /^export type (\w+Detail)\b/gm,
        ),
      ].map(([, name]) => name!),
    );
    const api = readFileSync(publicApi, 'utf8');
    expect(declared.length).toBeGreaterThan(30);
    expect(
      declared.filter((name) => !new RegExp(`^  ${name},$`, 'm').test(api)),
    ).toEqual([]);
  });
});
