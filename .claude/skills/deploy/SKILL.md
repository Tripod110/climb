---
name: deploy
description: Ship the testing branch to the live site (tripod110.github.io/climb). Use only when the owner explicitly says "deploy" or "push testing to main".
---

# Deploy `testing` to live

Pushing to `main` publishes the site to every player, so only do this on an explicit request.
Run the `release` skill first (one version bump + changelogs for everything merged since the last
deploy) and merge its PR, then come back here.

1. Check the state. Merges happen on GitHub, so work from `origin/testing`, never a local branch:
   - `git fetch origin`, then `git ls-remote origin main` gives the live commit (call it LIVE) and
     `git rev-parse origin/testing` the commit to ship (call it SHIP).
   - `git merge-base --is-ancestor LIVE SHIP` must succeed (testing builds on what's live).
   - `git show SHIP:sw.js` has a newer `climb-vN` than `git show LIVE:sw.js` (the release PR is merged),
     and the PR checks on SHIP are green (`gh api repos/Tripod110/climb/commits/SHIP/check-runs`).
2. Tag what's live now so it can be restored: find its version with
   `git show LIVE:sw.js | grep -o "climb-v[0-9]*"`, then `git tag vN-live LIVE` and
   `git push origin vN-live`.
3. Ship exactly that commit: `git push origin SHIP:refs/heads/main`.
4. Fix the local refs so they match: `git update-ref refs/heads/main SHIP` (and fast-forward a local
   `testing` if you keep one: `git update-ref refs/heads/testing SHIP` only when it has no unpushed work).
5. Wait for GitHub Pages: poll `gh api repos/Tripod110/climb/pages/builds/latest --jq '.status + " " + .commit'`
   every ~10s until it says `built <SHIP>` (usually under a minute; `errored` means stop
   and report).
6. Verify the live files, bypassing caches:
   - `curl -s "https://tripod110.github.io/climb/index.html?nocache=$(date +%s)" | grep -o 'v=[0-9]*' | sort | uniq -c`
     shows only the new version.
   - `curl -s "https://tripod110.github.io/climb/sw.js?nocache=$(date +%s)" | grep -o "climb-v[0-9]*"`
     shows the new version.

To roll back: `git push --force origin vN-live:main` (the tag from step 2), then repeat step 5.
