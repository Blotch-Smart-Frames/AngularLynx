---
name: angular-parity
description: Check AngularLynx's public API against the official Angular docs, to see whether it's idiomatic Angular and as close to Angular as it can be. Finds the Angular counterpart of each export, directive, builder option and schematic, compares names, shapes and behavior, checks that an app's configuration lives in angular.json with no extra config files, and sorts every difference into one that has a good Lynx reason (recorded with a detailed explanation on the website, if it isn't already) and one that doesn't (fixed, or filed as an issue). Use when the user asks whether an API is idiomatic or "Angular-like", to cross-check against angular.dev, to audit Angular parity, or before opening a PR that adds or reshapes a public API.
metadata:
  internal: true
---

# Check the API against Angular

AngularLynx's goal is near-1:1 Angular parity (see CLAUDE.md). An Angular developer should be able
to guess our API from Angular's, and an Angular API should work here as it does on the web. This
skill checks that against the official Angular docs, not against memory: Angular's conventions
change between versions, and a model's idea of "idiomatic" is often a version or two old.

Every difference it finds ends one of two ways:

- **It has a good reason.** Lynx can't do what Angular's contract promises, so we differ on
  purpose. The website must say so, with the reason, where an Angular developer will look for it.
- **It doesn't.** We differ by accident, or the reason no longer holds. It gets fixed: in the
  code, in the same PR when that's the job at hand, or in an issue.

## Scope

Pick one, from what the user asked:

| Scope           | What to check                                                                                     | Where to read                                                |
| --------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Named APIs      | The exports, directives, options or schematics the user named, and what they touch                | A detached worktree of `origin/master`                       |
| A branch        | Every public API the branch adds or changes (`git diff origin/master...HEAD`), before its PR opens | The branch's checkout or worktree                            |
| The whole API   | Everything in the table in step 1, split across agents (step 3)                                   | A detached worktree of `origin/master`                       |

The main checkout may be on someone else's branch, so don't read master from it:

```bash
git -C <main> fetch origin
git -C <main> worktree add --detach <scratchpad>/parity/src origin/master
```

Keep everything else the check writes (notes, the findings table, scratch apps) in
`<scratchpad>/parity`, outside the worktree. If the check turns into docs or code changes:

- **Branch scope:** make them on the audited branch, in its checkout or worktree, so they land in
  its PR. A branch off master wouldn't have the APIs or pages the branch adds.
- **Otherwise:** make them on a new branch in its own worktree
  (`git worktree add -b <branch> <path> origin/master`), not in the detached one.

## 1. List what to check

The public surface is everything an app writes or configures:

| Surface                    | Where it's declared                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Runtime exports            | `packages/runtime/src/public-api.ts`                                                      |
| Testing library            | `packages/testing-library/src/index.ts`                                                   |
| Builder options            | `packages/build/builders/*/schema.json`, which is what `angular.json` accepts             |
| Schematics                 | `packages/runtime/schematics/collection.json` and each schematic's `schema.json`          |
| Files the tools read       | Any file besides `angular.json`, `package.json` and the tsconfigs that the build, the native builder or the schematics read from an app (`grep -rln "readFile\|existsSync" packages/build packages/native/src packages/rsbuild-plugin-angular-lynx/src` and `grep -rln "\.read(\|\.exists(\|\.readJson(\|JSONFile" packages/runtime/schematics`, leaving out tests, then read what each one opens) |
| Element directives, inputs | The `LYNX_ELEMENTS` directives, and the attribute and event names their templates take    |
| The UI components          | `packages/ui`, only when the user asks: many follow shadcn's component API on purpose     |

For each item, note what it is: a service, a provider function, a feature function, a token, a
directive, a component, a function that needs an injection context, a type, a builder option or a
schematic option.

## 2. Find the Angular counterpart

Pin the Angular version first. The docs and the source must be the version the audited checkout
uses, which a branch may have changed. Read it from that checkout's lockfile, which works without
`node_modules`. Never read it from the main checkout's installation, which may be another branch's:

```bash
node -p "require('<src>/package-lock.json').packages['node_modules/@angular/core'].version"
```

Then, for each item, find the closest thing Angular has. The first two sources are for finding
it: they search by major or show the latest release, so they can describe a later minor than the
pinned one. Before a finding depends on what Angular has (that an API exists, its signature, its
options, its defaults), confirm it in source 3 or 4, at the pinned version.

1. **The Angular CLI MCP server's `search_documentation`**, with `version` set to the major. It
   searches angular.dev's index for that version and gives URLs to cite. Load it with
   `ToolSearch` (`select:mcp__angular-cli__search_documentation,mcp__angular-cli__get_best_practices`).
   `get_best_practices` gives Angular's current coding rules.
2. **angular.dev itself**: the API reference (`https://angular.dev/api/<package>/<Symbol>`), the
   guides (`https://angular.dev/guide/...`) and the style guide
   (`https://angular.dev/style-guide`). Read pages with the `web-fetch` agent (or WebFetch).
   angular.dev documents the latest release; for an older major, use `https://v<major>.angular.dev`.
3. **The docs' source at the release's tag**, to confirm what the first two found, at the pinned
   version. Angular tags releases `v<version>` (`v22.3.1`; tags before 22 have no `v`), and each minor has
   a `<major>.<minor>.x` branch:

   ```bash
   gh api "repos/angular/angular/contents/adev/src/content/guide?ref=v22.3.1" --jq '.[].name'
   gh api "repos/angular/angular/contents/adev/src/content/best-practices/style-guide.md?ref=v22.3.1" --jq .content | base64 -d
   ```

   The guides are under `adev/src/content/guide/` (`di`, `routing`, `forms`, `signals`, `testing`,
   `animations`, `i18n`, `zoneless.md`, ...), the style guide and error-handling advice under
   `best-practices/`, error codes under `reference/errors/`.
4. **The installed type declarations**, for exact signatures, overloads and option names:
   `node_modules/@angular/<package>/types/*.d.ts` (or `index.d.ts`) in the audited checkout. They
   settle what a doc page leaves vague. A detached worktree has no `node_modules`: use the main
   checkout's only when its `@angular/core/package.json` has the pinned version, and otherwise
   read the package's source at its tag, in the repository that owns it:

   | Packages                                                           | Repository             | Source                                                       |
   | ------------------------------------------------------------------ | ---------------------- | ------------------------------------------------------------ |
   | `core`, `common`, `router`, `forms`, `platform-*`, `localize`      | `angular/angular`      | `packages/<package>/src`                                     |
   | `@angular/build`, `@schematics/angular`, `@angular/cli`            | `angular/angular-cli`  | `packages/angular/build/src`, `packages/schematics/angular`  |
   | `@angular/cdk`, `@angular/material`                                | `angular/components`   | `src/cdk`, `src/material`                                    |

   Each tags its releases `v<version>`, with its own version numbers: read the installed
   version of that package, not `@angular/core`'s. A builder option's schema is at
   `packages/angular/build/src/builders/<builder>/schema.json` in `angular/angular-cli`.

Where Angular has nothing for the concept, look at the packages the Angular team ships for the
same job before deciding there's no counterpart:

- **`@angular/cdk`** for device- and UI-level services: `Clipboard`, `BreakpointObserver`,
  `LiveAnnouncer` and `FocusMonitor`, `Overlay`, `Dialog`, `Portal`, `Directionality`, `Platform`,
  virtual scrolling, drag and drop. Its docs are at `https://material.angular.dev/cdk` and its
  source in `angular/components`.
- **`@angular/platform-server`** and **`@angular/platform-browser`** for how Angular itself fits
  a platform that isn't a browser: what it provides under Angular's tokens, and how its
  `provide*()` functions and `with*()` features are shaped.
- **`@angular/build`** and **`@schematics/angular`** for builder and schematic options:
  ours should take Angular's option names and defaults wherever they mean the same thing.

No counterpart at all (Haptics, NFC, Bluetooth) is fine. Those are still checked against
Angular's general conventions in step 4.

## 3. For the whole API, split the work

Give each slice to a `general-purpose` agent, all sent in one message. A split that follows the
API sidebar (`packages/website/rspress.config.ts`) keeps each agent's reading small:

- App setup and DI: bootstrap, `provideRenderer()`, errors and logging, locale, host data
- Routing: `provideRouter()`, the outlets, location, route reuse, deep links, back button
- Templates: element directives and their inputs and events, value accessors, `LYNX_ELEMENTS`,
  list directives, portals and overlays
- Device and host services: everything under "Device and Host" in the API sidebar
- UI services, animation, gestures and the main thread
- Tooling: builder options, schematics, the testing library

Brief each agent like this, with its slice filled in:

```text
You're checking part of AngularLynx's public API against the official Angular docs, to find where
it isn't idiomatic Angular. Read the code from <scratchpad>/parity/src and edit nothing there.
Angular version: <version>. Your items: <list, with file paths>.

For each item:
1. Read its source, TSDoc and its page under packages/website/docs/api.
2. Find its closest Angular counterpart, citing the docs: the Angular CLI MCP server's
   search_documentation (version <major>), angular.dev pages, adev/src/content at tag v<version>
   in angular/angular, and node_modules/@angular/*/types for exact signatures. Also look in
   @angular/cdk, platform-browser and platform-server when Angular core has nothing.
3. Compare them on every point of the checklist below.
4. For each difference, give the reason AngularLynx has for it, from the code's comments, the
   website, investigations/lynx-vs-web-differences.md or the git log (`git log -S<name>`), and
   say whether it's a good reason by the rules below.
5. Search packages/website/docs for where the difference is explained (grep for the name and
   for Angular's name). Quote it, or say it's missing.

<the checklist from step 4 and the rules from step 5>

Report each difference as:
- item: the AngularLynx API, with file:line
- angular: the counterpart and its doc URL, or "none"
- difference: what an Angular developer would get wrong, in one sentence
- reason: the reason, with where it's written down, or "none found"
- verdict: justified | fixable | gap | unverified
- documented: page:line and quote | partly (what's missing) | no
- fix: one line (the rename, reshape, renderer fix, or the docs to add)
```

Re-check every finding yourself before acting on it: open the cited lines and the cited Angular
page, and drop what doesn't hold. An agent handed "is this idiomatic?" tends to find a difference
in everything.

## 4. Compare

Go through each point that applies. "Angular" here means what the docs for the pinned version
say, quoted or linked, not a habit.

**Names**

- Angular's name for the same concept, if there is one. A new word for something Angular already
  names makes people search twice. A `Lynx` prefix on our implementation of an Angular abstraction
  (`LynxLocationStrategy`, `LynxErrorHandler`) is fine, because apps inject Angular's token, not
  our class.
- Angular's naming patterns: `provideX()` for providers, `withX()` for their features,
  `SCREAMING_CASE` `InjectionToken`s, `xGuard`/`xResolver`/`xInterceptor` for functional router and
  HTTP pieces, `injectX()` for helpers that call `inject()`, and the style guide's rules for class,
  file, selector and member names.
- Outputs and events: no `on` prefix on outputs; Lynx's own event names (`bindtap`) stay as they
  are, the way the web keeps DOM event names.
- Selectors: elements and attributes the way Angular's own directives take them (`routerLink`,
  `ngModel`): camelCase attributes, kebab-case element selectors.

**Shape**

- Standalone only: provider functions returning `EnvironmentProviders`
  (`makeEnvironmentProviders`), never an NgModule to import.
- Services are `@Injectable({ providedIn: 'root' })` and reached with `inject()`. When we
  implement an Angular abstraction, apps inject **Angular's** token (`Location`, `ErrorHandler`,
  `LOCALE_ID`, `IMAGE_CONFIG`), and ours is what's provided for it.
- State is a read-only `Signal` (`asReadonly()`), derived state `computed()`. A stream of events
  is an `Observable` or an `output()`, where Angular uses one. A one-off async result is a
  `Promise` (as `Router.navigate()`) or a `resource()`, where Angular uses one.
- Inputs are `input()`, `input.required()` or `model()`, with `booleanAttribute` and
  `numberAttribute` transforms where Angular's own directives use them, so `<x disabled>` works.
- Configuration is an options object (`provideX({ ... })`, `withX(...)`), with Angular's option
  names when the meaning is the same.
- Functions that call `inject()` say so, and take `{ injector }` as `toSignal()` and `effect()`
  do, so they work outside an injection context.

**Lifecycle and errors**

- Cleanup follows `DestroyRef`: a subscription made in a component ends with it (as
  `takeUntilDestroyed()` and `effect()` do), or returns something with `unsubscribe()` or a
  cleanup function, not a separate `unsubscribe(id)` call.
- Errors go to Angular's `ErrorHandler`, and errors a developer causes say what to do, as
  Angular's `NG0xxx` errors do.
- Behavior matches the counterpart's contract: defaults, timing (before or after change
  detection), and what happens on destroy. Read the counterpart's guide, not just its signature.

**Templates and tooling**

- Template syntax is Angular's: `[prop]`, `(event)`, `[(model)]`, `@if`/`@for`, `host` bindings.
  Something written as an Angular directive should work with Angular's own directives on the same
  element (`routerLink`, `formControl`, `RouterLinkActive`).
- Builders take `@angular/build:application`'s option names and defaults, schematics
  `@schematics/angular`'s, and `ng` commands behave as they do in a web app.
- Tests: what works with `TestBed` and `ComponentFixture` on the web works under `ng test` here.

**Configuration: angular.json, and no extra config files**

An Angular project is configured in `angular.json`. The other files Angular uses are either a
standard tool's own (`tsconfig.json`, `.postcssrc.json`) or named by an `angular.json` option,
as `proxyConfig` names `proxy.conf.json`. Angular never finds a file of its own format by looking
in a folder. That's the convention to follow, and the project has decided to hold AngularLynx to
it: #1051 moved native plugins out of an `angular-lynx-plugin.json` in each plugin's folder, and
gives the reasons. For each thing an app configures, check:

- **It's in `angular.json`**: a builder option declared in `packages/build/builders/*/schema.json`,
  or a workspace or project field Angular itself defines, such as the project's `i18n` block
  (`sourceLocale`, `locales`), which `add-i18n` writes. Then the CLI validates it before the
  build, editors complete it, and a builder option can be overridden in `configurations` and with
  `ng build --configuration`. A separate file gets none of that, and is one more format to
  document and keep in step forever.
- **A file of Angular's or a standard tool's is fine**: one Angular's own docs tell you to create
  (`proxy.conf.json`, referenced by `proxyConfig`), or one the tool reads itself
  (`.postcssrc.json`, which `add-tailwind` writes as Angular CLI does).
- **A list of things is an array of objects**, as Angular's own `assets` (`{ glob, input,
  output }`), `fileReplacements` (`{ replace, with }`) and `budgets` are, not a list of paths to
  files that each describe one.
- **The app needs no file that `ng new` and `ng add` don't make.** A file the app must write, or
  must keep beside its code (a manifest, a `*.config.json`, a dotfile), is a `fixable` difference.
  An optional file for running without the Angular CLI (`lynx.config.ts` for plain rspeedy) is
  fine, as long as `angular.json` alone is enough.
- **A package describes itself in its `package.json`**, as Angular's packages do with
  `schematics` and `ng-update`, not in a file of our own.
- **Another tool's format** (Lynx Autolink's `lynx.lib.json`, Capacitor's) is a reason to keep its
  key names inside the `angular.json` entry, not a reason to keep its file. The exception is a tool
  the build really runs that reads the file itself: then the file is required, and is better
  generated from `angular.json` at build time than written by hand. Check the build does run it
  (`grep -rn <file name> packages/native/src packages/build`) before keeping a file for it.

**Parity, the other way round**

- Does Angular's own API for this already work on Lynx, so the AngularLynx one isn't needed? If
  ours only exists because Angular's was broken here, the fix is to make Angular's work (CLAUDE.md:
  fix the renderer rather than building workarounds), and keep ours only if it adds something.
- Router-driven over component APIs: where Angular expresses something through the router
  (routes, `routerLink`, outlets, guards), ours should too, not through a component's own methods
  that an app calls by hand.

## 5. Judge each difference

**Good reasons** (the difference is `justified`):

- Lynx doesn't have what Angular's contract needs: a DOM, `document`, a URL bar, HTML parsing, a
  CSS feature, a second thread that Angular could run on.
- Following Angular would make the API lie: it would promise something we can't keep on iOS or
  Android.
- The native platforms require it: permissions, app lifecycle, the back gesture, App Store rules.
- A measured cost on a device, with the numbers written down in a PR, an issue or
  `packages/website/docs/guide/benchmarks.mdx`.

**Not good reasons** (the difference is `fixable`):

- It was easier to build that way, or "it works".
- React Lynx or Lynx's own naming does it that way. React Lynx is the reference for how a renderer
  drives Lynx, not for what an Angular API looks like.
- It's always been that way. Before renaming or reshaping, check the project's policy on breaking
  changes (memory, or ask). A breaking change is said in the PR, and once apps depend on the API,
  it gets an `ng update` migration in `packages/runtime/schematics/migrations.json`.
- An old Angular did it that way. Compare with the pinned version.
- Another tool keeps it in its own file. Configuration goes in `angular.json` (step 4), and only
  the other tool's key names carry over.

An Angular API that doesn't work on Lynx at all is a `gap`, not a difference: it's a bug or a
missing feature, and goes to step 7 with the fixable ones. Whatever the docs or the code can't
settle is `unverified`, and goes to the user.

## 6. Record the justified differences on the website

Check what's already there before writing. Search `packages/website/docs` for the AngularLynx
name and the Angular name, and read `docs/guide/coming-from-web.mdx` in full: it's the page an
Angular developer reads first. A difference is recorded only if the page says **what** differs
**and why**. A row in the compatibility table with no reason, or a reason with no link to the
details, counts as partly recorded.

Each recorded difference answers four questions, in this order:

1. **What Angular does**, linking to its angular.dev page.
2. **What AngularLynx does instead.**
3. **Why**: the Lynx or native reason, in terms a web developer knows. No renderer internals
   outside the Renderer Internals page, and no comparisons with React Lynx or Vue Lynx
   (`packages/website/CLAUDE.md`).
4. **What to write**: the code that works, if it isn't the same.

Put it where people look:

- **On the API's own page**, under its heading in `docs/api/**`, as a bolded bullet like the
  existing ones: "**Unlike Angular's `ErrorHandler`, it doesn't call `console.error`.** ...".
  This is where the detail goes.
- **In `docs/guide/coming-from-web.mdx`**, when a ported web app would hit it: a row in the
  cheat sheet or the compatibility table (⚠️ or ❌), with a short reason and a link to the page
  above. Keep its tables to one line per row.
- **On the guide page for the feature** (`docs/guide/**`), when the difference changes how you'd
  do the task, such as routing or forms.
- **In `investigations/lynx-vs-web-differences.md`**, when the reason is a Lynx behavior that
  isn't written down there yet (CLAUDE.md asks for every one).

Write in the website's style (`packages/website/CLAUDE.md`): the payoff first, short sentences,
one idea per paragraph. Put anything with braces or `<...>` in backticks, since MDX reads them as
code. Then check the pages build and pass the linters:

```bash
cd <worktree> && npm ci
cd <worktree>/packages/website && node scripts/prepare-examples.mjs && npx rspress build
```

A fresh worktree has no `node_modules`, and the build, oxfmt and cspell all need them. Run
`npm ci` rather than linking the main checkout's: the website has its own
`packages/website/node_modules`, which a link at the root doesn't bring. Skip it only in a
checkout you installed yourself, whose `package-lock.json` hasn't changed since: after a branch
changes the lockfile, the build and linters would run against the old packages. When unsure, run
it. (`npm ls` can't tell you: it fails in this monorepo even when the install matches.)

In a fresh worktree, `prepare-examples.mjs` also builds every example that has no `dist/`. First
put a placeholder `dist/.placeholder` in each example without one, and delete them and their empty
`dist/` folders afterward. Run `npx oxfmt <file>` on each changed file, and `npm run cspell`
(the `fix-spelling` skill, when it reports words).

A difference that's new to app developers also belongs in the public skill: run the
`update-angular-lynx-skill` skill with `content` on the branch before the PR opens.

## 7. Propose the rest

Don't rename, reshape or file anything before the user has seen the list. Show:

- **Recorded already**: the justified differences the docs explain, with the page.
- **Recorded now**: the docs you wrote in step 6, with the branch.
- **Fixable and gaps**: a table of item, Angular's counterpart (linked), the difference, and the
  proposed fix, marking which are breaking.
- **Unverified**: the questions only the user can answer.

Then wait. When they choose:

- **A fix in the current PR** (branch scope): make it, with its test and docs, and run the
  `update-angular-lynx-skill` skill.
- **An issue**: one per fix, as the `audit-docs` skill files them (its steps 5 to 8): the symptom
  in an Angular developer's words as the title, `## Where` with the file and Angular's doc URL,
  `## Suggested fix`, and `enhancement` for a reshape or `bug` for a gap. Search
  `gh issue list --state all --search <name>` first, and comment on an existing issue instead of
  filing a duplicate.

## 8. Clean up

Remove the detached worktree when you're done:

```bash
git -C <main> worktree remove <scratchpad>/parity/src
```

A worktree with docs or code changes stays until its PR merges; the `post-merge-cleanup` skill
removes it then.
