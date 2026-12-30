<p align="center">
  <img src="https://angularlynx.js.org/logo.png" alt="AngularLynx" width="200" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@blotch/angular-lynx"><img src="https://img.shields.io/npm/v/@blotch/angular-lynx.svg" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@blotch/angular-lynx"><img src="https://img.shields.io/npm/dm/@blotch/angular-lynx.svg" alt="npm downloads" /></a>
  <a href="https://github.com/Blotch-Smart-Frames/AngularLynx/blob/master/LICENSE"><img src="https://img.shields.io/github/license/Blotch-Smart-Frames/AngularLynx.svg" alt="license" /></a>
  <a href="https://github.com/Blotch-Smart-Frames/AngularLynx/actions"><img src="https://img.shields.io/github/actions/workflow/status/Blotch-Smart-Frames/AngularLynx/ci.yml?branch=master" alt="build status" /></a>
</p>

# AngularLynx

Build native mobile apps with Angular. AngularLynx renders Angular components to native iOS, Android, and Web UI via the [Lynx](https://lynxjs.org/) runtime by ByteDance.

<p align="center">
  <img src="https://angularlynx.js.org/demo.gif" alt="The same Angular app, the Facet showcase, running natively on iOS and Android and on the web through Lynx for Web" width="870" />
</p>

## Quick Start

```bash
npm create angular-lynx my-app
```

Or add to an existing Angular project:

```bash
ng add @blotch/angular-lynx
```

Full documentation at [angularlynx.js.org](https://angularlynx.js.org).

## Packages

| Package                                                                         | Description                                                                                                                 |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [`@blotch/angular-lynx`](./packages/runtime)                                    | Angular `Renderer2` bridging to Lynx's native element APIs                                                                  |
| [`@blotch/angular-lynx-build`](./packages/build)                                | Angular CLI builders — `ng build` / `ng serve` / `ng test` for Lynx, and `ng build --platform ios\|android` for native apps |
| [`@blotch/rsbuild-plugin-angular-lynx`](./packages/rsbuild-plugin-angular-lynx) | Rsbuild plugin — Angular AOT compiler + Lynx dual-thread bundling                                                           |
| [`@blotch/angular-lynx-native`](./packages/native)                              | Native app builder — the Swift and Kotlin shells `ng build --platform` builds into iOS and Android apps                     |
| [`@blotch/angular-lynx-testing-library`](./packages/testing-library)            | Testing utilities — `render()`, `fireEvent` and fakes of the phone's services for `ng test`                                 |
| [`@blotch/dolan`](./packages/dolan)                                             | CLI that copies `@blotch/ui` components into your project                                                                   |
| [`create-angular-lynx`](./packages/create-angular-lynx)                         | `npm create angular-lynx` — makes a new app with everything set up                                                          |
| [`examples/kitchen-sink-app`](./examples/kitchen-sink-app)                      | Flagship demo app (`npm run demo`) — routing, signals, and `@blotch/dolan` UI components on Lynx                            |

## Architecture

Monorepo split into build-time and runtime stages:

```mermaid
graph TB
    subgraph build ["Build Time"]
        direction TB
        src["kitchen-sink-app<br/><i>Angular components using<br/>Lynx elements (view, text, ...)</i>"]
        builder["@blotch/angular-lynx-build<br/><i>ng build / ng serve / ng test</i>"]
        plugin["@blotch/rsbuild-plugin-angular-lynx<br/><i>RSpeedy/Rsbuild plugin +<br/>Angular compiler (webpack)</i>"]
        bundle[".lynx.bundle<br/><i>main-thread JS + background-thread JS<br/>+ CSS + template</i>"]

        src --> builder --> plugin --> bundle
    end

    subgraph device ["Runtime (on device)"]
        direction TB
        engine["Lynx Engine<br/><i>C++ core + PrimJS</i>"]

        subgraph main ["Main Thread"]
            app_logic["Your Angular app<br/><i>components, change detection, signals,<br/>routing, event handlers</i>"]
            renderer["runtime<br/><i>LynxRenderer → Renderer2</i>"]
            globals["Global __* functions<br/><i>__CreateElement, __AppendElement,<br/>__SetAttribute, __AddEvent, ...</i>"]
            native["Native UI Elements"]

            app_logic --> renderer --> globals --> native
        end

        subgraph bg ["Background Thread"]
            bg_calls["Module-level code<br/><i>backgroundFn(), and the runtime's bridges<br/>to NativeModules and fetch</i>"]
        end

        app_logic -- "callOnBackground()" --> bg_calls

        engine --> main
        engine --> bg
    end

    bundle --> engine

    subgraph dev ["Dev Flow"]
        direction LR
        dev_server["Dev Server<br/><i>ng serve</i>"]
        explorer["Lynx Explorer App<br/><i>scan QR code</i>"]

        dev_server -- "serves bundle" --> explorer
    end

    explorer -- "embeds" --> engine
```

## Development

```bash
npm install && npm run build   # Build the packages (not the examples or the website)
npm run demo                   # Start dev server (ng serve)
npm run build:examples         # Build every example, 4 at a time
npm run build:all              # The packages and the website, which builds every example
```

Scan the QR code with [Lynx Explorer](https://lynxjs.org/guide/start/quick-start.html) to run on your phone. Saving a file updates the app in place. Turn on Lynx DevTool in Explorer's settings tab so it can also reload the app, for changes it can't apply in place.

## Credits

- [Angular](https://github.com/angular/angular)
- [Angular Rspack](https://github.com/nrwl/angular-rspack.git)
- [Lynx](https://github.com/lynx-family)
