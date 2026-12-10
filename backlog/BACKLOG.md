# Backlog

Source for the first issue set. `scripts/factory-bootstrap.sh` turns every `###` heading into a
GitHub issue: the title is the heading, labels come from the `labels:` line, and the milestone
from the enclosing `## M<n>` heading. After bootstrap, **GitHub issues are authoritative**. The PM
keeps the checkboxes here roughly in sync for offline reading.

Format:

```
### <ID> <title>
labels: type:…, area:…, P0, agent:…
depends: <IDs or ->
<goal, then acceptance criteria as checkboxes>
```

Drafted by the PM on 2026-12-10 from the specialist audit (vault: `Notes/Climb specialist audit
2026-12-05.md`) and the owner's feature list. Line numbers are as of 0.52 and drift: search for the
named function. Every issue also carries the standing rules: every new number comes from Engine with
a test in `js/tests.js`; UI PRs attach 1200px and 375px screenshots with no horizontal scroll; a new
term gets a `GLOSSARY` line; nothing assumes a rank (`rankStatus` / `roadTier`); numbers, not
sentences; no dropdowns or scrolling strips. Match Review (`area:review`) is tabled.

---

## M1 Trust & focus

Goal: every number Climb shows can be trusted (no verdicts inside the noise), early deaths read as
context not blame, one lane checkpoint, and the owner-walkthrough fixes (hero drift, match page, tag
soup). Exit demo: on the test account (186993885) and on a calibrating and an Eternus account, the
Overview verdict, Heroes picker, Coach and a match page show no call that 6–4 or 5 games can flip,
every lane figure says 9:00, and no screen blames deaths before 10:00.

### M1-01 One lane checkpoint: 9:00 everywhere in Engine

labels: type:feature, area:engine, P0, agent:deadlock-stats-specialist
depends: -

Lane habits use 9:00, wins/losses use 10:00 (`d[0] < 600`, `deathsIn(D, 0, 600)`) and farm uses
12:00 (`FARM_T = 720`). Move every early-game checkpoint onto `LANE_END` (540) so the player sees one
moment. Owner asked for this in the 0.49 cleanup.

- [ ] Every early-death count in engine.js (`coachAggregate`/`before10`, `duo*` rows, rules `early0`/`early1`, Gemini brief fields) reads `LANE_END`, not a literal 600
- [ ] Farm checkpoint `FARM_T` and the `ahead12` / `cs12` rules move to 9:00 (renamed ids keep a migration so saved focus goals don't break), or the PR explains with numbers why farm must stay later
- [ ] Field names say 9 (`before9`, `ahead9`); no `before10` / `12` names remain in Engine exports
- [ ] Tests in `js/tests.js` pin the boundary: a death at 8:59 counts, 9:00 does not
- [ ] Views still render (labels are fixed in M1-12); `node js/tests.js && node js/play-tests.js` green

### M1-02 Souls of farm lost to early deaths (Engine)

labels: type:feature, area:engine, P0, agent:deadlock-stats-specialist
depends: M1-01

Owner rule: deaths before 10:00 are never the player's fault; they are context. Give the context as
one number: how many souls of farm the early deaths cost.

- [ ] New Engine function returns, per match with detail: deaths before 9:00 and souls lost to them (souls dropped on death, from `gold_death_loss` if the detail has it, plus farm missed while dead at the player's own lane farm rate); `null` without detail
- [ ] An aggregate over a set of games (mean souls lost per game, n) for Coach and the recap
- [ ] The PR states which detail fields it used and checks `gold_death_loss` against one real match (the audit marks it unverified)
- [ ] Tests cover: no early deaths → 0, missing detail → null, a hand-built 2-death match → the exact figure
- [ ] No tone/"bad" flag is attached: it is a neutral context figure

### M1-03 Gemini brief: early deaths as context, no team-impact roles

labels: type:feature, area:coaching, P0, agent:deadlock-game-specialist
depends: -

The debrief prompt tells Gemini to prefer early deaths (engine.js ~1060) and feeds it Carried /
Dragged down roles (`game_roles`, ~1616) although the engine's own note says impact has AUC 0.49.

- [ ] The prompt no longer lists early deaths as a preferred pattern; it says deaths before 9:00 are context and never the main fix
- [ ] `game_roles` (Carried / Key player / Passenger / Dragged down…) is removed from the brief
- [ ] Farm (souls vs lane opponents at 9:00, farm vs own usual) is the first pattern the prompt names
- [ ] A test in `js/tests.js` asserts the brief object has no `game_roles` key and the prompt text has no "early deaths" preference
- [ ] Owner checks one real debrief with their key (human gate: Gemini) before the milestone demo

### M1-04 Verdict calls only move outside the noise

labels: type:feature, area:engine, P0, agent:deadlock-stats-specialist
depends: -

Rank says "up" at net ≥ 1 median swing (engine.js ~284); over 20 games luck alone does that ~80% of
the time. Form uses a fixed 0.2 step, consistency compares 3 session games with 20.

- [ ] Rank, Form and Consistency signals compare against a standard error (rank: unit·√n; rates: binomial SE) instead of fixed steps (`FORM_STEP`, `ROUGH_STEP`, net ≥ 1 unit)
- [ ] A window with fewer than 8 classified games returns `dir: null` (not enough games), never up/down
- [ ] Tests: 20 games at a true 50% simulated with a fixed seed call "up" or "down" under 10% of the time; a clear 15–5 run still calls "up"; 3 games → null
- [ ] The existing `tests.js` cases that pin the old thresholds are updated with a one-line reason each
- [ ] Views already render `dir: null`; QA screenshot of Overview at 1200px and 375px on the test account

### M1-05 Ladder "behind next rank" uses a real standard error

labels: type:bug, area:engine, P0, agent:deadlock-stats-specialist
depends: -

`rankLadder`'s `versus()` (engine.js ~899-908) uses se = 0 for accuracy and any rate without an `sd`,
so 5 games at 41% vs 44% reads "Behind". This feeds `toNext`, `nextRankPlan` and the coach brief.

- [ ] Every rate stat (accuracy, win rate, any 0–1 share) uses a binomial SE from the player's n; stats without `sd` and not a rate return `par`, never se = 0
- [ ] Fewer than 8 games on the stat → `par` (not enough games)
- [ ] Tests: 5 games 41% vs 44% → par; 60 games 30% vs 44% → behind; an Eternus player (no next rank) still returns cleanly
- [ ] `nextRankPlan` gets no target from a `par` row (test)

### M1-06 Hero pool groups and points heroes respect small samples

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: -

`heroInsights` (engine.js ~608-625; tests.js ~496 pins it) puts a 6–4 hero in "Climb on these", and
"Most points" / "drain" use unshrunk rank-point totals from 5 games. AGENTS.md: ranking needs
shrinkage and both-halves agreement.

- [ ] 'climb' / 'park' require the shrunk gap to hold in both halves of the hero's games and to be ≥ 1.5 SE; otherwise 'steady'
- [ ] Most points / drain use rank points per game shrunk toward 0, and need ≥ 10 ranked games on the hero
- [ ] The result says its window (`days`, `mode: 'any'`) so the UI can label it (M1-15)
- [ ] tests.js ~496 updated: 6–4 → steady; a 30–12 hero that holds in both halves → climb; a 5-game +200 hero is never "Most points"

### M1-07 Form baselines use only earlier games

labels: type:bug, area:engine, P1, agent:deadlock-stats-specialist
depends: -

`perfScores` (engine.js ~159-186) builds each game's baseline from every other game on the hero,
future ones included, so old matches re-score as the player improves; the baseline can be 4 games;
farm exists only for the newest ~60 games, so windows mix 5 and 4 metrics.

- [ ] A game's baseline uses only games on that hero before it (leave-one-out stays), minimum raised from 4 to a value the PR justifies (≥ 8 suggested)
- [ ] Windows compare like with like: a metric missing from either window is dropped from both, and the result says which metrics were used
- [ ] Test: adding a much better game later does not change an earlier game's score
- [ ] Test: with only 6 earlier games on a hero the game has no Form score (null), and views show "—"

### M1-08 Game terms: Feeding, "under their guardian"

labels: type:bug, area:coaching, P1, agent:deadlock-game-specialist
depends: -

Two wrong Deadlock terms from the audit.

- [ ] Match tag "Fed" (10+ deaths) is labelled "Feeding" everywhere it shows (`MATCH_TAGS.fed`, the tag-name map ~779)
- [ ] `lane_le1` tip says "don't chase under their guardian" (engine.js ~1803), and no other tip says "past your guardian"
- [ ] GLOSSARY has a "Feeding" line
- [ ] tests.js asserts the label strings (so a revert fails)

### M1-09 Retire Carried / Dragged down / Passenger verdict words

labels: type:feature, area:coaching, P1, agent:deadlock-game-specialist
depends: M1-03

Impact roles don't predict wins (AUC 0.49), and "Dragged down" / "Passenger" blame the player.
The match page already shows the neutral "#2 of 6".

- [ ] No screen shows Carried, Key player, Solid win, Passenger, Couldn't carry, Tough loss or Dragged down (`gameRole` labels, engine.js ~764-775)
- [ ] The landing lede (views.js ~67) no longer says "which games you carried"
- [ ] The internal quadrant names (earned / passenger / unlucky / rough) are not shown to players; "Rough games" keeps its meaning (lost + below usual)
- [ ] Unused label/description maps removed; tests updated; `grep -n "Dragged down" js/*.js` finds nothing outside changelog.js

### M1-10 Verdict and rank outlook never contradict

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist, needs-design
depends: M1-04

The Overview verdict can say Improving while `rankOutlook` projects a drop (or the reverse), and
`OUTLOOK_DRIFT` was fitted on 27 players before Season 2. The architect decides which output owns
the headline and how the other defers to it.

- [ ] Architect's note (ADR or issue comment) picks the rule: one source for direction, the other only shows a range
- [ ] Engine returns a single direction both cards read; a test builds a history where they used to disagree and asserts they now agree
- [ ] `OUTLOOK_DRIFT` / `OUTLOOK_STEP` refitted on Season 2 games via `model/` if ≥ 100 players are available (PR shows the fit), else the PR says why it waits
- [ ] Calibrating and Eternus accounts return a sane outlook (tests)

### M1-11 Tag soup: a short tag catalog (Engine)

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist, human-gate
depends: M1-08

33 match tags, most of them lobby-placement bragging (Farmer, Healer, Denier…), some contradicting
each other, and Rough-Start blames deaths before 9:00. Owner walkthrough: "tag soup".
Owner call needed: confirm the list below before work starts.

Proposed keep (14): Comeback, Thrown, MVP, Untouchable, Unstoppable, Career-Best, Feeding,
Caught-Out, On-Fire, Off-Day, Lane-Bully, Out-Laned, Stomp, Stomped.
Proposed drop (19): Hard-Carry, Lone-Wolf, Passenger (impact-based), Rough-Start (early deaths),
Glass-Cannon, Executioner, Heavy-Hitter, Farmer, Healer, Playmaker, Demolisher, Starved, Survivor,
Sharpshooter, Frontline, Jungler, Treasure-Hunter, Marathon, Denier.

- [ ] `MATCH_TAGS` holds only the approved list; `matchTags` returns at most 3, strongest first
- [ ] No tag is about deaths before 9:00 or about team impact
- [ ] Tests: each kept tag fires on a hand-built match; a dropped id never appears; never more than 3
- [ ] Hero tags (`heroTags`) checked against the same list; PR says what changed there

### M1-12 One checkpoint label set in the UI

labels: type:feature, area:ui, P0, agent:design-system-specialist
depends: M1-01

Labels today: "≤1 death to 9:00", "Deaths before 10:00", "deaths < 10:00", "Farm by 12:00".

- [ ] Every lane label reads 9:00 with one wording pattern (e.g. "Deaths to 9:00", "Farm at 9:00"); Overview, Coach (views.js ~613), hero coach (~1345), Heroes (~1438), match page Form list, recap
- [ ] GLOSSARY has one "9:00" line explaining the lane checkpoint; old 10:00 / 12:00 lines removed
- [ ] `grep -nE "10:00|12:00" js/views.js` finds no lane label
- [ ] Screenshots: Overview, Coach, a match page at 1200px and 375px

### M1-13 Early deaths shown as context, not blame

labels: type:feature, area:ui, P0, agent:design-system-specialist
depends: M1-02, M1-12

Coach's wins-vs-losses "Deaths before 10:00" pair and the recap's early-deaths figure present early
deaths as a mistake.

- [ ] Coach, hero coach and the recap show "souls lost to deaths before 9:00" from M1-02 in neutral tone (no red/green), instead of an early-death count compared across wins and losses
- [ ] No early-death figure is coloured bad or listed as a leak anywhere
- [ ] GLOSSARY line for the new figure
- [ ] Screenshots: Coach and Overview recap at 1200px and 375px

### M1-14 Tags in the UI: at most 3, one style

labels: type:feature, area:ui, P1, agent:design-system-specialist
depends: M1-11

- [ ] Match rows and the match page show at most 3 tags from `matchTags`, with one chip style (tone colour only for good/bad)
- [ ] The tag "why" lives behind the source badge, not in body text
- [ ] Screenshots: Matches and a match page at 1200px and 375px; no row wraps to a second tag line at 375px

### M1-15 Hero pool says its window

labels: type:feature, area:ui, P2, agent:design-system-specialist
depends: M1-06

The picker uses 90 days in any mode while Overview uses the ranked season, with no label.

- [ ] The pool heading shows its window from Engine ("90 days · all modes") in the short label style
- [ ] Heroes that fell to 'steady' from M1-06 render without layout gaps
- [ ] Screenshots: Heroes at 1200px and 375px

### M1-16 Hero drift figure (Engine)

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist, human-gate
depends: M1-06

Owner walkthrough: "hero-drift nudge". No written spec found. Best reading: show when recent games
drift off the heroes that win for you onto new or 'park' heroes, and what it cost.
Owner call needed: confirm this reading before work starts.

- [ ] Engine returns, for the last 20 games: share on heroes outside the player's 'climb' + 'steady' pool, and rank points per game (shrunk, with SE) on vs off the pool
- [ ] A `nudge` flag is true only when the off-pool share is ≥ 40% and the on/off gap holds by ≥ 1.5 SE; otherwise false
- [ ] Unranked / calibrating accounts use win rate instead of rank points (test)
- [ ] Tests: all games on pool → no nudge; 10 of 20 off pool at a clearly worse rate → nudge

### M1-17 Hero drift nudge (UI)

labels: type:feature, area:ui, P1, agent:design-system-specialist
depends: M1-16

- [ ] When `nudge` is true, Overview shows one line of figures (off-pool share, pts/game on vs off), linking to the Heroes pool; hidden otherwise
- [ ] No sentence beyond the label; explanation behind the source badge
- [ ] GLOSSARY line for the term used ("Off-pool games")
- [ ] Screenshots: Overview with and without the nudge at 1200px and 375px

### M1-18 Match page redesign: layout spec

labels: type:spike, area:ui, P1, agent:design-system-specialist
depends: -

Owner walkthrough: "match page redesign". No written spec found. The page (views.js `match`, ~906)
stacks share, Form, win chance, rulebook, farm, AI coach and scoreboard cards, overflows at 375px,
and leads with team impact. Best reading: numbers first, farm leading.
Owner call needed: approve the mock before M1-19 / M1-20.

- [ ] A mock (screenshots or static HTML in the PR, not wired) at 1200px and 375px: header (result, rank pts), one row of key figures (farm at 9:00 vs your usual, souls lost to early deaths, rules kept), win-chance chart, tags (≤3), scoreboard
- [ ] Lists which current cards are dropped, merged or moved, and every number the new page needs from Engine
- [ ] No dropdowns, folds or scrolling strips; no body sentences
- [ ] Owner approves the mock (human gate) — record the answer on the issue

### M1-19 Match page numbers (Engine)

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M1-18, M1-02

- [ ] One Engine function returns every figure the approved M1-18 mock lists for a match (null where data is missing), so `views.match` derives nothing
- [ ] Tests for each figure on a hand-built match, plus a match with no detail and one with no lobby

### M1-20 Match page rebuild

labels: type:feature, area:ui, P1, agent:design-system-specialist
depends: M1-19, M1-13, M1-14

- [ ] `views.match` renders the approved layout from M1-19's output only
- [ ] No horizontal scroll at 375px (the farm tab row and farm table overflow today)
- [ ] Review button behaviour unchanged (Review stays tabled)
- [ ] Screenshots of a win and a loss at 1200px and 375px; console clean

## M2 Coaching from the study

- Habit "improves" by regression to the mean: hold-out baseline + two-sample SE in `suggestHabit` / `focusProgress`.
- Graduation needs to beat baseline by 2 SE or ≥ max(0.7, p0 + 0.15).
- `focusImpact` on rank points per game, not win rate; same `added` rule both sides.
- Post-goal games missing from Valve history are dropped: rely on `m.t >= goal.start`.
- Remove stale `FOCUS_MIN_LIFT` / `FOCUS_MIN_SIDE` and the `heroCoach` per-hero comment.
- Role-aware habits: `lane_souls`, `mid_obj` and lobby-relative tags judged against own hero baseline or role share.
- `LADDER_HABIT`: deaths@20 → `mid_le2`; a habit for the jungle gap.
- Mid-game farm rule 9:00–20:00 vs own hero baseline (validate in `model/habits.py`).
- Rank points per game ± SE as the honest headline.
- Heroes → Coach me explains why you're good or bad on a hero (owner list item 1).
- Focus card leads with rule keep-rate; "Did it stick?" re-check after ~2 weeks (owner list 2, 3).
- Luck ledger and session figures (owner list 5, 6).
- Ideas to size later: lane result by matchup, solo "win chance lost to deaths" trend, item timing vs same-rank median.

## M3 Public readiness

- API limits documented correctly (DB MB budget, concurrency) in AGENTS.md and the agent file.
- Cold load plan: paint from history, then pooled lobbies, then details; no `LOBBY_V` refetch storm.
- Hero ladders cached globally by patch day (or a daily static JSON).
- Cross-account LRU eviction, lobbies/details in IndexedDB, surfaced write failures.
- Retry: honour Retry-After, jitter, 5xx/network retry, no silent long sleeps.
- Friends and hero ladder stop retrying forever; in-page "Try again".
- History refresh pacing on visibilitychange.
- Robust parsing: modes, new heroes, `LADDER_TIERS` from the API.
- Plain error messages; `detailTried` doesn't block retry.
- sw.js navigation timeout and versioned runtime cache.
- Phone nav shows Friends; Film room 2×4 grid on phones; touch targets ≥ 24px, no `<button>` in `<a>`.
- Colour meaning (source badges, Coach death-phase bars) and one source-badge style.
- One `stat()` helper replacing duplicate fig/mm:ss/signed/pct helpers; Friends "Overall" unit.
- Dead CSS and light-mode colours; Gemini key storage note.
- Valve season dates; the rename (owner list 7, 9).
