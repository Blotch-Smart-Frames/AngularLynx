---
name: release
description: Cut an AngularLynx release from start to finish without stopping for the user. Pick the version, open the PR that sets every published package to the version, merge it once its checks pass, publish the GitHub release with its notes, which starts publish.yml, watch that through the release gate (rerunning a leg the runner failed) and the npm publish, and open PRs that refresh the installed copies of the angular-lynx skill. Use when the user asks to cut, ship or publish a release, bump the published version, or release what's on master.
invocationControl: user
metadata:
  internal: true
---

# Release: publish what's on master to npm

The packages in `packages/release/src/packages.ts` publish together, at one version, when a
GitHub release `v<version>` is published: publishing it starts `.github/workflows/publish.yml`.
Pushing a tag on its own starts nothing. The release makes its tag on the commit it names, and the
workflow refuses one whose commit isn't at that version (see `packages/release/README.md`). So the
version reaches master through a PR first, and the release goes on that PR's merge commit.

This skill describes the process. The details change from release to release, so read the current
ones from the repository as you go: the last release and its PR, `packages.ts`, `publish.yml` and
`e2e.yml`. Where the skill and those files disagree, the files are right, so say what changed when
you report.

Do the branch work in a git worktree outside the main checkout, which may be in use. Run git there
with `git -C <dir>`. The shell may be zsh, which doesn't split an unquoted variable into words, so
write each command out in full.

## Run it to the end without stopping

The user types `/release` and comes back to a published release and one report. Invoking the skill
is their go-ahead for every step in it: merging the release PR, publishing the GitHub release,
rerunning a failed job, making the release again on another commit when it published nothing, and
opening PRs in other repositories for the skill copies. Don't ask before any of them, and don't
stop between steps to check in.

- **Stop only where a step says to, and early.** A master that fails for a reason in the code, and
  a change that needs a migration, stop the release in steps 1 and 3, before anything is pushed.
  After the release PR is open, the only stops are failures nothing in this skill can fix, such as
  a publish that stopped partway or a fresh-app install that fails for a reason other than
  registry lag.
- **Post one line at each milestone, with no question in it:** the release PR is open, merged,
  released on GitHub, through the gate, on npm. The user may be following from another device.
- **Wait in the background, and do other work meanwhile.** Draft the PR's notes and check
  the docs (step 4) while master's checks run, and refresh the skill copies (step 9) while
  publish.yml runs: they come from master, not the release.
- **Rerun a failure the runner caused, without asking.** Some failures are the machine, not the
  code: the hosted runner lost communication, `simctl` hung or exited with an error (`addmedia`,
  `privacy grant`, `bootstatus`), Maestro's driver died, or a download timed out. A rerun is right
  when the log shows one of those and the same leg passed on the same code elsewhere (the release
  PR, master or the latest nightly). Run `gh run rerun <run> --failed`, at most twice for one run.
  A third failure of the same leg, or a failure in the code (an assertion, a build or type error,
  or a flow that fails the same way each time), is real: handle it as the step says.
- **If the harness refuses a step** (a merge, deleting a release), tell the user in one line what to
  run or click, carry on with whatever doesn't depend on it, and pick up again once it's done.
- **A restarted session loses its background waits.** On resuming, read the state again from
  GitHub (`gh pr view`, `gh run list --workflow publish.yml`) rather than from a task's output
  file.

## 1. Check that master is ready, and find the last release

```bash
git -C <main> fetch --prune origin
git -C <main> tag --list 'v*' --sort=-v:refname | head -1
git -C <main> log --oneline <last tag>..origin/master
gh run list --branch master --limit 6 --json name,status,conclusion,headSha
gh pr list --state open
gh pr list --state merged --search "chore: Release in:title" --limit 1
```

- **Nothing since the last tag:** there's nothing to release, so say so and stop.
- **CI or E2E failed on origin/master's head commit:** rerun it if the runner caused it (see "Run
  it to the end without stopping"). Stop and report only a failure in the code. If the checks are
  still running, go on and open the release PR meanwhile; it doesn't merge until they pass.
- **Open PRs:** don't wait for them. Name them in the first progress line, so the user can say if
  one should go in. One that merges before the release PR does rides into it (step 5).

The last release PR (the final command) is the model for this one: its version reasoning, its
description, and its GitHub release's notes (`gh release view <last tag>`).

## 2. Pick the version

```bash
npm view @angular/core version
node -p "require('<main>/packages/runtime/package.json').version"
```

The convention so far: the version follows Angular's major and minor, and every release bumps the
patch, even one that's mostly features. Check that the last release PR still says so.

- **Same major and minor as Angular's `latest`:** the next patch of the current version.
- **Angular has moved to a new minor or major:** still release the next patch of the current
  version, which is what `/release` asks for. Moving to the new minor is the `release-minor`
  skill, and a new major is an Angular update first (the `update-angular` skill). Say in the
  report that Angular has moved, and which skill moves AngularLynx with it.
- **The user named a version:** use it, but say so if it breaks the convention.

## 3. Check whether apps need a migration

`ng update @blotch/angular-lynx` runs the migrations in
`packages/runtime/schematics/migrations.json`. Read the commits since the last tag for anything an
app must change itself, such as a renamed or removed builder option, or a schematic that writes
something different. A migration is its own PR, before the release, so stop and tell the user.

Also note changes an app's own code may notice that no migration covers. For example, a testing
library helper may now behave differently, or a component that dolan copies into apps may have
changed a method's signature. They go in the PR body.

## 4. Open the release PR

```bash
git -C <main> worktree add -b chore/release-<version> <scratchpad>/wt-release origin/master
cd <scratchpad>/wt-release
node -p "require('./package.json').packageManager"
npm --version
```

`set-version` ends by rewriting the lockfile with `npm install --package-lock-only`, so it has to
run under the npm that `packageManager` pins, which is the one Renovate writes the lockfile with.
Another major rewrites the lockfile's flags as well. For 22.2.27, npm 11 against the pinned npm 10
turned 162 `"dev": true` lines into `"devOptional": true` and dropped 122 `"peer": true` lines. If
the two versions differ, install the pinned npm in the scratchpad and put it first on `PATH` in the
same command as `set-version`, since the shell may not keep `PATH` from one command to the next:

```bash
npm install -g --prefix <scratchpad>/npm-<pinned> npm@<pinned>
PATH=<scratchpad>/npm-<pinned>/bin:$PATH npm run set-version <version>
```

Otherwise run `npm run set-version <version>` as it is. Then:

```bash
node packages/release/src/check-version.ts <version>
git diff --stat
git diff -U0 | grep '^[-+][^-+]'
```

The diff should hold only versions:

- each published package's `version`
- the exact pins one published package holds on another (see `readInternalPins` in `packages.ts`)
- the exact peers one holds on another (the builders', the rsbuild plugin's and the testing
  library's on `@blotch/angular-lynx`; see `readInternalPeers`)
- the lockfile's copies of them

So `--stat` lists `package-lock.json` and the `package.json` of each package in `packages.ts`, and
every changed line is a version, a pin or a peer. If it holds anything else, stop and look. The worktree
needs no `npm install` for this.

Then take the "Needs the next release" note off the website, which deploys with every merge. Empty
the list in `packages/website/src/components/next-release/unreleased.ts`, and leave the rest of the
file as it is:

```ts
export const UNRELEASED: Readonly<Record<string, 'all' | 'android'>> = {};
```

That one edit takes it off every page.

Commit it as `chore: Release <version>`, with no attribution trailer (CLAUDE.md rules them out),
push the branch, and open a PR with that title. The only other change the PR takes is what the docs
check below finds, in a commit of its own. Write the description the way the last release
PR's is written (`gh pr view <number> --json body`). Its `ng update` and "In this release" sections
become the GitHub release's notes in step 6, so write them for an app developer. So far the
description has been:

```markdown
Sets every published package to <version>, ready to release as `v<version>`. It releases everything
merged since <previous> (#<first> to #<last>). <Why this version: for a patch, that it stays in
step with Angular's, naming Angular's `latest`.>

## What changes

- **Versions.** All <n> published packages are at <version>. So are the exact pins and peers
  between them. The lockfile changes only those lines.
- **The website.** The "Needs the next release" note is off every page.
- **The docs.** <Each fix the docs check made, one bullet each. Or: "Nothing else.">

## `ng update`

<No new migrations, or the migration it ships.> <Then any change an app's own code may notice,
one bullet each.>

## In this release

Since <previous>: <n> features, <n> fixes and <n> <other kind>.

- **Features:**
  - <one line per PR, in the user's terms, ending with (#number)>
- **Fixes:**
  - ...

## Testing

- `npm run set-version <version>` exits 0.
- `check-version.ts <version>` passes: every package, pin and peer is at <version>.
- Publishing the GitHub release `v<version>` starts `publish.yml`, which runs the release gate on
  its commit before it publishes anything.
```

Count the published packages in `packages.ts`. Sort the commits by their prefix (`feat`, `fix`,
`test`, `ci` and so on). Group features under a tracking issue when their PRs name one. When the
release holds more PRs than you can read quickly, have a subagent draft the `ng update` and "In
this release" sections from the PR bodies while you go on, then check what it claims against the
diffs.

### Check the docs against what's shipping

Each PR updates the docs along with its change, but nothing checks the pages it didn't think of, and
a later PR can make an earlier page false. A release is when people read them, so check each PR since
the last tag against the docs, and fix what's wrong in the release PR.

- **Which docs:** the website (`packages/website/docs`, and its sidebar in `rspress.config.ts`), the
  root README, each package's README and the native templates', and the public skill
  (`skills/angular-lynx`).
- **What to look for:**
  - an API, option or fake that shipped and that no page documents or no index lists
  - a statement that's no longer true, such as "iOS only" where Android works now, an SDK version,
    or "not on npm yet"
  - a wrong name, default, signature or platform, and a sample that wouldn't compile against the
    exported types

  Wording and style aren't findings.
- **Do it with the notes.** Whoever drafts them reads the same PRs. When subagents do, split the PRs
  between them, and have each return its notes and its mismatches: the doc's file, line and text, the
  source line that settles it, and the replacement. They only read.
- **Open the source for each mismatch yourself** before you change a doc. When the doc is right and
  the code is wrong, leave the doc alone and put the bug in the report.

Then build the pages, which fails on a dead link or a page that doesn't render, and check the format
and the spelling. Building needs the worktree's dependencies. It would also build each example that
has no `dist` first, which takes many minutes and which the pages don't need, so give those an empty
one:

```bash
npm ci --ignore-scripts
for dir in examples/*/; do [ -f "$dir/package.json" ] && [ ! -d "$dir/dist" ] && mkdir "$dir/dist" && touch "$dir/dist/.placeholder"; done
npm run build:ci -w packages/website
npx oxfmt --check $(git diff --name-only)
npx cspell --no-progress $(git diff --name-only)
```

Commit the fixes as `docs: Bring the docs in line with <version>`, and list them in the PR's
description. Push them in one go: each push starts every check again.

## 5. Wait for the checks, then merge the PR

Wait in the background until the CI and E2E runs on the PR's last commit have finished, and no check
is pending:

```bash
git -C <worktree> rev-parse HEAD
until gh run list --commit <head commit> --json workflowName,status | jq -e '(map(.workflowName) | contains(["CI", "E2E"])) and all(.status == "completed")' >/dev/null && gh pr checks <pr> --json bucket | jq -e 'all(.bucket != "pending")' >/dev/null; do sleep 60; done
gh run list --commit <head commit> --json workflowName,conclusion
gh pr checks <pr>
```

Both halves are needed. `gh pr checks` leaves out a run that's still queued, so on its own it can
show everything green before the iOS and Android tests have started. `gh run list` leaves out the
checks that aren't GitHub Actions, such as Codecov's.

A run is queued like that after a second push: `e2e.yml` runs one at a time for a PR, and the older
commit's run may take minutes to stop, or never do. When the new run is still `pending` after five
minutes, find the older one with `gh run list --branch chore/release-<version>`. If it's on an
earlier commit of this branch, end it:

```bash
gh api -X POST repos/{owner}/{repo}/actions/runs/<older run>/force-cancel
```

Every check must pass. Rerun one the runner failed, as "Run it to the end without stopping" says,
and wait again. A release PR changes only versions and docs, so don't wait for a review.

Then check what has merged since the branch was cut, and whether the PR is still open:

```bash
git -C <worktree> fetch origin
git -C <worktree> log --oneline HEAD..origin/master
gh pr view <pr> --json state --jq .state
```

- **PRs merged since the branch was cut** ride into the squash merge. Check each one for a
  migration as in step 3, and stop if one needs it, as there. Otherwise add each to the
  description's "In this release", and to `ng update` if an app would notice it, before merging.
  One that added a page to `unreleased.ts` conflicts with the emptied list, or leaves its note on
  the site after the release. So merge master into the branch, leave the list empty, and wait for
  the checks on the new commit.
- **Someone has merged it already,** such as the user or a PR reviewer: go on to step 6.
- **Otherwise merge it yourself,** since invoking the skill is the go-ahead:
  `gh pr merge <pr> --squash`. If the harness refuses, tell the user in one line that the PR is
  green and needs their merge, and wait for it to merge (poll `gh pr view <pr> --json state`).

## 6. After the merge: clean up, and publish the GitHub release

Publishing the GitHub release is what starts `publish.yml`, and it makes the tag. Pushing a tag
on its own starts nothing.

Clean up `chore/release-<version>` the way the `post-merge-cleanup` skill does: prove it merged,
remove its worktree, delete the branch, and fast-forward master in the main checkout. Then check
the version, and that no tag has the name yet:

```bash
gh pr view <pr> --json state,mergeCommit --jq '"\(.state) \(.mergeCommit.oid)"'
node <main>/packages/release/src/check-version.ts <version>
git -C <main> ls-remote --tags origin v<version>
```

`ls-remote` should print nothing. `gh release create` makes the tag on the commit given as
`--target`, but if a tag of that name already exists it uses that one, wherever it is, and ignores
`--target`. A tag pushed by habit started nothing, so if `ls-remote` prints one, keep it in mind
until the commit to release is settled below (the merge commit, or a newer one when late PRs ride
along), and check it again right before publishing.

Before publishing, check for a migration, as in step 3, each PR in
`git -C <main> log --oneline <last tag>..<merge commit>` that step 3 or step 5 hasn't checked: one
can merge after step 5's fetch and ride into the squash merge, and when someone else merged the
release PR, step 5 checked none. Stop if one needs a migration, as step 3 does.

The exception is a PR that was meant to ship in this release but merged after the release PR, for
example because someone merged the release PR early. Then release the newest master commit
instead, once master's checks on it pass and you've checked each PR it brings for a migration as
in step 3. If one needs a migration, release the merge commit after all, which step 3 cleared: the
late PRs wait for the next release, with the migration, and the report says so.
`check-version.ts` passes on any commit up to the next `set-version`. Add the PRs it brings to the
release PR's description, which the notes below come from.

Write the notes to a file in the scratchpad, for an app developer, from the release PR's
description as it stands after any late PRs. GitHub's generated list ("What's Changed" and the
full changelog) follows them:

````markdown
Releases everything merged since <previous>: #<first> to #<last>. Update an app with:

```sh
ng update @blotch/angular-lynx
```

<The change most apps will want to know about, in a short paragraph, such as a fix for something
that broke on the previous release. Leave it out when nothing stands out.>

<The description's `ng update` and "In this release" sections, as they are.>
````

Then publish the release on the commit, by its full hash rather than `master`, in case master has
moved on. First check the tag once more, against that commit: a tag on any other commit, even the
merge commit when late PRs moved the release on, would publish that commit instead, without the
changes the notes promise. Keep the tag only when it's on the commit you're releasing; otherwise
delete it:

```bash
# An annotated tag's own line is the tag object; its `^{}` line is the commit it's on. Compare
# the `^{}` line when there is one, the plain line otherwise.
git -C <main> ls-remote --tags origin 'v<version>' 'v<version>^{}'   # nothing, or <commit>
git -C <main> push origin :refs/tags/v<version>    # only when it names another commit
gh release create v<version> --target <commit> --title v<version> --notes-file <notes file> --generate-notes --latest
gh release view v<version>
```

`gh` puts the file's notes ahead of the generated ones when both are given. The tag the release
makes is lightweight, where earlier releases pushed annotated tags by hand; nothing reads the
difference. The release shows on GitHub, marked latest, for the hour or so `publish.yml` takes to
put it on npm. Keep the notes file: step 7 makes the release again from it if the gate fails.

## 7. Watch publish.yml

Read the workflow's jobs first, so you know which run before the publish and which after:

```bash
sed -n '/^jobs:/,$p' <main>/.github/workflows/publish.yml | grep -E '^  [a-z-]+:$'
# A release run's headBranch is its tag. Select by it, not by recency: a release with another
# tag, such as a hand-made lynx-ios-*, starts publish.yml too (its version job skips it), and a
# newer one would otherwise be picked. If no run is listed yet, wait a minute and list again.
gh run list --workflow publish.yml --event release --limit 10 --json databaseId,headBranch,status \
  --jq '.[] | select(.headBranch == "v<version>")'
until [ "$(gh run view <run> --json status --jq .status)" = "completed" ]; do sleep 60; done
gh run view <run> --json conclusion,jobs --jq '"\(.conclusion)", (.jobs[] | "\(.conclusion) \(.name)")'
```

Run the wait in the background, since the run includes the full E2E matrix and the native runs,
and do step 9 meanwhile. So far its shape has been:

1. a version check
2. the release gate, in two halves side by side: the E2E tests (`e2e.yml`), and the builds, lint
   and unit tests (`ci.yml`)
3. the publish
4. a wait for npm
5. an install of the published packages into a fresh app
6. an issue filed when that install check fails

A red run isn't always a failed release. Read each failed job's log
(`gh run view <run> --job <job id> --log-failed`):

- **An experimental leg:** the entries marked `experimental: true` in `e2e.yml`'s matrix
  (`grep -n "experimental: true" <main>/.github/workflows/e2e.yml`). They have
  `continue-on-error`, so they never stop the publish. Check whether the same leg also fails on the
  latest nightly (`gh run list --workflow e2e.yml --event schedule --limit 1`). If it does, the
  release didn't cause it. File an issue for it if none is open, and name it in the report.
- **The version check failed:** the release's commit isn't at the version, usually because the
  release went on the wrong commit, or onto a tag that was already there. Nothing was published.
  Make the release again on the right commit, as below.
- **A required leg of the release gate failed:** an E2E leg, or any of `ci.yml`'s jobs. Nothing was
  published. If the runner caused it, rerun it with `gh run rerun <run> --failed`, which reruns
  the skipped publish jobs too, and wait again. Otherwise fix it on master in a PR, taken through
  its checks and merged as in step 5, and add the fix to the release PR's description and the
  notes file. Then make the release again on the fixed commit: a rerun would test the old one
  again. Nothing reached npm, so remaking it breaks nothing and needs no question. Check first
  with step 8's status script that npm has none of the packages at the version: every line must
  say `not listed`. A `registry error` proves nothing, so run it again until none is left. Then:

  ```bash
  gh release delete v<version> --cleanup-tag --yes
  git -C <main> tag -d v<version>
  gh release create v<version> --target <fixed commit> --title v<version> --notes-file <notes file> --generate-notes --latest
  ```

  `--cleanup-tag` deletes the tag on GitHub with the release. `tag -d` drops the main checkout's
  copy, if a fetch brought one, and says so if there was none. The new release starts a new
  `publish.yml` run: watch that one.
- **The publish failed partway:** some packages may be on npm already. Run the status script from
  step 8 to see which. If the runner or npm caused it (a network error, an npm outage, an expired
  token), rerun with `gh run rerun <run> --failed`, at most twice: `publish-tarballs.ts` skips each
  version npm already has from the same tarball and publishes the rest, in order. Rerun only the
  failed jobs, never every job, so the publish reuses the tarballs it started from. If the rerun
  stops because npm has a version from a different build, or fails for any other reason, report
  it with the status script's output. Don't republish packages one at a time.
- **The post-publish install failed:** the packages are on npm, and the workflow has filed an
  issue about it, which suggests `npm deprecate` commands. First rule out registry lag. A 404 for
  a `.tgz` in the log means npm listed the version before its CDN served the tarball. Once the
  status script shows every tarball served, re-run only that job, with
  `gh run rerun <run> --job <job id>`. If the re-run passes, the release is fine: say so on the
  issue and close it, or ask the user to if you can't. If the job fails for any other reason, the
  release may be broken. Don't deprecate anything yourself; report it to the user, along with the
  issue.

## 8. Check npm

```bash
node <main>/.claude/skills/release/scripts/npm-status.mts <version>
```

It passes when npm lists every package in `packages.ts` at the version, tags it `latest`, and
serves its tarball.

## 9. Refresh the installed copies of the angular-lynx skill

Run the `update-angular-lynx-skill` skill with the argument `installed`, or follow its `SKILL.md`.
It finds the repositories on this machine that install the skill and refreshes each copy from
master, which has each merged PR's skill update: PRs update the skill themselves, so the release
doesn't. It opens a PR in each repository whose copy changed, without asking.

Run it while publish.yml runs. If a PR that changes the skill merges after that, refresh again
before you report, in the worktrees the first refresh left, onto the same PRs, or onto new ones
where those have merged.

## 10. Report

This is the user's first look since they invoked the skill, so lead with the outcome in one line:
the version is on npm, or why it isn't. Then, numbered, only what needs them, if anything: a PR
of theirs to merge, a failure this skill couldn't fix. Then the details, briefly:

- the version, the release PR and its merge commit, and the GitHub release's link
- the publish run: its result, and each failed job and why (an experimental leg, a leg the runner
  failed and its rerun, or registry lag fixed by a rerun)
- what the status script showed for npm
- what the docs check fixed, and any place where the code was wrong instead
- the PR step 9 opened in each repository, or that its copy was current
- anything left over, such as an auto-filed issue, an experimental leg that's still failing, or a
  remote branch that's still there
- anything in the repository that no longer matches this skill, so it can be updated
