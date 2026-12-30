# Release tooling

The list of packages we publish to npm, and the scripts that set their version, check it and publish them. Private: it is never published itself.

## Releasing

1. Set every published package to the new version, from the repo root:

   ```sh
   npm run set-version 22.3.0
   ```

2. Empty `UNRELEASED` in `packages/website/src/components/next-release/unreleased.ts`. It lists the website's pages about things npm didn't have yet, and puts the "Needs the next release" note on each. Emptying it takes the note off all of them.
3. Check the docs (the website, the READMEs and `skills/angular-lynx`) against each PR since the last release, and fix what's no longer true.
4. Commit the result and get it onto `master`.
5. Publish a GitHub release `v22.3.0` on that commit, which makes the tag. Publishing the release starts `publish.yml`:

   ```sh
   gh release create v22.3.0 --target <commit> --title v22.3.0 --notes-file <notes> --generate-notes --latest
   ```

   If a tag `v22.3.0` already exists (`git ls-remote --tags origin 'v22.3.0' 'v22.3.0^{}'`), `gh release create` uses it and ignores `--target`, so the release would publish whatever commit it's on. Keep it only when it's on `<commit>`: for an annotated tag that's the `^{}` line, since its plain line is the tag object; otherwise delete it first (`git push origin :refs/tags/v22.3.0`).

Pushing a tag on its own publishes nothing. It used to start `publish.yml`, which made a release too easy to start by accident (a `git push --tags`, or a tag on the wrong commit); a GitHub release is one deliberate step, with its notes. A release saved as a draft starts it when it's published. A manual run of `publish.yml` from a branch or a tag is a dry run: it checks the versions and packs the tarballs, and publishes nothing.

`publish.yml` refuses a release whose tag doesn't match the version in the repository. It used to write the tag's version into the packages at build time instead, and never committed it, which is how 22.2.1 was published while the repository still said 22.2.0.

### When a publish stops part-way

If the publish job fails after some packages are on npm (a network error, an npm outage, a token that expired), rerun the run's failed jobs (`gh run rerun <run-id> --failed`, or **Re-run failed jobs** on the run's page). Finish it straight away: until the whole release is out, the published packages ask for versions npm doesn't have yet, and `ng add @blotch/angular-lynx` fails in every new app.

`publish-tarballs.ts` asks npm for each package's version first (`npm view <name>@<version> dist.integrity`) and skips the ones it already has, so the rerun publishes only what's missing, in the same order. It skips a version only if npm has it from the same tarball: it compares the registry's `dist.integrity` with the tarball's sha512. Rerunning only the failed jobs keeps the first attempt's `e2e-tarballs`, the ones it published from. If npm has a version from another build (a rerun of every job packs the packages again), the script stops before publishing anything, so one release never mixes two builds; finish that release by hand from the tarballs npm already has, or make the next one. A registry lookup that fails for any reason other than "not found" stops the rerun too, rather than taking the version as unpublished: rerun it again once npm answers. A version npm has from the same tarball but without provenance (published by hand rather than by `publish.yml`) still lets the rest go out, then fails the job naming it, so a green publish means every package has provenance; npm can't add it to a version afterwards.

It publishes only once the release's commit has passed both halves of the release gate: `e2e.yml`'s full matrix with the native runs, and `ci.yml`'s builds, lint and unit tests. The E2E tests build one app with every native feature turned on, so a mistake only an app without some feature meets can pass them; 22.3.7 was published unable to build any app without notifications (#1336). The unit tests cover those apps, so a failing one stops the release before anything reaches npm.

## What's here

| File                      | Used by                                          | Does                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/packages.ts`         | everything below, `packages/e2e`, the lint rule  | The single list of published packages, in publish order. A public workspace package missing from it fails the E2E tests' Layer 1. Also `NG_UPDATE_PACKAGE_GROUP`, the packages `ng update` moves together                                                                                                                                                                                                       |
| `src/set-version.ts`      | `npm run set-version <version>`                  | Sets every published package's `version`, the exact version one pins another at (`@blotch/angular-lynx-build` → the rsbuild plugin and the native builder), and the exact version each peers on another at (the builders, the rsbuild plugin and the testing library on `@blotch/angular-lynx`, as Angular's packages peer on `@angular/core`), and updates `package-lock.json`. Doesn't commit, tag or publish |
| `src/check-version.ts`    | `publish.yml`, before anything is built          | Fails unless every published package, every pin between them and every peer between them is at the release's version                                                                                                                                                                                                                                                                                            |
| `src/publish-tarballs.ts` | `publish.yml`                                    | Publishes the tarballs the E2E release gate tested, in publish order, skipping each version npm already has from the same tarball, so a rerun finishes a release that stopped part-way (its logic, in `src/publish-plan.ts`, has unit tests: `npm test` here)                                                                                                                                                   |
| `src/wait-for-npm.ts`     | `publish.yml`, before the post-publish E2E check | Waits until npm lists the new version of every package and serves its tarball                                                                                                                                                                                                                                                                                                                                   |
| `src/prune-caches.ts`     | `npm run clean:caches`, each Claude Code session | Removes turbo cache entries older than two weeks, and npm cache blobs no entry refers to any more (see the file for why both pile up)                                                                                                                                                                                                                                                                           |

The `consistent-package-versions` lint rule (in `packages/oxlint-plugin`) reads the same list, so `npm run lint` fails as soon as the published packages disagree on a version (a peer on another published package included, which must be exact), a package pins or peers on one `PUBLISHABLE_PACKAGES` publishes after it, or a package of the `ng update` group doesn't list the group as its `ng-update.packageGroup`.

## `ng update`

The packages an app installs (the runtime, the builders, the testing library, the rsbuild plugin and the native builder) each list the others as their `ng-update.packageGroup`, as every `@angular` package does. `ng update @blotch/angular-lynx` then updates them all to the same release, and `ng update` with no arguments lists them. The runtime's `ng-update.migrations` points at `packages/runtime/schematics/migrations.json`: add a migration there, with the version that needs it, whenever a release changes something an app must update, such as a builder option.

The scripts use only Node built-ins (the tests use the root's Vitest), and Node runs the `.ts` files directly. Workflow jobs can run these scripts straight after checkout, without `npm ci`.
