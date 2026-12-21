# Climb v2

A coaching-first Deadlock app: pick a hero, get what to work on next game. Plain HTML, CSS and ES modules, no build step.
This branch (`v2`) shares no history with `main`, which is the live v1.

- `js/playbooks/` is the coaching: one file per hero, written and signed off by players.
- `js/metrics.js` turns a match into numbers. `js/coach.js` decides what to say. Both are pure. `js/page.js` only renders.
- `data/bench.json` is how each hero is played per rank band. Rebuild it with `node tools/bench.js`.
- Test with `node tools/test.js`. Run with `python -m http.server 8767`.

## Rules for advice
1. Name what you did, what better players do, why it matters on that hero, and what to do next game.
2. If a player could say it off the top of their head, cut it.
3. A point shows only when your games are clearly short of high-rank play, and goes away once they aren't.
4. "Wins games" needs evidence. Otherwise it says "What better players do".
5. A clip has to show the mistake the advice is about.
