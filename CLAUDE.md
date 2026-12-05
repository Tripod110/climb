Read AGENTS.md first: it is this repo's guide for every coding agent, Claude Code included.
Repeatable procedures (release, deploy, checking the UI) are skills in `.claude/skills/`.

## Factory workflow (every agent)

### Read first
0. `docs/STATUS.md`: where the last session stopped, plus the standing **Gotchas**.
1. `docs/FACTORY.md`: your role, labels, gates, merge authority.
2. `AGENTS.md`: the product rules (they apply to every PR).
3. The issue you're on. Its acceptance criteria are the definition of done.
4. `docs/ARCHITECTURE.md` + `docs/adr/`: don't contradict an accepted ADR; propose a new one.

### Commands
```
test:   node js/tests.js && node js/play-tests.js
serve:  python -m http.server 8765 --bind 127.0.0.1   (open http://127.0.0.1:8765/)
ui:     the check-ui skill (desktop ~1200px and 375px, console clean, screenshots)
```
Local check before every push: `node js/tests.js && node js/play-tests.js`

### Conventions
- **One issue → one branch → one PR, based on `testing`.** Branch `feat/<n>-<slug>` / `fix/<n>-<slug>`,
  PR body has `Closes #<n>`, a test plan and a `## Changelog` line (plain language for players, or
  "none"). Squash merge. Stacking on an unmerged parent branch is allowed: say so in the PR body.
- Never push to `main`: it is the live site, and deploying is the owner's call. Never push to
  `testing` directly either; merges happen only through the factory gates.
- PRs don't bump `?v=N` and don't edit `js/changelog.js` / `CHANGELOG.md`; the `release` skill does.
- Conventional commits: `feat(<area>): …`, `fix(<area>): …`, `docs: …`, `test: …`, `chore: …`.
- Commit small, push often, `git fsck --full` before committing, no secrets in diffs.
- Every number comes from Engine with a test; views only format. UI PRs attach desktop and 375px
  screenshots. New terms get a `GLOSSARY` line. Nothing assumes a rank.

### Stopping a session (it can end at any time)
1. Commit what works (`wip:` if it doesn't) and **push the branch**.
2. If it's reviewable, open a PR (a draft if incomplete) with `Closes #<n>`.
3. Comment on the issue: done / left / next step / gotchas.
4. Builders: put STATUS-worthy gotchas in that comment. Only the shift lead edits `docs/STATUS.md`.

### When unsure
- A scope question: comment on the issue, add `agent:product-manager`, and move on.
- An architecture question: add `needs-design` + `agent:architect`.
- Needs the human: add `human-gate` and say exactly what's needed in one sentence.
