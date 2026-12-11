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

Goal: the focus loop (suggest a habit → train it → graduate) only claims progress the data
supports, habits fit the player's role, and the owner's coaching list (Coach me, keep-rate-first
focus, "Did it stick?", luck ledger, session figures) is built. Exit demo: on the test account a
fresh focus goal can't graduate on a coin flip, a support isn't marked down for lane souls, and
each new card shows figures that hold up at 375px.

Not scheduled (Review is tabled): Mid-Boss / Urn review questions. Later ideas with no issue yet:
lane result by matchup, item timing vs the same-rank median on that hero. A solo "win chance lost
to deaths" trend is left out because it conflicts with the early-deaths rule unless it starts at
9:00.

### M2-01 Habit suggestion uses a held-out baseline

labels: type:bug, area:engine, P0, agent:deadlock-stats-specialist
depends: -

`suggestHabit` (engine.js ~1868) picks a low-baseline rule from the same 30 games it then uses as
the baseline, so the habit "improves" by regression to the mean. `focusProgress` (~1880) also
leaves the baseline's error out of `se`.

- [ ] Habit choice and the baseline use separate games (e.g. choose on the older half, baseline on the newer), documented in the function comment
- [ ] `focusProgress` reports a two-sample SE (baseline n and goal n both count)
- [ ] Test: with simulated games where no rule really changes (fixed seed), the suggested habit's measured lift averages ≈ 0 (within 1 SE over 200 runs)
- [ ] Test: a real +20-point change still shows as a lift

### M2-02 Graduation needs a real gain, not a coin flip

labels: type:bug, area:engine, P0, agent:deadlock-stats-specialist
depends: M2-01

Graduating at 7 of 10 (engine.js ~1894) passes about half the time for a player already at 65%.

- [ ] A goal graduates only when the keep rate beats the baseline by ≥ 2 SE (two-sample) **and** is ≥ max(0.7, baseline + 0.15)
- [ ] Tests: baseline 0.65 with 10 games at 7/10 → not graduated; baseline 0.4 with 20 games at 16/20 → graduated
- [ ] Saved goals that already graduated stay graduated (no retro-fail); test

### M2-03 Focus impact on rank points, not win rate

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M2-01

`focusImpact` (engine.js ~1905-1923) uses win rate, which matchmaking pins near 50%, and the two
sides use different rules for `added` games.

- [ ] Impact = rank points per game with the habit kept vs broken, ± SE; win rate is only a second figure
- [ ] Both sides use the same `added` rule (test)
- [ ] Unranked / calibrating accounts fall back to win rate and say so in the result (test)

### M2-04 Focus keeps games Valve's history hasn't listed yet

labels: type:bug, area:engine, P1, agent:deadlock-stats-specialist
depends: -

`focusProgress` drops a post-goal game that is missing from Valve's match history. The suspected
`added` bug is not real (engine.js ~1884 already filters `!added`; tests.js ~358-361).

- [ ] A game counts toward a goal when `m.t >= goal.start`, whether or not it is in the history list
- [ ] Test: a post-goal game missing from history is counted; a game before the goal is not

### M2-05 Remove stale focus constants and comments

labels: type:chore, area:engine, P2, agent:deadlock-stats-specialist
depends: M2-03

- [ ] `FOCUS_MIN_LIFT` / `FOCUS_MIN_SIDE` (engine.js ~1665-1670) removed if still unused after M2-01–M2-03, along with their export
- [ ] The `heroCoach` comment (~1933) describes what the function does (no per-hero split it doesn't do)
- [ ] Tests green with no behaviour change

### M2-06 Study: role-aware baselines

labels: type:spike, area:model, P1, agent:deadlock-stats-specialist, needs-design
depends: -

`lane_souls` (engine.js ~1799) punishes duo-lane supports (live: the rule was kept 37% of the time
while farm at 12:00 was +0); `mid_obj` (~1811) and the lane tags compare against the lobby. The
architect decides the baseline shape (own hero baseline vs a role-typical share of lobby souls by
hero) before the study runs.
Owner call needed: only if the study finds role-typical shares need a hero→role table nobody
publishes (then the owner picks the source).

- [ ] Architect's note picks the baseline and where it lives (generated JSON like `wpmodel.js`, or computed in Engine)
- [ ] `model/habits.py` measures, per hero, the typical lobby-souls share at 9:00 and 20:00 and how well the role-aware `lane_souls` / `mid_obj` predict wins compared with the current versions (AUC or win-rate gap, with n)
- [ ] Study runs within the API budget (paced, cached) and the result is in the PR body
- [ ] Results recorded for the owner's habit-study note (the shift lead puts them in the vault)

### M2-07 Role-aware lane and objective rules

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M2-06

- [ ] `lane_souls` and `mid_obj` judge against the M2-06 baseline, not the raw lobby
- [ ] Lane-Bully / Out-Laned tags (if M1-11 kept them) use the same baseline
- [ ] Tests: a duo-lane support at their hero's typical share keeps `lane_souls`; a carry at the same share doesn't
- [ ] Saved focus goals on these rules keep working (rule ids unchanged)

### M2-08 Mid-game farm rule, 9:00–20:00 (study)

labels: type:spike, area:model, P1, agent:deadlock-stats-specialist
depends: M1-01

Farming matters a lot to the owner, and nothing checks farm after the lane.

- [ ] `model/habits.py` tests a rule "souls gained 9:00–20:00 ≥ your own usual on this hero" (snapshot cols 6, 7, 9) on the 63k-match set: win-rate gap with and without it, n, both halves
- [ ] It shows whether the rule holds across rank bands (it must not assume a rank)
- [ ] The PR body gives a keep / drop recommendation with the numbers

### M2-09 Mid-game farm rule in the rulebook

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M2-08

- [ ] If M2-08 says keep: a new `RULES` entry with label, short label and a test function, plus a `how` tip from deadlock-game-specialist
- [ ] Tests: a hand-built match above and below the player's own baseline; a hero with too few games → null
- [ ] GLOSSARY line for the rule's short label
- [ ] If M2-08 says drop: close this issue with the numbers

### M2-10 Ladder targets map to the right habits

labels: type:bug, area:engine, P2, agent:deadlock-stats-specialist
depends: -

`LADDER_HABIT` (engine.js ~1110) trains deaths at 20:00 with the lane rule `lane_le1`, and the
jungle gap has no habit.

- [ ] `deaths` maps to `mid_le2`; `jungle` maps to an existing rule if one fits, else stays null with a comment saying why
- [ ] Test asserts the mapping

### M2-11 Objective tip names Urn and Mid-Boss; check the `mid_bank` tip

labels: type:feature, area:coaching, P2, agent:deadlock-game-specialist
depends: M1-02

- [ ] The `mid_obj` tip mentions the Urn and Mid-Boss as objectives to turn a won fight into
- [ ] The `mid_bank` tip matches what `gold_death_loss` really measures (M1-02 checks it); reworded if the "unspent souls are lost on death" claim is wrong
- [ ] Every changed tip has a source (patch notes or wiki link) in the PR body

### M2-12 Rank points per game ± SE (Engine)

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M1-04

An honest headline: rank points per game over the window, with its uncertainty.

- [ ] Engine returns points per game, SE and n for the current and previous window, null when there are no ranked deltas
- [ ] Calibrating, unranked and Eternus accounts return cleanly (tests)
- [ ] Test: 20 games with known deltas → the exact mean and SE

### M2-13 Rank points per game as the Overview headline

labels: type:feature, area:ui, P1, agent:design-system-specialist, human-gate
depends: M2-12

Owner call needed: does this replace the Improving / Holding / Slipping word as the headline (the
unapproved "State of your game" proposal drops the verdict word), or sit beside it?

- [ ] Overview shows "+12 ± 8 pts/game" style figures from M2-12 in the agreed spot
- [ ] GLOSSARY line for "pts/game"
- [ ] Screenshots at 1200px and 375px on a ranked and a calibrating account

### M2-14 Coach me: why you're good or bad on a hero (Engine)

labels: type:feature, area:engine, P1, agent:deadlock-stats-specialist
depends: M1-06

Owner list item 1: Heroes → Coach me should say why, reusing the rulebook comparisons, not offer
habits to pick.

- [ ] For one hero, Engine returns the rules where the player's keep rate differs most from their own other heroes and from their rank band, each with n and SE, only when the gap holds in both halves
- [ ] At most 3 reasons; heroes with fewer than `RULE_MIN_GAMES` games return none
- [ ] Tests for a hero with a clear weak rule, one with none, and one with too few games

### M2-15 Coach me (UI)

labels: type:feature, area:ui, P1, agent:design-system-specialist
depends: M2-14

- [ ] Heroes → Coach me shows the M2-14 reasons as figures (rule, your keep rate on this hero vs your others vs your band)
- [ ] No habit picker in this panel; explanations behind the source badge
- [ ] Screenshots at 1200px and 375px

### M2-16 Focus card leads with keep rate

labels: type:feature, area:ui, P1, agent:design-system-specialist
depends: M2-02, M2-03

Owner list item 2: losing while learning is expected, so wins become the second line.

- [ ] The focus card's main figure is keep rate now vs the baseline (from `focusProgress`), with the graduation bar from M2-02
- [ ] Rank points per game from M2-03 sit underneath as a secondary figure
- [ ] Screenshots at 1200px and 375px

### M2-17 "Did it stick?" re-check (Engine)

labels: type:feature, area:engine, P2, agent:deadlock-stats-specialist
depends: M2-02

Owner list item 3: re-check each mastered rule about 2 weeks after it graduates.

- [ ] For each graduated rule, Engine returns the keep rate in games 14+ days after graduation and a `slipping` flag when it falls below the graduation bar by ≥ 2 SE (needs ≥ 10 games)
- [ ] Tests: holding → not slipping; a clear drop → slipping; too few games → null

### M2-18 "Did it stick?" (UI)

labels: type:feature, area:ui, P2, agent:design-system-specialist
depends: M2-17

- [ ] Rulebook marks slipping rules with a figure (keep rate then vs now) and one tap to retrain (starts a new focus goal)
- [ ] GLOSSARY line for "Slipping"
- [ ] Screenshots at 1200px and 375px

### M2-19 Luck ledger (Engine)

labels: type:feature, area:engine, P2, agent:deadlock-stats-specialist
depends: M1-07

Owner list item 5 (absorbs "Carried wins"): over the last 50 games, unlucky losses vs lucky wins,
plus win rate in games you controlled.

- [ ] Engine returns counts of losses with Form ≥ +0.5 and wins with Form ≤ −0.5, and win rate in games with Form ≥ 0, each with n
- [ ] No team-impact input (AUC 0.49); no wording that blames teammates
- [ ] Tests on a hand-built 50-game history

### M2-20 Luck ledger (UI)

labels: type:feature, area:ui, P2, agent:design-system-specialist
depends: M2-19

- [ ] One card with figures only (unlucky losses, lucky wins, win rate in games you played well)
- [ ] GLOSSARY lines for the terms
- [ ] Screenshots at 1200px and 375px

### M2-21 Session figures (Engine)

labels: type:feature, area:engine, P2, agent:deadlock-stats-specialist
depends: -

Owner list item 6: win rate and rule keep rate by game number in a session (1–3 / 4–6 / 7+) and by
hour of day, from the existing `sessionOf`.

- [ ] Engine returns both breakdowns with n and SE per bucket; buckets under 10 games are null
- [ ] Tests with a hand-built history across sessions and hours

### M2-22 Session figures (UI)

labels: type:feature, area:ui, P2, agent:design-system-specialist
depends: M2-21

- [ ] One compact table on Coach (game 1–3 / 4–6 / 7+; hours grouped), figures only, no scrolling strip
- [ ] Screenshots at 1200px and 375px

## M3 Public readiness

Goal: Climb survives strangers: a cold load is fast and stays inside deadlock-api's limits, failures
are visible and recoverable, phones work, the UI is consistent, and the owner's outside-world calls
(rename, licence, telling deadlock-api) are made. Exit demo: a brand-new account loads with the
network throttled and a forced 429, nothing loops, every page passes at 375px, and the request count
for a cold load is in the PR record.

Not scheduled (Review is tabled): review loading and caching.

### M3-01 Document the real API limits

labels: type:docs, area:docs, P0, agent:engineer
depends: -

AGENTS.md and the agent files say "200 requests/hour". The audit found a per-IP budget of DB MB
read (26,000 MB/min, 65,000 MB/h; metadata ×2.7), ≤ 16 concurrent, and history/mate/hero stats at
100 req/s.

- [ ] AGENTS.md, `.claude/agents/deadlock-api-specialist.md` and `model/` READMEs state the real limits with a link to deadlock-api's docs
- [ ] The docs say which calls are expensive (metadata, lobbies) and the app's pacing rules
- [ ] The PR body lists the STATUS gotcha line for the shift lead to update

### M3-02 Cold load plan (design)

labels: type:spike, area:data, P0, agent:architect, needs-design
depends: M3-01

Today a cold load fetches all lobbies (1,237 games → 42 batches, ~90 s) and Overview starts
`ensureDetails` at the same time (up to 30 unspaced ~5 MB calls).

- [ ] ADR in `docs/adr/` sets the load order: paint from history (~6 req) → lobbies for the current window (2–4) → details for the last 30 (3) → lazy backfill, with a request budget per stage
- [ ] It says how a `LOBBY_V` bump migrates instead of refetching every account
- [ ] It says where lobbies and details live (localStorage vs IndexedDB), feeding M3-07

### M3-03 Paint from history first

labels: type:feature, area:data, P0, agent:deadlock-api-specialist
depends: M3-02

- [ ] A new account renders Overview from match history before any lobby call
- [ ] Lobbies load for the current window first, the rest as backfill, paced per M3-02
- [ ] The PR body gives the cold-load request count and time for the test account (before and after)

### M3-04 Details load last and paced

labels: type:feature, area:data, P0, agent:deadlock-api-specialist
depends: M3-03

- [ ] Overview no longer starts `ensureDetails` on render (views.js ~247 → app.js ~529); details load after lobbies, spaced, at most the last 30
- [ ] No more than the M3-02 concurrency at any moment (a test or a logged count in the PR)

### M3-05 Lobby format bump migrates, not refetches

labels: type:feature, area:data, P1, agent:deadlock-api-specialist
depends: M3-02

- [ ] Bumping `LOBBY_V` (engine.js ~96) upgrades stored lobbies in place where possible, and refetches only what can't be upgraded, paced
- [ ] Test (Engine or Store level) for an old-version lobby upgrading

### M3-06 Retry like a good client

labels: type:bug, area:data, P0, agent:deadlock-api-specialist
depends: -

Only 429 is retried (api.js ~16-44), Retry-After is ignored, there is no jitter, and it can sleep for
tens of minutes behind "Loading lobbies…".

- [ ] 429 honours Retry-After (or the body's `next_request_in`), with jitter; 5xx and network errors retry with capped backoff
- [ ] Waiting longer than 60 s surfaces a status in the app state ("Waiting for deadlock-api, 2:10")
- [ ] Unit tests for the backoff schedule (pure function)

### M3-07 Storage that doesn't silently fail

labels: type:feature, area:data, P1, agent:deadlock-api-specialist
depends: M3-02

There is no cross-account eviction and failed writes are silent (store.js ~21, app.js ~190), so
lobbies are refetched every visit once storage is full.

- [ ] Lobbies and details move to IndexedDB per M3-02, with a one-time migration from localStorage
- [ ] Least-recently-viewed accounts are evicted first when space runs out
- [ ] A failed write sets an app state flag the UI can show
- [ ] Test for the eviction order

### M3-08 No infinite retry loops

labels: type:bug, area:data, P0, agent:deadlock-api-specialist
depends: -

Friends and the hero ladder retry forever on failure (app.js ~656-658, ~338-342; views.js ~1452).

- [ ] A failed Friends or hero-ladder load stores the error in state and stops
- [ ] A `retry` action exists for the UI to call
- [ ] `detailTried` (app.js ~445) no longer blocks a retry after a transient error

### M3-09 Plain error messages and Try again

labels: type:feature, area:ui, P0, agent:design-system-specialist
depends: M3-06, M3-08

- [ ] Errors read in plain words (no raw "Failed to fetch"); 429 shows the real wait from M3-06
- [ ] Friends, hero ladder and match detail show an in-page "Try again" that calls the M3-08 retry
- [ ] Screenshots of each error state at 1200px and 375px

### M3-10 Gentler history refresh

labels: type:feature, area:data, P1, agent:deadlock-api-specialist
depends: -

History refreshes every 3 minutes and on every `visibilitychange` (app.js ~10, ~862).

- [ ] Refresh at most once per 10 minutes on visibility, and never while a load is running
- [ ] The interval and its reason are in a comment

### M3-11 Hero ladders cached once for everyone

labels: type:feature, area:data, P1, agent:deadlock-api-specialist, needs-design, human-gate
depends: M3-07

Each hero's ladder costs 24 calls and is cached per account by the player's `from` date (app.js
~314-330, ~800). Options: cache by patch day across accounts, or ship a daily static JSON built by a
GitHub Action.
Owner call needed: may a scheduled GitHub Action call deadlock-api and commit a JSON file daily?

- [ ] Architect picks the option (ADR)
- [ ] A second account viewing the same hero on the same patch day makes 0 ladder calls (test or logged count)

### M3-12 Parsing that survives game updates

labels: type:bug, area:data, P1, agent:deadlock-api-specialist
depends: -

- [ ] `normalizeMatch` (engine.js ~39) accepts named modes as well as numeric ones (test)
- [ ] A hero missing from the assets cache triggers an assets refresh instead of showing "Hero 74" for up to 7 days
- [ ] `LADDER_TIERS` comes from `/v1/assets/ranks` with the hard-coded 1..11 as a fallback (app.js ~308, engine.js, api.js)

### M3-13 Season dates from Valve

labels: type:feature, area:data, P2, agent:deadlock-api-specialist
depends: -

Owner list item 7: `seasonOf` (engine.js ~207) guesses seasons from a 45-day gap.

- [ ] Season dates come from `/v1/assets/ranked-seasons`, cached, with the gap guess as a fallback
- [ ] Test: a history spanning two seasons splits on the real date

### M3-14 Check rank badge source and delta scale

labels: type:spike, area:data, P2, agent:deadlock-api-specialist
depends: -

From the audit's "unverified" list.

- [ ] Compare `matchFromMeta`'s badge (`player_rank_initial_*`) with the post-game badge in history on 10 real matches
- [ ] Compare the delta from flat progress (engine.js ~74) with `ranked_delta`
- [ ] Results in an issue comment; a `type:bug` issue opened for any mismatch

### M3-15 Service worker: navigation timeout and versioned runtime cache

labels: type:bug, area:data, P1, agent:deadlock-api-specialist
depends: -

- [ ] Navigations fall back to the cached shell after a timeout (e.g. 4 s)
- [ ] Runtime-cached GETs are keyed to the cache version so a release drops them
- [ ] Checked on an https preview or described in the test plan (the SW only registers over https)

### M3-16 Phone nav shows Friends

labels: type:bug, area:ui, P0, agent:design-system-specialist
depends: -

At 375px the nav needs 412px in 351px and Friends is hidden (style.css ~596).

- [ ] Every tab is reachable at 375px without scrolling the nav (bottom tab bar or tighter nav, no dropdown)
- [ ] Screenshots at 375px and 1200px

### M3-17 Film room as a grid on phones

labels: type:bug, area:ui, P1, agent:design-system-specialist
depends: -

The Overview film room scrolls sideways on phones (`.reel`, style.css ~624-625); the owner
dislikes scrolling strips.

- [ ] At 375px the film room is a 2×4 grid, no horizontal scroll
- [ ] Screenshots at 375px and 1200px

### M3-18 Touch targets and nested buttons

labels: type:bug, area:ui, P1, agent:design-system-specialist
depends: M1-14

96 targets on Matches are under 24px at 375px, and tags are `<button>` inside `<a>` (views.js ~17,
~212, ~831).

- [ ] Every interactive element is ≥ 24×24px at 375px (count in the PR)
- [ ] No button inside a link; tags open their explanation without nesting
- [ ] Screenshots at 375px and 1200px

### M3-19 Colour means good or bad, one source badge

labels: type:bug, area:ui, P1, agent:design-system-specialist
depends: -

- [ ] Source badges are not green (style.css ~437); the ring style is the only badge style (~265-268, ~732-733)
- [ ] Coach death-phase bars use splitBar's grey for the losing side (~417-420)
- [ ] Friends "Overall" shows the same unit as its columns (views.js ~693-694)
- [ ] Screenshots of Coach, Friends and Overview at 1200px and 375px

### M3-20 One stat helper

labels: type:chore, area:ui, P2, agent:design-system-specialist
depends: M1-20

`fig()` exists 6 times, mm:ss 4, signed 5, pct 3, while `c.signed` / `c.pct` exist.

- [ ] One `stat(value, label, sub, { tone, src })` helper and one each of mm:ss / signed / pct; duplicates removed
- [ ] No visual change (before/after screenshots of Overview, Coach, Heroes, a match)

### M3-21 Dead CSS and light mode

labels: type:chore, area:ui, P2, agent:design-system-specialist
depends: M3-20

- [ ] Remove `--r-*`, `.role.*`, `.rv-bar`, `.tbl.habits`; define or replace `--line` and the hard-coded `#e8e8ea` (style.css ~651, ~656); old 9–12px radii aligned
- [ ] Phones show Form in match rows
- [ ] Screenshots in dark and light mode at 375px

### M3-22 Gemini key storage note

labels: type:docs, area:docs, P2, agent:engineer
depends: -

- [ ] About and README say the Gemini key is stored unencrypted in this browser's localStorage, and how to remove it
- [ ] GLOSSARY or About line, not body text elsewhere

### M3-23 Tell deadlock-api before going public

labels: type:chore, area:docs, P1, agent:engineer, human-gate
depends: M3-04, M3-11

Owner call needed: the owner contacts deadlock-api (only the human talks to the outside world) with
Climb's cold-load and daily request numbers and asks if they are fine for public traffic.

- [ ] The engineer drafts the message with the numbers from M3-03 / M3-04 / M3-11 in an issue comment
- [ ] The owner sends it and records the answer on the issue

### M3-24 Choose the new name

labels: type:chore, area:docs, P1, agent:product-manager, human-gate
depends: -

Owner list item 9. Shortlist: Soul Codex / Climb Codex / Eternus Codex (plain "Codex" clashes).
Owner call needed: pick the name after an availability check.

- [ ] Availability check for each candidate (GitHub repo name, a web search for clashes) posted on the issue
- [ ] The owner picks; the answer is recorded on the issue

### M3-25 Rename: storage key and cache migration

labels: type:feature, area:data, P1, agent:deadlock-api-specialist
depends: M3-24, M3-07

- [ ] `climb.<account>.<key>` storage (and IndexedDB stores) migrate to the new prefix once; nothing is dropped (test with a seeded old store)
- [ ] The SW cache name changes and old caches are deleted

### M3-26 Rename: app name, manifest and forwarding page

labels: type:feature, area:docs, P1, agent:engineer, human-gate
depends: M3-25

Owner call needed: renaming the repo changes the Pages URL; the owner renames the repo and deploys.

- [ ] Name changed in `index.html`, manifest, README, AGENTS.md, About
- [ ] A forwarding page for the old Pages URL is ready, with steps for the owner
- [ ] The owner renames the repo and deploys (human gate)

### M3-27 Choose a licence

labels: type:chore, area:docs, P2, agent:engineer, human-gate
depends: -

Owner call needed: which licence (or none / all rights reserved) Climb ships under.

- [ ] The engineer posts 2–3 options with one line on each, noting vendored fzstd (MIT)
- [ ] The owner picks; LICENSE file and README line added in a follow-up PR
