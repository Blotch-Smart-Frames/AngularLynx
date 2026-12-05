---
name: cspell
description: Run the spell checker (cspell) across all packages in the monorepo using turbo. Use when the user says "cspell", "spell check", "check spelling", or wants to find typos.
metadata:
  internal: true
---

# CSpell

Run the spell checker from the project root:

```sh
npm run cspell
```

This runs `cspell .` in every package via turbo, then cspell once from the root on everything
outside the packages: `skills/` (the public skill), `investigations/`, `benchmarks/`, `.github/`,
`.coderabbit/` and the root's own files. turbo only reaches packages, so nothing spell-checked those
folders before #1179 (#1223 for `benchmarks/`). The root run leaves out `packages/` and `examples/`
(turbo covers them), `.agents/` (skills copied from other repositories) and `.claude/`. Its words
are in the root `cspell.json`, and in the Markdown there it skips code spans (identifiers, paths and
log lines, spelled as their tools spell them), so it checks the prose. `benchmarks/cspell.json`
imports the root's and adds the benchmark apps' and harness's tool names; cspell picks it up for
the files under it.

turbo replays a package's cached result when nothing in it changed. To check every package again,
skip turbo's cache with `npx turbo run cspell --force`. Don't pass `--force` through
`npm run cspell --`: npm appends it to the root cspell command, which has no such option.

## Single package

To spell-check a specific package:

```sh
npx turbo run cspell --filter=<package-name>
```

## After running

Report any unknown words found. If there are spelling errors, list them grouped by file and suggest either fixing the typo or adding the word to the cspell dictionary (look for `cspell.json` or a `cspell` field in `package.json`).
