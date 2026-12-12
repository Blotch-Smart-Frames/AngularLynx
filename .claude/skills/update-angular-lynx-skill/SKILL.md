---
name: update-angular-lynx-skill
description: Keep the public angular-lynx skill (skills/angular-lynx, which apps install with `npx skills add Blotch-Smart-Frames/AngularLynx`) current. `content` checks the current branch against the skill and updates the skill on that branch, so each PR lands with its skill change; `content <base>` audits what's merged since <base> instead, for a change that slipped through. `installed` refreshes the copies installed in other repositories on this machine. With no argument, it runs `content` on a branch and `installed` on master. The release skill runs `installed` while it publishes. Use before opening a PR that changes a published package or packages/ui, when the user asks to update, sync or refresh the angular-lynx skill, or says a copy of it is stale.
metadata:
  internal: true
---

# Update the public angular-lynx skill

`skills/angular-lynx` is the skill app developers install to write Angular for Lynx. The skills
CLI installs it from this repository's master on GitHub into other repositories, and records each
install in that repository's `skills-lock.json`. It goes stale in two ways, and each part of this
skill fixes one:

- **`content`:** the skill lags the code. A PR changed what an app developer writes, or found a
  Lynx difference, without updating the skill.
- **`installed`:** a repository's copy lags master, because nobody has run `npx skills update`
  there since the skill changed.

Each PR updates the skill along with the change it describes (see CLAUDE.md), so `content` runs on
a branch before its PR opens. Releases don't catch the skill up: a release can hold dozens of PRs,
and reviewing them all at once is how things got missed.

With no argument, run `content` on the current branch. On master there's no branch to check, so
run `installed` instead. Otherwise run `installed` only when asked, or from the release skill: the
copies install from master, so there's nothing new for them until the content has merged.

Run git with `git -C <dir>`. The shell may be zsh, which doesn't split an unquoted variable into
words, so write each command out in full.

## Part 1: `content`

### 1. Find what the change does to apps

On a branch (the usual case), work in the checkout or worktree the branch is in, and compare it
with master:

```bash
git -C <branch dir> fetch origin
git -C <branch dir> diff --stat origin/master...HEAD
git -C <branch dir> diff origin/master...HEAD -- skills/angular-lynx investigations/lynx-vs-web-differences.md
```

For an open PR you aren't working on, read `gh pr diff <number>` instead, and make the edits on
its branch only if it's yours or the user says so.

What counts is the code apps use: every published package in `packages/release/src/packages.ts`,
plus `packages/ui`, whose components dolan copies into apps. Tests don't change what an app sees.
A branch that changes none of it, and adds nothing to `investigations/lynx-vs-web-differences.md`,
needs no skill change: say so and stop.

**Auditing a merged range** (`content <base>`, such as the last tag): for a change that merged
without its skill update. The script lists each commit in the range that changed code apps use
without touching `skills/angular-lynx`, with the packages it changed. It leaves out tests, release
commits, and commits that already updated the skill:

```bash
git -C <main> fetch --prune origin
node <main>/.claude/skills/update-angular-lynx-skill/scripts/uncovered-commits.mts <base>
git -C <main> diff <base>..origin/master -- investigations/lynx-vs-web-differences.md
```

The script judges each commit on its own, which suits master, where each PR is one squashed
commit. On a branch, use the diff above instead: a later commit there may update the skill for an
earlier one.

### 2. Decide what belongs in the skill

Read `skills/angular-lynx/SKILL.md` and its reference files first. The skill tells someone writing
an Angular app for Lynx how to set it up, build, test and debug it, how to write templates and
components for Lynx elements, and what behaves differently from the web. A change needs a change
to the skill when it:

- adds something an app uses: an API, a directive, a builder option, a schematic or a CLI flag
- changes behavior that an app's code or tests can notice
- records a new Lynx difference or gotcha
- makes something the skill says untrue: search the skill for each API, global or option the
  change touched (`grep -rn <name> skills/angular-lynx`)

Leave out internal refactors, tests, CI, the website, and a dolan component's own options. Those
options are documented on the website. The skill only points to `npx @blotch/dolan add <name>`
where a component saves writing something by hand, as `routing.md` does for the tab bar and the
navigation bar.

Write what the code does: check the branch's source, or for a merged commit its diff, its PR
(`gh pr view <number>`) and the source on master. Check a PR description's claims in the source
before repeating them.

### 3. Edit the skill

On the branch itself, so the skill change merges with the code (for an audit, in a worktree on a
new branch from origin/master, outside the main checkout, which may be in use):

- Put each fact in the reference file whose topic covers it. `SKILL.md` indexes the references:
  change a section's summary only when what it names changes, and keep its counts and lists true.
- Write the way the reference already does: short sections, code that compiles, Lynx element and
  event names (`<view>`, `(bindtap)`).
- Leave `metadata.version` alone. Installs track a hash of the content, not the version, and it
  hasn't been bumped so far.
- Check your work with `npx oxfmt --check skills/angular-lynx` from the repo root. CI checks it too,
  in the root `npm run format:check`. Spell-check it with
  `npx cspell --no-progress 'skills/angular-lynx/**/*.md'`, which CI runs too, in the root
  `npm run cspell`. Code spans are skipped there, so a word it flags is in your prose: reword it,
  or add a real term to the root `cspell.json`'s `words`.

### 4. Land it

If nothing needs changing, say so, with why, and stop. For an audit, list the commits you checked
and why each stays out.

On a branch, commit the skill change there, as its own `docs:` commit or with the change, and say
what it changed in the PR description. For an audit, commit as
`docs: <what the skill now covers>`, push the branch, and open a PR whose description lists each
change with the commit or PR it comes from, and the commits you left out and why. Ask the user to
merge it.

The skills CLI installs from master, so users get the update once the PR merges. Between
releases, the skill on master can describe code that npm doesn't have yet, as the website does.

## Part 2: `installed`

### 1. Find the installs

```bash
find ~/git -maxdepth 4 -name skills-lock.json -not -path '*/node_modules/*' -exec grep -l 'Blotch-Smart-Frames/AngularLynx' {} +
npx -y skills list -g
```

Each `skills-lock.json` that names `Blotch-Smart-Frames/AngularLynx` is a repository with a copy;
its `angular-lynx` entry has the source path and the hash of the copy. If the user keeps
repositories somewhere other than `~/git`, search there too. A worktree of a repository already
on the list is the same repository, so skip it: its `git rev-parse --git-common-dir` points into
the other's `.git`. `skills list -g` shows whether the skill is also installed globally, outside
any repository.

The CLI installs what's on GitHub's master, so do this after the content you want has merged. Make
sure the main checkout's master matches origin, so you can compare against it:

```bash
git -C <main> fetch origin
git -C <main> diff --quiet origin/master -- skills/angular-lynx && echo "matches origin/master"
```

### 2. Refresh each repository's copy

Work in a new worktree of the repository, branched from its default branch on origin, so its main
checkout can stay busy with whatever someone is doing there. Name the branch the way that
repository names a chore (`git -C <repo> branch -r --sort=-committerdate | head` shows its
habits). `remote set-head` prints the default branch, read from origin itself: `fetch` doesn't
move a local `origin/HEAD` after the repository renames its default. If an earlier refresh left
that worktree in place, such as the release skill refreshing again after a skill change merges,
skip `worktree add`: run the update in it and push to its PR. If that PR has merged since, remove
the worktree and its branch and start again from the default branch, with a new PR. If a PR moving
that repository to the release's version is already open, or the copy is only on an open PR's
branch (the default branch's `skills-lock.json` has no `angular-lynx` entry, so the update would
find nothing), start the worktree from that PR's branch on origin instead, detached, and push the
copy to that branch by name. Origin's copy has any commits pushed since, and a detached worktree
works even while a checkout has the branch:

```bash
git -C <repo> fetch origin
git -C <repo> worktree add --detach <scratchpad>/wt-skill-<repo name> origin/<PR branch>
git -C <scratchpad>/wt-skill-<repo name> push origin HEAD:<PR branch>
```

```bash
git -C <repo> fetch origin
git -C <repo> remote set-head origin -a
git -C <repo> worktree add -b <branch> <scratchpad>/wt-skill-<repo name> origin/<default branch>
cd <scratchpad>/wt-skill-<repo name> && npx -y skills update angular-lynx -p -y
git -C <scratchpad>/wt-skill-<repo name> status --short
diff -r <main>/skills/angular-lynx <scratchpad>/wt-skill-<repo name>/<copy's directory>
```

Name `angular-lynx`: a plain `npx skills update` refreshes every installed skill, which brings in
changes nobody asked for. The copy usually lives in `.agents/skills/angular-lynx`, with each
agent's skill directory (such as `.claude/skills/angular-lynx`) a symlink to it. `git status`
shows which paths changed, and `diff -r` must come out empty. The CLI may also re-sort every key in
`skills-lock.json`. Keep only the `angular-lynx` entry's change (its `commit` and `computedHash`),
so the diff is about this skill alone. If the harness refuses to run the skills CLI, ask the user
to run it with `! cd <worktree> && npx -y skills update angular-lynx -p -y`, and carry on from
`git status`.

If nothing changed, the copy was already current: remove the worktree and its branch. Otherwise,
stage only the copy's paths and `skills-lock.json`, and commit them with the message that
repository's earlier refreshes used:

```bash
git -C <repo> log --format=%s -3 -- skills-lock.json
```

Then push the branch and open a PR, following that repository's own rules for commits and PR
descriptions (its CLAUDE.md), which may differ from this one's. Don't ask first: a PR changes
nothing until it merges, and merging it is the repository's own process.

For a global install, run `npx -y skills update angular-lynx -g -y`. There's nothing to commit.

## Report

- `content`: what the branch changes for apps, and each skill change you made, or why it needs
  none. For an audit, the commits you checked, each change and the commit it came from, the
  commits you left out and why, and the PR
- `installed`: each repository and whether its copy changed, and the PR that carries it; and the
  global install, if there is one
