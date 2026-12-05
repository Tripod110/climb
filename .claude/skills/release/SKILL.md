---
name: release
description: Cut a new Climb version on testing right before a deploy: one version bump and both changelogs, built from the PRs merged since the last deploy. Use when the owner says "deploy" (run this first, then the deploy skill) or asks to "release" / "bump the version". Never inside a feature PR.
---

# Release a version (on `testing`, right before a deploy)

Feature PRs never bump `?v=N` or touch the changelogs. This step does both, once, for everything
merged since the last deploy. It's a small `chore/release-0.N` PR through the reviewer like any other.

1. Find what's shipping: `git fetch origin`, then
   `git log --format='%h %s' origin/main..origin/testing`. Squash-merge subjects end in `(#<n>)`; collect
   those PR numbers. Nothing listed means nothing to release: stop.
2. For each PR, read its `## Changelog` line: `gh pr view <n> --json title,body -q .body`. Skip "none".
3. Find the current version: `git show origin/testing:sw.js | grep -o "climb-v[0-9]*"`. The new one is N+1.
4. Branch `chore/release-0.NEW` from `origin/testing`.
5. Bump every cache-buster: `sed -i 's/?v=OLD/?v=NEW/g; s/climb-vOLD/climb-vNEW/' index.html sw.js`,
   then confirm with `grep -c "v=NEW" index.html sw.js` (index.html has one per asset, sw.js 3+).
6. Add the entry at the top of `root.CHANGELOG` in `js/changelog.js`:
   `{ v: NEW, date: 'YYYY-MM-DD', title: '…', items: ['…'] }`. Items are the PRs' changelog lines,
   merged and reworded for players: what they'll see, not how it's coded. Two to five items.
7. Add `## 0.NEW (YYYY-MM-DD): <same title>` at the top of `CHANGELOG.md` (under the intro), with the
   code-level notes per PR (`#<n>`: functions added or changed, constants, tests).
8. Run `node js/tests.js` and `node js/play-tests.js`. Both must pass.
9. Run `git fsck --full`. Dangling objects are fine; anything else (missing, corrupt) stops the release.
10. Commit `0.NEW: <title>`, push, open the PR into `testing` (`## Changelog`: none, it is the changelog),
    run the reviewer, merge when the gates pass. Then hand over to the `deploy` skill.

Never push `main` here; that's the `deploy` skill, and only when the owner asks.
