# STATUS: read this first when resuming

The single "where did we leave off" page. Only the shift lead edits it, through the end-of-shift
`chore/shift-<date>` PR. Builders put their notes in issue comments.

## Right now

- **Current milestone:** none yet. The PM drafts M1 with the owner (suggested: M1 ready for the
  public, M2 coaching backed by the habit study, M3 the "State of your game" main page).
- **Open PRs / stacks (merge bottom-up):** none
- **Next up:** "start a shift" → the PM drafts `backlog/BACKLOG.md` for the owner to approve, then
  `bash scripts/factory-bootstrap.sh` turns it into issues.
- **Blocked on the human:** branch protection on `testing` and `main` (require the `tests` check, no
  required review).
- **Live:** 0.52 (`main` = `testing` at 7346c7b when the factory was set up).

## Gotchas (standing, keep them until they stop being true)

- Match Review (`js/review.js`, `area:review`) is tabled at 0.52 by the owner: no work on it until they reopen it.
- PRs don't bump `?v=N` or edit the changelogs; the `release` skill does both at deploy time from each PR's `## Changelog` line.
- The service worker only registers over https, so locally a hard-reload is enough; on the live site it caches hard.
- deadlock-api allows ~200 requests/hour per IP for the whole app plus `model/` scripts: a study run can starve the app.
- The dev PC powers off without warning and has corrupted git objects: `git fsck --full` before committing, push after.
- There is no automated browser e2e: UI checks run through the `check-ui` skill (1200px and 375px).
- Owner dislikes: dropdown/fold menus in the body, scrolling strips, sentence-heavy UI, Windows notifications, in-game mods, log parsing.

## Machine setup

- Node (for `node js/tests.js` and `node js/play-tests.js`), Python 3 (static server, `model/`), `gh` logged in as Tripod110.
- Serve: `python -m http.server 8765 --bind 127.0.0.1` (the `climb` launch config).
- Test account: Steam account id 186993885.

## Shift log (newest on top)

### 2026-12-05: factory set up
- Merged: the factory setup PR (docs, agents, CI, labels)
- Solo: setup (chore, the skill's init step)
- Next: PM drafts M1 with the owner
