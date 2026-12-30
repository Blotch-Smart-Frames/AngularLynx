---
name: feature-cloud
description: Add, resize, reword, move or remove a bubble in the website home page's "What's in the box" feature cloud, where each bubble names a feature and links to the page that teaches it. Use when a change adds a significant feature an app uses (a new phone capability such as a Lynx* service, a new kind of UI or navigation, an Angular feature that newly works on Lynx, a new way to build, run or ship the app), when a page a bubble links to moves or is renamed, or when asked to update the feature cloud or feature bubbles.
metadata:
  internal: true
---

# Feature cloud

The home page's **What's in the box** section is a few small clouds of bubbles, each with a title. There's one bubble per feature, linking to the page that teaches it. It's a pitch: someone deciding whether to use AngularLynx should see everything big it does at a glance.

The list is `groups` in `packages/website/src/components/home-comps/feature-bubbles/index.tsx`. Add a feature's bubble in the same PR as the feature, as with the public skill: a batch at release time is how features got missed (the cloud sat at 26 bubbles for six weeks while about 30 big features shipped).

## Does it earn a bubble?

**Yes**, when someone choosing a framework would look for it by name, or be glad to find it:

- **A phone capability** the app calls, usually a new `Lynx*` service: NFC, Bluetooth, push notifications, in-app purchases, Sign in with Apple
- **A kind of UI or navigation**: stack transitions, native tabs, pull to refresh, virtual lists, Liquid Glass
- **An Angular or web feature** that newly works on Lynx and that people ask about: `@defer`, WebSockets
- **A way to build, run or ship**: live reload on the device, native plugins, embedding in a native app

**No** for:

- **Part of a feature that has a bubble already**: an option, input, method or event, such as `LynxGeolocation.watchRegion()`, `backgroundAudio` or `<list recycle>`. Its bubble covers it.
- **Fixes, speed-ups, benchmarks, build checks** (`scriptChecks`, `cssChecks`) and testing-library helpers
- **One UI component.** "UI components" covers them all. Only a headline look (Liquid Glass, Dynamic color) or a family (Charts) gets its own.
- **Small helpers** most apps never mention: clipboard, keyboard height, network status, app state, store review
- **A feature without a docs page yet.** A bubble needs somewhere to go.

When unsure, leave it out and say why in the PR. Each weak bubble makes the strong ones harder to spot.

## Write the bubble

```ts
{ label: 'Push notifications', link: '/api/angular-lynx/device/push-notifications', size: 'large' },
```

- **Label:** what a web developer would search for, in 1 to 3 words and under ~22 characters ("Embed in a native app" is the longest).
  - Sentence case ("Dark mode", "Virtual lists"). Write product names as their owners do: Liquid Glass, Sign in with Apple, Google Sign-In, Tailwind CSS, three.js.
  - No API names (`LynxNfc`), no "Lynx" prefix, no "Support for".
  - Don't clash with another bubble: "Calendar events" for `LynxCalendar`, because "Calendar" could be the UI component.
- **Link:** the page that teaches the feature: the guide page if there is one, else its API page.
  - A folder's index page ends in `/` (`/guide/routing/`); a single page doesn't (`/guide/forms`).
  - Link a section with its anchor when the feature is part of a broader page (`/guide/http#real-time-with-websockets`).
- **Size:** how much the feature sells AngularLynx, not how new or how much work it was.
  - `large`: a reason to pick AngularLynx on its own, the kind of thing on a launch slide (push notifications, in-app purchases, Liquid Glass, live reload on the device, the App Store). Keep these to about a fifth of the bubbles (13 of 68 today); when every bubble is large, none is.
  - `medium`: what people check a framework has before they pick it (geolocation, biometrics, charts, testing).
  - `small`: what they'd expect anyway, or what supports something bigger (HTTP, storage, overlays, a splash screen, a share sheet).
  - The sizes are 1.12, 0.9 and 0.76 times the base text (24px on a desktop), set in `index.module.scss`. On a phone they sit closer together. Don't add a larger size: the largest is only a little over the base, so one bubble never fills half a row.
- **Place:** in its group, never just at the end. Put it beside bubbles of a different size and length, so the large ones spread over the group and no row is all long or all short. The groups, in order:
  - **Angular, as you know it:** Angular's own features, working on Lynx
  - **Native UI:** what Lynx draws, the components built on it, and styling
  - **Phone features:** the phone's hardware, screens and services, its game service included
  - **People's data:** what the person keeps on the phone and the app reads with their permission
  - **Sign-in and payments:** accounts, purchases and passes
  - **Build, test and ship:** going further, and the tools
- **A group's title** is two to five words a web developer knows. Six groups are enough to scan: a feature that fits none goes in the nearest one.

## When a feature grows, moves or goes

- **A page moves or is renamed:** point the bubble at the new URL. The `vercel.json` redirect keeps the old one working, but the bubble shouldn't rely on it.
- **Two bubbles turn out to be one feature:** merge them.
- **A group passes ~20 bubbles:** fold the weakest into a broader one rather than adding rows, or split the group in two if both halves have a clear title. With 68 bubbles, the six groups fill 18 rows on a desktop and 33 on a phone. Their length doesn't slow the pop-in (`stagger` spreads it over a fixed 1.6 seconds), but every bubble lengthens the page.
- **A feature is removed:** remove its bubble with it.

## Check

Every link must lead to a page:

```sh
cd packages/website
grep -o "link: '[^']*'" src/components/home-comps/feature-bubbles/index.tsx |
  sed "s/^link: '//; s/'$//; s/#.*//" |
  while read -r link; do
    page="docs${link%/}"
    [ -f "$page.mdx" ] || [ -f "$page/index.mdx" ] || echo "No page for $link"
  done
```

It prints nothing when they all resolve. It doesn't check anchors, so open an anchored link in the dev server and see it scroll to its heading.

Then look at the cloud: run `npx rspress dev` from `packages/website` and scroll to **What's in the box** on the home page, on a desktop and at a phone's width (390px), in light and dark. Check the new bubble's row isn't all long or all short, that no group ends in a row of one bubble on a desktop, and that nothing runs past the screen's edge.

Finally run the website's format, lint and spelling checks (`npm run format`, `npm run lint`, `npm run cspell` in `packages/website`).
