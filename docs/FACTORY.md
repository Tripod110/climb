# The Software Factory: Climb

Climb is built by role agents. **Issues are the work queue, PRs are delivery, labels are the state
machine, `docs/STATUS.md` is the resume point.** Any session on any machine picks up by reading the
repo and the tracker. Run a shift by saying **"start a shift"** (software-factory skill).

`AGENTS.md` holds the product rules (every number from Engine with a test, design rules, rank-safe
wording). This file holds the process. Where they overlap, `AGENTS.md` wins on product, this file on
process.

## Settings

| Setting | Value |
| --- | --- |
| Integration branch | **`testing`**. Every PR targets `testing` (or a parent branch when stacked). |
| Live branch | `main` = the live site (GitHub Pages). The factory never merges or pushes to `main`: deploying is a human gate (`.claude/skills/deploy`, only when the owner says "deploy"). |
| Merge authority | **auto into `testing`**: the shift lead merges when all gates pass (standing permission from the owner, 2026-12-05). It does not cover `main`. |
| Versions | PRs never bump `?v=N` or edit the changelogs. Each PR body has a `## Changelog` line in plain player language. The `release` skill bumps once and writes both changelogs from the merged PRs, right before a deploy. |
| Parallel builders | 3 at once, different `area:` labels |
| Merge method | squash; stacking allowed (see the skill's git playbook) |
| Review rounds before escalation | 2 |

## Roles

The main session is the **shift lead**. It dispatches, routes reviews, and merges, and it never
writes feature code. Everything else is a subagent in `.claude/agents/`.

| Agent | Owns | Produces | Never does |
| --- | --- | --- | --- |
| `product-manager` | backlog, priorities, milestones, acceptance criteria | dispatch lists, issue edits, scope calls | writes code, merges |
| `architect` | `docs/ARCHITECTURE.md`, `docs/adr/`, module boundaries | ADRs, implementation notes, interface stubs | implements features |
| `engineer` | features and fixes outside specialist areas (helper, docs, misc) | branch + PR + tests per issue | changes scope or architecture silently |
| `deadlock-stats-specialist` | `js/engine.js`, `js/tests.js`, `js/review.js` maths, `model/` studies | Engine functions with tests, study results | puts a number in a view, ranks on a small sample |
| `design-system-specialist` | `js/views.js`, `style.css`, `js/charts.js`, `index.html` markup | UI PRs with desktop + 375px screenshots | derives a stat in a view, adds body sentences |
| `deadlock-api-specialist` | `js/api.js`, `js/store.js`, loading/caching in `js/app.js`, `sw.js`, replay queries | data PRs that respect the API limits | adds a request without caching or pacing |
| `deadlock-game-specialist` | habit catalog, coaching copy, `js/coach.js` prompts, `GLOSSARY`, hero/item/patch facts | content PRs, game-accuracy notes on other PRs | invents game facts it can't source |
| `qa` | browser checks (`check-ui` skill), exit demos, bug reports | test PRs, `type:bug` issues with repro | fixes a bug in the PR that found it |
| `reviewer` | the merge gate | one review comment + `review:*` label per PR | edits code, reviews work it wrote |

### Area routing

| Area label | Builder |
| --- | --- |
| `area:engine` | `deadlock-stats-specialist` |
| `area:model` | `deadlock-stats-specialist` |
| `area:ui` | `design-system-specialist` |
| `area:data` | `deadlock-api-specialist` |
| `area:coaching` | `deadlock-game-specialist` |
| `area:review` | `deadlock-api-specialist` (tabled at 0.52: don't schedule until the owner reopens it) |
| `area:helper` | `engineer` |
| `area:docs` | `engineer` (or the shift lead, solo, under ~50 lines) |

A feature usually spans Engine + UI. Split it: the Engine half (`area:engine`) merges first, the UI
half (`area:ui`) stacks on it.

## Labels (state machine)

```
status:ready ─► status:in-progress ─► status:in-review ─► merged (issue closes)
     ▲                 │                    │
     └─ status:blocked ◄┘     review:changes ┘ (back to the builder)
```

- **type:** `type:feature` `type:bug` `type:chore` `type:spike` `type:docs`
- **area:** `area:engine` `area:model` `area:ui` `area:data` `area:coaching` `area:review` `area:helper` `area:docs`
- **priority:** `P0` `P1` `P2`
- **owner hint:** `agent:<name>` for each agent above
- **review:** `review:approved`, `review:changes`. Only the reviewer sets these. They're the gate,
  because one GitHub account can't approve its own PR.
- `needs-design`: the architect goes first. `human-gate`: only the human can unblock it.

## Merge gates (all three)

1. CI green on the PR's current head (the `tests` job: `node js/tests.js` and `node js/play-tests.js`).
2. `review:approved`.
3. The reviewer's `Reviewed at <sha>` matches the head, or a `git range-diff` shows a clean restack.

Never `--admin`; never bypass branch protection; never merge into `main`.

## Solo work

The shift lead builds something itself only for: chore/docs changes of about 50 lines or fewer,
unbreaking red CI on `testing`, an explicit "do it yourself" from the human, or when subagents are
unavailable. It still opens a PR and still goes through the reviewer, and the shift log notes
`solo: <reason>`.

## Handoff contract

- Work in progress lives on a pushed branch, never only locally (the dev PC powers off without warning).
- Each issue gets a handoff comment: done / left / next / gotchas.
- A decision that changes a doc changes that doc in the same PR.
- Only the shift lead edits `docs/STATUS.md`, through the end-of-shift `chore/shift-<date>` PR.

## Human gates

| When | What |
| --- | --- |
| Setup | `gh auth login`; branch protection on `testing` and `main`: require the `tests` check, require up to date, **no** required review |
| Deploy | Only the owner says "deploy". Then the shift lead runs the `release` skill, then the `deploy` skill. |
| Gemini | Anything that needs a real Gemini key is checked by the owner (agents never send a fake key to a real API). |
| Game feel | "Does this read right to a player?" calls, and anything only a real account shows. |
| Outside world | Contacting deadlock-api, public posts, the rename, a licence choice. |
| Each milestone | Run the exit demo; tell the PM "pass" or what's wrong |
