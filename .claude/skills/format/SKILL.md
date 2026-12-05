---
name: format
description: Run the formatter (oxfmt) across all packages in the monorepo using turbo. Use when the user says "format", "run format", "format code", "check formatting", or wants to auto-format files.
metadata:
  internal: true
---

# Format

Run the monorepo formatter from the project root:

```sh
npm run format
```

This runs `oxfmt --write .` in every package via turbo, then runs oxfmt once from the root on
everything outside the packages: `skills/` (the public skill), `investigations/`, `.github/`, the
root's own files. turbo only reaches packages, so without that second run nothing formatted or
checked those folders, and the public skill drifted (#1104). It covers `benchmarks/` too (#1178).
The root run leaves out `packages/` and `examples/` (turbo covers them) and `.agents/` (skills copied
from other repositories, which `skills-lock.json` tracks by hash). `.oxfmtrc.json` also ignores
`benchmarks/fixtures/data`, the API responses `benchmarks/fixtures/record.mjs` records and rewrites,
and doesn't sort Tailwind classes in `benchmarks/`: the apps there aren't workspace packages, so CI
doesn't install their Tailwind, and the order would depend on whether an app's own `node_modules` is
installed (Tailwind 4 there, the root's Tailwind 3 otherwise).

## Check mode

To check formatting without writing changes:

```sh
npm run format:check
```

CI's `format` job runs this, so it covers the folders outside the packages too.

## Single package

To format a specific package, run from the project root:

```sh
npx turbo run format --filter=<package-name>
```

Package names: `runtime`, `build`, `rsbuild-plugin-angular-lynx`, `native`, `kitchen-sink-app`, `testing-library`, `create-angular-lynx`, `oxlint-plugin`, `website`.

## After running

Report whether formatting passed or how many files were reformatted.
