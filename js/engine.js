/* engine.js — every number Climb shows comes from here. Pure functions, no DOM, no network,
   so it runs unchanged in the browser and under `node js/tests.js`.

   The model, in one paragraph:
   - A match's RESULT is win/loss. How you PLAYED is scored against your own history on that
     hero, so a quiet support game is compared with your other games on that support, never
     with the lobby's carry.
   - "How you played" uses lobby-relative ratios (your souls / lobby average, etc.) so a slow
     stompy lobby and a fast scrappy one land on the same scale, and then a z-score against
     your other games on the same hero. Positive = above your usual.
   - Result x played gives four internal classes: earned / passenger / unlucky / rough. Only
     "rough" reaches the screen (as "Rough games": lost + below your usual); the other names are
     never shown to players (#11).
   - Lobby-placement TAGS (Farmer, Damage…) are bragging rights within that one lobby and do
     not feed the classification.
   - The verdict for a window is three signals (rank points, form, consistency) and nothing
     that claims to know WHY. */
(function (root) {
  'use strict';

  const ACCOUNT_ID = 186993885;
  const MIN_HERO_GAMES = 5;            // games on a hero before it gets a baseline
  const SESSION_GAP_S = 2 * 3600;      // a >2h break ends a session
  const SEASON_GAP_S = 45 * 86400;     // a >45 day hole in ranked play starts a new season
  const COMPARE_N = 20;                // size of the "before" window
  /* A verdict signal moves only when the change is bigger than luck would make it (see verdict()).
     NOISE_Z = 1.96: a signal leaves "flat" by chance about 5% of the time (2.5% each way). The
     call needs two signals to agree when two or more are known, so 20 coin-flip games call
     Improving or Slipping well under 10% of the time (pinned by a seeded simulation in tests.js).
     VERDICT_MIN_N = 8: below 8 games one game moves a rate by more than 12 points and the normal
     approximation behind a standard error (n·p·(1−p) >= 2 at p = 0.5) doesn't hold, so a signal
     with fewer than 8 games (rank: games with rank points; form/consistency: classified games)
     says "not enough games" (dir null) instead of up or down. */
  const NOISE_Z = 1.96;
  const VERDICT_MIN_N = 8;
  const SD_FLOOR = 0.05;
  const Z_CAP = 3;                     // per-stat z clamp               // log-ratio SD floor so one-trick consistency can't explode z

  /* Fallback names if /v1/assets/ranks hasn't loaded. Confirmed against the API 2026-10-04. */
  const TIER_NAMES = ['Obscurus', 'Initiate', 'Seeker', 'Acolyte', 'Sentinel', 'Mystic',
    'Ritualist', 'Emissary', 'Oracle', 'Phantom', 'Ascendant', 'Eternus'];

  const METRICS = ['souls', 'dmg', 'ka', 'deaths', 'farm'];   // farm needs match detail (see farmRatio)

  // ---------------------------------------------------------------- normalising API data

  /* /v1/players/{id}/match-history row -> our match. Win is match_result === player_team
     (player_match_outcome is not reliable for this). ranked_delta is null for pre-2025 games. */
  function normalizeMatch(r) {
    // game_mode 4 = Street Brawl (confirmed against /v1/matches/metadata 2026-10-28): a different game, never counted.
    const mode = r.game_mode === 4 ? 'other' : r.match_mode === 4 ? 'ranked' : r.match_mode === 1 ? 'unranked' : 'other';
    return {
      id: r.match_id, t: r.start_time, mode, hero: r.hero_id,
      won: r.match_result === r.player_team,
      // Placement games carry Valve's counter (1, 2, …) with a 0 delta and badge: they move no rank points, so no delta.
      delta: r.ranked_delta == null || r.ranked_calibration_match ? null : r.ranked_delta,
      badge: r.ranked_display_badge == null ? null : r.ranked_display_badge,
      calib: r.ranked_calibration_match || 0,
      dur: r.match_duration_s || 0,
      k: r.player_kills || 0, d: r.player_deaths || 0, a: r.player_assists || 0,
      souls: r.net_worth || 0, lh: r.last_hits || 0,
    };
  }
  function normalizeHistory(rows) {
    return (rows || []).map(normalizeMatch).filter(m => m.mode !== 'other').sort((x, y) => x.t - y.t || x.id - y.id);
  }

  /* A bulk /v1/matches/metadata item (include_info + include_player_info) -> our match, for a game
     Valve's match history leaves out (added by id). Same shape as normalizeMatch plus added: true;
     null if the account isn't in it. Here start_time is "YYYY-MM-DD HH:MM:SS" UTC, match_mode and
     teams are names ("Ranked", "Team1"), and the rank change is the flat-progress difference. */
  function matchFromMeta(meta, acct) {
    const p = meta && (meta.players || []).find(x => x.account_id === acct);
    if (!p) return null;
    const t = typeof meta.start_time === 'number' ? meta.start_time
      : Math.floor(Date.parse(String(meta.start_time).replace(' ', 'T') + 'Z') / 1000);
    const mm = String(meta.match_mode).toLowerCase();
    const brawl = /street|^4$/i.test(String(meta.game_mode));
    const mode = brawl ? 'other' : mm === 'ranked' || mm === '4' ? 'ranked' : mm === 'unranked' || mm === '1' ? 'unranked' : 'other';
    const a = p.player_rank_initial_flat_progress, b = p.player_rank_final_flat_progress;
    return {
      id: meta.match_id, t, mode, hero: p.hero_id,
      won: String(meta.winning_team) === String(p.team),
      delta: mode === 'ranked' && a != null && b != null ? b - a : null,
      badge: p.player_rank_initial_display_rank || null,
      calib: false,
      dur: meta.duration_s || 0,
      k: p.kills || 0, d: p.deaths || 0, a: p.assists || 0,
      souls: p.net_worth || 0, lh: p.last_hits || 0,
      added: true,
    };
  }
  /* History plus the games added by id ({ id: match }). Once Valve's history has a game, its row wins. */
  function mergeAdded(matches, added) {
    const have = new Set(matches.map(m => m.id));
    const extra = Object.values(added || {}).filter(m => m && m.mode !== 'other' && !have.has(m.id));
    return extra.length ? matches.concat(extra).sort((x, y) => x.t - y.t || x.id - y.id) : matches;
  }

  /* /v1/matches/metadata (bulk) item -> a compact lobby: ~1KB instead of ~80KB.
     players: [team, souls, kills, deaths, assists, playerDamage, healing,          (0–6, v1)
               hero, objectiveDamage, damageTaken, lastHits, denies, mvpRank, lane,  (7–13, v2)
               accuracy %, accountId]                                               (14–15, v2)
     me = index of us. mvpRank is Valve's own post-game MVP (1–3, 0 = none).
     LOBBY_V bumps whenever the row grows, so cached lobbies of an older shape get re-fetched. */
  const LOBBY_V = 2;
  function compactLobby(meta, accountId) {
    const acct = accountId || ACCOUNT_ID;
    const teamNum = t => (typeof t === 'number' ? t : String(t).endsWith('1') ? 1 : 0);
    const players = (meta.players || []).map(p => {
      const fs = p.final_stats || {};
      const shots = (fs.shots_hit || 0) + (fs.shots_missed || 0);
      return [teamNum(p.team), p.net_worth || fs.net_worth || 0, p.kills || 0, p.deaths || 0,
        p.assists || 0, fs.player_damage || 0, fs.player_healing || 0,
        p.hero_id || 0, fs.boss_damage || 0, fs.player_damage_taken || 0, p.last_hits || 0, p.denies || 0,
        p.mvp_rank || 0, p.assigned_lane || 0, shots ? Math.round(100 * (fs.shots_hit || 0) / shots) : 0,
        p.account_id || 0];
    });
    const me = (meta.players || []).findIndex(p => p.account_id === acct);
    if (me < 0 || players.length < 2) return null;
    return {
      v: LOBBY_V, avgBadge: meta.average_badge || null, me, p: players,
      dur: meta.duration_s || 0,
      win: meta.winning_team == null ? null : teamNum(meta.winning_team),
    };
  }

  // ---------------------------------------------------------------- lobby placement

  const mean = xs => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
  /* Competition rank, 1 = best; ties share the better rank. */
  function rankOf(values, i, higherIsBetter) {
    const v = values[i];
    return 1 + values.filter(x => (higherIsBetter ? x > v : x < v)).length;
  }

  function lobbyStats(lobby) {
    const P = lobby.p, i = lobby.me, me = P[i];
    const souls = P.map(p => p[1]), ka = P.map(p => p[2] + p[4]), deaths = P.map(p => p[3]);
    const dmg = P.map(p => p[5]), heal = P.map(p => p[6]);
    const ranks = {
      souls: rankOf(souls, i, true), dmg: rankOf(dmg, i, true), ka: rankOf(ka, i, true),
      deaths: rankOf(deaths, i, false), heal: rankOf(heal, i, true),
    };
    const ratio = {
      souls: me[1] / Math.max(1, mean(souls)),
      dmg: dmg.some(x => x > 0) ? me[5] / Math.max(1, mean(dmg)) : null,
      ka: (me[2] + me[4] + 1) / (mean(ka) + 1),
      deaths: (mean(deaths) + 1) / (me[3] + 1),   // inverted: higher is better
    };
    const tags = [];
    if (ranks.souls <= 3) tags.push('farmer');
    if (ratio.dmg != null && ranks.dmg <= 3) tags.push('damage');
    if (ranks.ka <= 3) tags.push('playmaker');
    if (ranks.deaths <= 2) tags.push('survivor');
    // Healing only counts when it is real healing, not 100 HP of incidental lifesteal.
    if (ranks.heal <= 2 && me[6] >= 1.5 * mean(heal) && me[6] > 0) tags.push('support');
    const placement = mean([ranks.souls, ranks.dmg, ranks.ka, ranks.deaths]);
    return { ranks, ratio, tags, placement, size: P.length };
  }

  // ---------------------------------------------------------------- performance vs your hero history

  /* Returns Map(matchId -> {score, z, base}) for every match in `targets` that has a lobby and
     enough other games on its hero in `pool`. Leave-one-out: a game is never part of its own
     baseline, so a single monster game can't drag its own score toward zero.
     details (optional): { matchId: compactMatchDetail } adds 'farm' for the games that have one; the
     rest just score on the four lobby stats, since a null stat is left out of the mean. */
  function perfScores(pool, lobbies, targets, details) {
    const feat = new Map();
    for (const m of pool) {
      const L = lobbies[m.id];
      if (!L) continue;
      const r = Object.assign({ farm: farmRatio(details && details[m.id]) }, lobbyStats(L).ratio);
      const f = {};
      for (const k of METRICS) f[k] = r[k] == null ? null : Math.log(Math.max(r[k], 0.01));
      feat.set(m.id, { hero: m.hero, f });
    }
    const byHero = new Map();
    for (const [id, x] of feat) {
      if (!byHero.has(x.hero)) byHero.set(x.hero, []);
      byHero.get(x.hero).push(id);
    }
    const out = new Map();
    for (const m of targets || pool) {
      const me = feat.get(m.id);
      if (!me) continue;
      const others = (byHero.get(m.hero) || []).filter(id => id !== m.id);
      if (others.length < MIN_HERO_GAMES - 1) continue;
      const z = {};
      for (const k of METRICS) {
        if (me.f[k] == null) { z[k] = null; continue; }
        const xs = others.map(id => feat.get(id).f[k]).filter(v => v != null);
        if (xs.length < MIN_HERO_GAMES - 1) { z[k] = null; continue; }
        const mu = mean(xs);
        const sd = Math.max(SD_FLOOR, Math.sqrt(mean(xs.map(v => (v - mu) ** 2))));
        // Clamp: with small baselines one freak stat (a 1-death game) can hit z=6 and drown
        // the other three. +-3 still reads as 'exceptional' without owning the average.
        z[k] = Math.max(-Z_CAP, Math.min(Z_CAP, (me.f[k] - mu) / sd));
      }
      const zs = METRICS.map(k => z[k]).filter(v => v != null);
      out.set(m.id, { score: mean(zs), z, base: others.length });
    }
    return out;
  }

  function classify(match, perf) {
    if (!perf) return null;
    const well = perf.score >= 0;
    return match.won ? (well ? 'earned' : 'passenger') : (well ? 'unlucky' : 'rough');
  }

  // ---------------------------------------------------------------- windows

  /* Ranked games since the last >45-day hole. Valve's ranked data only carries ranked_delta from
     the current system onward, and a long break is where "your season" honestly restarts. */
  function seasonOf(ranked) {
    let start = 0;
    for (let i = 1; i < ranked.length; i++) if (ranked[i].t - ranked[i - 1].t > SEASON_GAP_S) start = i;
    return ranked.slice(start);
  }
  function sessionOf(ranked) {
    if (!ranked.length) return [];
    let start = ranked.length - 1;
    while (start > 0 && ranked[start].t - (ranked[start - 1].t + ranked[start - 1].dur) < SESSION_GAP_S) start--;
    return ranked.slice(start);
  }

  /* -> { cur, prev, label, prevLabel } as arrays of matches (ascending). */
  function windowsFor(kind, ranked) {
    const season = seasonOf(ranked);
    if (kind === 'session') {
      const cur = sessionOf(season);
      const before = season.slice(0, season.length - cur.length);
      return { cur, prev: before.slice(-COMPARE_N), label: 'Last session', prevLabel: 'the ' + Math.min(COMPARE_N, before.length) + ' games before' };
    }
    if (kind === 'last20') {
      const cur = season.slice(-COMPARE_N);
      const before = season.slice(0, season.length - cur.length);
      return { cur, prev: before.slice(-COMPARE_N), label: 'Last ' + cur.length + ' games', prevLabel: 'the ' + Math.min(COMPARE_N, before.length) + ' before' };
    }
    const half = Math.floor(season.length / 2);
    return { cur: season.slice(half), prev: season.slice(0, half), label: 'Second half of the season', prevLabel: 'the first half', all: season };
  }

  /* Badge -> a linear subrank index (6 subranks per tier) so averages and differences mean
     something: Seeker 6 -> Acolyte 1 is one step, not five. */
  const ladder = b => (b == null || b <= 0 ? null : Math.floor(b / 10) * 6 + (b % 10));

  function summarize(games, perf, lobbies) {
    const q = { earned: 0, unlucky: 0, passenger: 0, rough: 0 };
    let classified = 0, scoreSum = 0, net = 0, hasDelta = 0;
    const lobbyLadder = [], scores = [];
    for (const m of games) {
      const L = lobbies && lobbies[m.id];
      if (L && ladder(L.avgBadge) != null) lobbyLadder.push(ladder(L.avgBadge));
      const p = perf.get(m.id);
      const c = classify(m, p);
      if (c) { q[c]++; classified++; scoreSum += p.score; scores.push(p.score); }
      if (m.delta != null) { net += m.delta; hasDelta++; }
    }
    const wins = games.filter(m => m.won).length;
    return {
      n: games.length, wins, losses: games.length - wins,
      winRate: games.length ? wins / games.length : null,
      net, hasDelta, q, classified,
      meanScore: classified ? scoreSum / classified : null,
      // Sample SD of the per-game Form scores (n − 1): the spread behind form's standard error.
      scoreSd: classified > 1 ? Math.sqrt(scores.reduce((s, x) => s + (x - scoreSum / classified) ** 2, 0) / (classified - 1)) : null,
      roughRate: classified ? q.rough / classified : null,
      lobby: lobbyLadder.length ? mean(lobbyLadder) : null,
    };
  }

  /* One rank point "unit" = a typical single-game swing. Over n coin-flip games the net is a sum
     of n swings of about ±unit, so its standard error is unit·√n (see verdict()). */
  function rankUnit(ranked) {
    const xs = ranked.map(m => Math.abs(m.delta || 0)).filter(x => x > 0).sort((a, b) => a - b);
    return xs.length ? xs[Math.floor(xs.length / 2)] : 300;
  }

  /* Lobby-relative scores have a known bias: climbing puts you in better lobbies, so the same
     play places lower. When the average lobby got >= TOUGHER_STEP subranks harder, a dip in
     form/consistency is reported but not counted against you — holding level against better
     players is not slipping. */
  const TOUGHER_STEP = 3;

  /* -1, 0 or 1: does `shift` clear NOISE_Z standard errors? `good` is the sign that counts as up
     (rough games: fewer is better, so good = -1). se 0 means no spread to judge it by: flat. */
  const beyondNoise = (shift, se, good) => !(se > 0) || Math.abs(shift) < NOISE_Z * se ? 0 : Math.sign(shift) * good;

  /* Each signal is compared against its own standard error, never a fixed step:
     - rank: net points over n ranked games vs unit·√n (n swings of about ±unit at a true 50%).
     - form: mean Form shift vs the standard error of a mean (sd/√n, or both windows' combined
       when there is a window before; Form is 0 for a usual game by construction otherwise).
     - consistency: rough-game rate shift vs the pooled two-proportion (binomial) standard error.
     A signal with fewer than VERDICT_MIN_N games has dir null ("not enough games"). */
  function verdict(cur, prev, unit) {
    const sig = (dir, text, detail) => ({ dir, text, detail });
    const signals = [];
    const lobbyShift = prev && cur.lobby != null && prev.lobby != null ? cur.lobby - prev.lobby : null;
    const tougher = lobbyShift != null && lobbyShift >= TOUGHER_STEP;
    const enough = s => !!s && s.classified >= VERDICT_MIN_N;

    // 1. Rank — the outcome. Only needs the current window.
    if (cur.hasDelta >= VERDICT_MIN_N) {
      const dir = beyondNoise(cur.net, unit * Math.sqrt(cur.hasDelta), 1);
      signals.push(sig(dir, 'rank', { net: cur.net, wins: cur.wins, losses: cur.losses }));
    } else if (cur.hasDelta) signals.push(sig(null, 'rank', { net: cur.net, wins: cur.wins, losses: cur.losses }));
    else signals.push(sig(null, 'rank', { wins: cur.wins, losses: cur.losses }));

    // 2. Form — how you played vs your usual, compared with the window before.
    if (enough(cur)) {
      const hasRef = enough(prev);
      const ref = hasRef ? prev.meanScore : 0;
      const shift = cur.meanScore - ref;
      const se = Math.sqrt(cur.scoreSd ** 2 / cur.classified + (hasRef ? prev.scoreSd ** 2 / prev.classified : 0));
      signals.push(sig(beyondNoise(shift, se, 1), 'form', { score: cur.meanScore, ref, shift, hasRef }));
    } else signals.push(sig(null, 'form', { classified: cur.classified }));

    // 3. Consistency — fewer rough games is improvement even before it shows as wins.
    if (enough(cur) && enough(prev)) {
      const shift = cur.roughRate - prev.roughRate;
      const p = (cur.q.rough + prev.q.rough) / (cur.classified + prev.classified);
      const se = Math.sqrt(p * (1 - p) * (1 / cur.classified + 1 / prev.classified));
      signals.push(sig(beyondNoise(shift, se, -1), 'consistency', { rate: cur.roughRate, ref: prev.roughRate, rough: cur.q.rough, of: cur.classified }));
    } else signals.push(sig(null, 'consistency', { rate: cur.roughRate, rough: cur.q.rough, of: cur.classified }));

    if (tougher) for (const s of signals) {
      if (s.text !== 'rank' && s.dir === -1) { s.dir = 0; s.detail.tougher = true; }
    }
    const known = signals.filter(s => s.dir != null);
    const total = known.reduce((s, x) => s + x.dir, 0);
    let call = 'holding';
    if (known.length === 0 || cur.n === 0) call = 'unknown';
    else if (total >= 2 || (total >= 1 && known.length === 1)) call = 'improving';
    // Up in rank AND keeping pace in lobbies that got clearly harder: that is improvement.
    else if (tougher && signals[0].dir === 1 && known.every(s => s.dir >= 0)) call = 'improving';
    else if (total <= -2 || (total <= -1 && known.length === 1)) call = 'slipping';
    const confidence = cur.n < 5 || known.length < 2 ? 'low' : cur.n < 10 ? 'medium' : 'high';
    return { call, signals, confidence, lobbyShift, tougher };
  }

  // ---------------------------------------------------------------- series & breakdowns

  function rankSeries(season) {
    let cum = 0;
    return season.filter(m => m.delta != null).map(m => {
      cum += m.delta;
      return { id: m.id, t: m.t, cum, delta: m.delta, badge: m.badge, won: m.won, hero: m.hero };
    });
  }

  /* How fast you have been climbing, from the divisions you actually moved through. Rank points
     do not convert to divisions at a fixed rate (division changes came after 600 to 1,900 net points
     in real histories), so this never predicts points: it measures divisions per game over your last
     RANK_FC_N ranked games, and only calls a direction when both halves of that window agree.
     ranked: ranked matches (mode 'ranked', not calibration), oldest first. */
  const RANK_FC_N = 40, RANK_FC_MIN = 15;
  const TOP_TIER = TIER_NAMES.length - 1;   // Eternus: no rank above it
  const nextBadge = b => b == null || b <= 0 || (Math.floor(b / 10) >= TOP_TIER && b % 10 >= 6) ? null
    : b % 10 >= 6 ? (Math.floor(b / 10) + 1) * 10 + 1 : b + 1;

  /* Where a player stands, so no screen assumes a rank: 'ranked' (has a badge), 'calibrating' (ranked
     games so far are placement games: no badge yet; placed = Valve's counter on the latest one) or
     'unranked' (no ranked games at all). ranked: ranked matches oldest first; badge: current badge. */
  function rankStatus(ranked, badge) {
    if (badge > 0) return { state: 'ranked', badge, top: Math.floor(badge / 10) >= TOP_TIER };
    const rk = (ranked || []).filter(m => m.mode === 'ranked');
    if (!rk.length) return { state: 'unranked', badge: null };
    return { state: 'calibrating', badge: null, placed: rk[rk.length - 1].calib || rk.filter(m => m.calib).length };
  }
  /* Which rank the Heroes comparison is against: the next tier up ('next'), your own at Eternus ('top':
     nobody is above you), or Initiate before you have a rank ('entry'). */
  function roadTier(badge) {
    const t = badge > 0 ? Math.floor(badge / 10) : 0;
    return t <= 0 ? { tier: 1, kind: 'entry' } : t >= TOP_TIER ? { tier: TOP_TIER, kind: 'top' } : { tier: t + 1, kind: 'next' };
  }
  function rankForecast(ranked) {
    const rows = (ranked || []).filter(m => m.mode === 'ranked' && !m.calib && m.badge > 0).slice(-RANK_FC_N);
    const n = rows.length;
    if (n < RANK_FC_MIN) return { call: 'thin', n, need: RANK_FC_MIN - n };
    const L = rows.map(m => ladder(m.badge));
    const slope = (a, b) => (L[b] - L[a]) / Math.max(1, b - a);
    const mid = Math.floor(n / 2), s1 = slope(0, mid), s2 = slope(mid, n - 1);
    const gain = L[n - 1] - L[0], wins = rows.filter(m => m.won).length;
    const base = { n, gain, from: rows[0].badge, to: rows[n - 1].badge, now: rows[n - 1].badge, next: nextBadge(rows[n - 1].badge), winRate: wins / n };
    if (gain > 0 && s1 > 0 && s2 > 0) {
      const per = (n - 1) / gain, hi = 1 / Math.min(s1, s2), lo = 1 / Math.max(s1, s2);
      return { ...base, call: 'climbing', perDivision: per, range: [Math.round(Math.min(lo, per)), Math.round(Math.max(hi, per))] };
    }
    if (gain <= 0 && s1 <= 0 && s2 <= 0) return { ...base, call: gain < 0 ? 'sliding' : 'flat' };
    return { ...base, call: 'mixed' };
  }

  /* Where your rank is heading after 20 / 50 / 100 more ranked games. Backtested 2026-11-08 on 27 players'
     Season 1 ranked games, training on all but one player and testing on that one: carrying your recent pace forward was the
     worst guess (off by 2.44 steps after 50 games, vs 2.14 for "no change"); the lobbies' average rank didn't help (if anything
     it pointed the wrong way); your win rate over the last OUTLOOK_N ranked games, pulled toward 50% by OUTLOOK_K games, was best
     (1.74). Steps per game = OUTLOOK_DRIFT + OUTLOOK_STEP × (2 × win rate − 1). OUTLOOK_DRIFT is the climb Season 1 players
     had even at 50% (demotion shields stop some drops); Season 2 has fewer shields, so refit it once Season 2 has games.
     OUTLOOK_BAND: the middle 60% of real outcomes around the guess, in steps. Clamped to Initiate 1 .. Eternus 6. */
  /* LANE_END: the one early-game checkpoint (#3). The laning phase ends at 9:00 in the game (owner, 2026-11-07),
     so every "early" number reads it: early deaths count d[0] < LANE_END (a death at 8:59 counts, 9:00 doesn't),
     lane and farm comparisons read the last snapshot at or before it. Before #3 deaths used 10:00 and farm 12:00,
     so the player saw three different moments. 9:00 is also where the proven lane rule (lane_souls, +12.3 win-rate
     points on 63k matches) is read, and the win model already separates games there (AUC 0.72 at 9:00, 0.75 at 12:00). */
  const LANE_END = 540;
  const RANK_PROJ_AT = [20, 50, 100];
  const OUTLOOK_N = 40, OUTLOOK_K = 20, OUTLOOK_DRIFT = 0.0345, OUTLOOK_STEP = 0.0921;
  const OUTLOOK_BAND = {"20":[-0.94,1.31],"50":[-1.73,1.58],"100":[-2.68,2.08]};
  const unladder = L => Math.floor((L - 1) / 6) * 10 + ((L - 1) % 6) + 1;
  function rankOutlook(ranked, at) {
    const rows = (ranked || []).filter(m => m.mode === 'ranked' && !m.calib && m.badge > 0).slice(-OUTLOOK_N);
    const n = rows.length;
    if (n < RANK_FC_MIN) return null;
    const wins = rows.filter(m => m.won).length, wr = (wins + OUTLOOK_K / 2) / (n + OUTLOOK_K);
    const per = OUTLOOK_DRIFT + OUTLOOK_STEP * (2 * wr - 1);
    const now = rows[n - 1].badge, L0 = ladder(now);
    const land = L => unladder(Math.max(7, Math.min(TOP_TIER * 6 + 6, Math.round(L))));
    const steps = (at || RANK_PROJ_AT).map(g => {
      const band = OUTLOOK_BAND[g] || [0, 0], mid = L0 + per * g;
      return { games: g, badge: land(mid), lo: land(mid + band[0]), hi: land(mid + band[1]) };
    });
    const nt = Math.floor(now / 10) + 1;
    const tierUp = per > 0 && nt <= TOP_TIER ? { badge: nt * 10 + 1, games: Math.ceil((ladder(nt * 10 + 1) - L0) / per) } : null;
    return { n, wins, wr, per, now, steps, tierUp, dir: per > 0.005 ? 1 : per < -0.005 ? -1 : 0 };
  }

  /* The rank you played at in each match, for the Matches list and the match page. A ranked game: its own badge
     ('ranked'). A placement game before you had a badge: 'placement'. An unranked game (or a ranked one with no
     badge on record): your latest ranked badge before it ('before'), or nothing if you had none yet.
     ms: matches, any order. -> Map(id -> { badge, kind }) */
  function matchRanks(ms) {
    const out = new Map();
    let last = null;
    for (const m of (ms || []).slice().sort((a, b) => a.t - b.t)) {
      if (m.mode === 'ranked' && m.badge > 0) { last = m.badge; out.set(m.id, { badge: m.badge, kind: 'ranked' }); continue; }
      if (m.mode === 'ranked' && m.calib) { out.set(m.id, { badge: null, kind: 'placement' }); continue; }
      out.set(m.id, last ? { badge: last, kind: 'before' } : { badge: null, kind: null });
    }
    return out;
  }

  /* ---- everyone in a match: their rank and how they do on the hero they played ----
     deadlock-api has no per-player rank inside a match, only each player's rank after their latest ranked
     game (/v1/players/rank). That IS their rank in this match when this was their latest ranked game (then the
     rank they entered it with) or they haven't played ranked since; otherwise it's their rank now. */
  function playerRankAt(row, match) {
    if (!row || !(row.badge > 0)) return null;
    const lm = row.last_match;
    if (lm && lm.match_id === match.id && lm.player_rank_initial_display_rank > 0) return { badge: lm.player_rank_initial_display_rank, exact: true };
    return { badge: row.badge, exact: !!(lm && lm.start_time <= match.t) };
  }
  /* The average of some badges, as a badge (averaged on the subrank ladder). Null without any. */
  function avgBadge(badges) {
    const xs = (badges || []).filter(b => b > 0).map(ladder);
    return xs.length ? unladder(Math.round(mean(xs))) : null;
  }
  /* One player's record on one hero from /v1/players/hero-stats rows (all their heroes), compacted:
     { n, wins, share (of all their games), k, d, a (per game) } or null if they have none on it. */
  function heroRecord(rows, hero) {
    const all = rows || [], h = all.find(x => x.hero_id === hero);
    const total = all.reduce((t, x) => t + (x.matches_played || 0), 0);
    if (!h || !h.matches_played) return null;
    const n = h.matches_played, per = k => Math.round((h[k] || 0) / n * 10) / 10;
    return { n, wins: h.wins || 0, share: total ? n / total : 0, k: per('kills'), d: per('deaths'), a: per('assists') };
  }
  /* Tags for a player on their hero, Statlocker-style but only from counts that mean something:
     win rate is pulled toward 50% by TAG_K games before it can earn a tag. -> { adj, tags: [{ id, label }] } */
  const TAG_K = 20;
  function heroTags(rec) {
    if (!rec) return { adj: null, tags: [{ id: 'first', label: 'First game on it' }] };
    const adj = (rec.wins + TAG_K * 0.5) / (rec.n + TAG_K), tags = [];
    if (rec.n < 5) tags.push({ id: 'new', label: 'New on it' });
    else if (rec.share >= 0.6 && rec.n >= 50) tags.push({ id: 'otp', label: 'One-trick' });
    else if (rec.share >= 0.3 && rec.n >= 30) tags.push({ id: 'main', label: 'Main' });
    if (rec.n >= 200) tags.push({ id: 'vet', label: rec.n >= 500 ? '500+ games' : '200+ games' });
    if (rec.n >= 20 && adj >= 0.56) tags.push({ id: 'wins', label: 'Wins a lot on it' });
    if (rec.n >= 20 && adj <= 0.44) tags.push({ id: 'loses', label: 'Loses a lot on it' });
    return { adj, tags };
  }

  /* ---- match tags: what a game was, in a word or two, like the heroes' own plaques ----
     Every rule is against that match's lobby (or your lane opponents, or your own games on the hero), so a
     tag means the same at Initiate and Eternus and on any hero. A game can earn many; views show the top
     few by weight. tone: 'good' | 'bad' | 'neutral'. Lobby row: [team, souls, k, d, a, dmg, heal, hero, obj,
     dmgTaken, lastHits, denies, mvp, lane, accuracy, account]. */
  const MATCH_TAGS = {
    comeback: ['Comeback', 'good', 95, 'Won after your team’s win chance fell to 25% or less'],
    mvp: ['MVP', 'good', 92, 'Valve named you MVP: 1st in the lobby'],
    untouchable: ['Untouchable', 'good', 90, 'No deaths in a game of 15+ minutes'],
    thrown: ['Thrown', 'bad', 88, 'Lost after your team’s win chance reached 75% or more'],
    unstoppable: ['Unstoppable', 'good', 86, '5+ kills in a row without dying'],
    hardcarry: ['Hard-Carry', 'good', 80, 'Won as your team’s clear #1 by impact (1.3+ of an average teammate)'],
    best: ['Career-Best', 'good', 76, 'More souls than any of your 10+ earlier games on this hero'],
    fed: ['Feeding', 'bad', 72, '10+ deaths, or the most in the lobby with 8+'],
    glass: ['Glass-Cannon', 'neutral', 66, 'Top-2 damage and top-2 deaths in the lobby'],
    onfire: ['On-Fire', 'good', 62, 'Form +1.0 or better: a clearly better game than your usual on this hero'],
    lonewolf: ['Lone-Wolf', 'good', 60, 'Lost, but your team’s clear #1 by impact'],
    executioner: ['Executioner', 'good', 56, 'Most kills in the lobby (8+)'],
    offday: ['Off-Day', 'bad', 55, 'Form −1.0 or worse: a clearly worse game than your usual on this hero'],
    heavy: ['Heavy-Hitter', 'good', 52, 'Most hero damage in the lobby'],
    bully: ['Lane-Bully', 'good', 50, '25%+ more souls than your lane opponents at 9:00'],
    farmer: ['Farmer', 'good', 50, 'Most souls in the lobby'],
    healer: ['Healer', 'good', 50, 'Most healing in the lobby (3,000+, 1.5× the lobby average)'],
    caught: ['Caught-Out', 'bad', 46, '3+ deaths within 5s of first taking damage'],
    playmaker: ['Playmaker', 'good', 45, 'Most kills + assists in the lobby'],
    demolisher: ['Demolisher', 'good', 45, 'Most objective damage in the lobby'],
    starved: ['Starved', 'bad', 44, 'Under 70% of the lobby’s average souls'],
    rough: ['Rough-Start', 'bad', 42, '3+ deaths to 9:00'],
    bullied: ['Out-Laned', 'bad', 40, '20%+ fewer souls than your lane opponents at 9:00'],
    survivor: ['Survivor', 'good', 40, 'Fewest deaths in the lobby (3 or fewer)'],
    sharp: ['Sharpshooter', 'good', 38, 'Best accuracy in the lobby'],
    frontline: ['Frontline', 'neutral', 35, 'Took the most damage in the lobby'],
    jungler: ['Jungler', 'good', 34, 'Most jungle souls in the lobby'],
    stomp: ['Stomp', 'good', 30, 'Won in under 20 minutes'],
    stomped: ['Stomped', 'bad', 30, 'Lost in under 20 minutes'],
    treasure: ['Treasure-Hunter', 'neutral', 25, 'Most box + treasure souls in the lobby'],
    marathon: ['Marathon', 'neutral', 24, 'A 45+ minute game'],
    denier: ['Denier', 'neutral', 20, 'Most denies in the lobby (10+)'],
  };
  /* x: { m (match), L (v2 lobby), D (match detail, optional), form (perf score, optional),
     wp ([{ t, p }] your team's win chance, optional), past (earlier matches on the same hero, optional) }
     -> [{ id, label, tone, w, why }] strongest first. */
  function matchTags(x) {
    const { m, L, D } = x, out = [];
    const add = id => { const t = MATCH_TAGS[id]; out.push({ id, label: t[0], tone: t[1], w: t[2], why: t[3] }); };
    if (L && L.v === LOBBY_V) {
      const P = L.p, i = L.me, me = P[i], g = gameRole(L, m.won);
      const col = k => P.map(p => p[k]), most = (k, hi) => rankOf(col(k), i, hi !== false) === 1;
      const avg = k => mean(col(k));
      if (me[12] === 1) add('mvp');
      if (m.dur >= 900 && me[3] === 0) add('untouchable');
      else if (most(3, false) && me[3] <= 3) add('survivor');
      if (me[3] >= 10 || (most(3) && me[3] >= 8)) add('fed');
      if (g && m.won && g.teamRank === 1 && g.impact >= 1.3) add('hardcarry');
      if (g && !m.won && g.teamRank === 1 && g.impact >= 1.3) add('lonewolf');
      if (most(2) && me[2] >= 8) add('executioner');
      if (rankOf(P.map(p => p[2] + p[4]), i, true) === 1) add('playmaker');
      if (most(5)) add('heavy');
      if (rankOf(col(5), i, true) <= 2 && rankOf(col(3), i, true) <= 2 && me[3] >= 5) add('glass');
      if (most(1)) add('farmer');
      else if (me[1] < 0.7 * avg(1)) add('starved');
      if (most(6) && me[6] >= 3000 && me[6] >= 1.5 * avg(6)) add('healer');
      if (most(8) && me[8] > 0) add('demolisher');
      if (most(9) && me[9] > 0) add('frontline');
      if (most(14) && me[14] > 0) add('sharp');
      if (most(11) && me[11] >= 10) add('denier');
    }
    if (m.dur && m.dur < 1200) add(m.won ? 'stomp' : 'stomped');
    if (m.dur >= 2700) add('marathon');
    if (x.form != null) { if (x.form >= 1) add('onfire'); else if (x.form <= -1) add('offday'); }
    if (D && D.v === DETAIL_V) {
      const me = meOf(D);
      if (me) {
        // kills in a row: your kills are other players' deaths with your slot as the killer
        const kills = D.players.filter(p => p.team !== me.team).flatMap(p => (p.deaths || []).filter(d => d[1] === me.slot).map(d => d[0]));
        const ev = [...kills.map(t => [t, 1]), ...(me.deaths || []).map(d => [d[0], -1])].sort((a, b) => a[0] - b[0]);
        let run = 0, best = 0;
        for (const [, k] of ev) { run = k > 0 ? run + 1 : 0; best = Math.max(best, run); }
        if (best >= 5) add('unstoppable');
        if ((me.deaths || []).filter(d => d[4] > 0 && d[4] <= FAST_DEATH_S).length >= 3) add('caught');
        if ((me.deaths || []).filter(d => d[0] < LANE_END).length >= 3) add('rough');
        if (D.dur >= LANE_END) {
          const mine = snapAtT(me, LANE_END), opps = D.players.filter(p => p.team !== me.team && p.lane === me.lane).map(p => snapAtT(p, LANE_END)).filter(Boolean);
          if (mine && opps.length) { const o = mean(opps.map(q => q[1])); if (o > 0 && mine[1] >= 1.25 * o) add('bully'); else if (o > 0 && mine[1] <= 0.8 * o) add('bullied'); }
        }
        const last = p => p.snaps.length ? p.snaps[p.snaps.length - 1] : null, lasts = D.players.map(last).filter(Boolean), ml = last(me);
        if (ml && lasts.length > 1) {
          if (ml[7] > 0 && ml[7] >= Math.max(...lasts.map(q => q[7]))) add('jungler');
          const tr = q => (q[9] || 0) + (q[10] || 0);
          if (tr(ml) > 0 && tr(ml) >= Math.max(...lasts.map(tr))) add('treasure');
        }
      }
    }
    if (x.wp && x.wp.length) {
      const ps = x.wp.map(q => q.p);
      if (m.won && Math.min(...ps) <= 0.25) add('comeback');
      if (!m.won && Math.max(...ps) >= 0.75) add('thrown');
    }
    if (x.past && x.past.length >= 10 && m.souls > Math.max(...x.past.map(q => q.souls || 0))) add('best');
    return out.sort((a, b) => b.w - a.w);
  }

  /* Matches tab: totals for a list of matches (any order). net/ranked only count games with a rank delta. */
  function matchTotals(ms) {
    const n = ms.length, wins = ms.filter(m => m.won).length, rk = ms.filter(m => m.delta != null);
    const avg = k => n ? ms.reduce((s, m) => s + (m[k] || 0), 0) / n : null;
    return { n, wins, losses: n - wins, winRate: n ? wins / n : null, k: avg('k'), d: avg('d'), a: avg('a'), souls: avg('souls'),
      ranked: rk.length, net: rk.reduce((s, m) => s + m.delta, 0) };
  }
  /* Matches grouped by local calendar day, newest day first, each with its totals. ms: newest first. */
  function matchDays(ms) {
    const out = [], key = t => { const d = new Date(t * 1000); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
    for (const m of ms) {
      const k = key(m.t), last = out[out.length - 1];
      if (last && last.key === k) last.games.push(m); else out.push({ key: k, t: m.t, games: [m] });
    }
    for (const g of out) g.tot = matchTotals(g.games);
    return out;
  }

  function heroBreakdown(games, perf) {
    const by = new Map();
    for (const m of games) {
      if (!by.has(m.hero)) by.set(m.hero, []);
      by.get(m.hero).push(m);
    }
    return [...by].map(([hero, ms]) => {
      const s = summarize(ms, perf);
      const scored = ms.filter(m => perf.has(m.id));
      // Recent form on this hero: last 5 scored games vs the rest.
      let trend = null;
      if (scored.length >= 8) {
        const recent = mean(scored.slice(-5).map(m => perf.get(m.id).score));
        const earlier = mean(scored.slice(0, -5).map(m => perf.get(m.id).score));
        trend = recent - earlier;
      }
      return { hero, games: ms.length, ...s, ready: scored.length > 0, trend };
    }).sort((a, b) => b.games - a.games);
  }

  /* Heroes tab topline: your best hero, the one to park while you climb, and a few tidbits, over the
     last HERO_INS_DAYS days. Win rates are shrunk toward your overall rate by HERO_INS_K games
     ((wins + K·overall) / (games + K)), so a 4–0 hero can't top a 30–20 one. A hero needs
     HERO_INS_MIN games to be named best or avoid. ms: matches (any mode), perf: perfScores map. */
  const HERO_INS_DAYS = 90, HERO_INS_MIN = 10, HERO_INS_K = 10, HERO_INS_GAP = 0.05;
  function heroInsights(ms, perf, now) {
    const recent = (ms || []).filter(m => now - m.t <= HERO_INS_DAYS * 86400);
    const n = recent.length;
    if (!n) return { n, days: HERO_INS_DAYS, base: null, rows: [], best: null, avoid: null, mostPts: null, drain: null, rising: null, most: null };
    const base = recent.filter(m => m.won).length / n;
    /* Each hero's group for the picker: 'climb' (shrunk rate 2+ pts over your overall), 'park' (5+ pts under
       and shrunk under), 'steady', or 'few' (under HERO_INS_MIN games). Sorted best first by shrunk rate. */
    const rows = heroBreakdown(recent, perf || new Map()).map(h => {
      const adj = (h.wins + HERO_INS_K * base) / (h.games + HERO_INS_K);
      const group = h.games < HERO_INS_MIN ? 'few' : adj >= base + 0.02 ? 'climb' : h.winRate <= base - HERO_INS_GAP && adj < base ? 'park' : 'steady';
      return Object.assign(h, { adj, group });
    }).sort((a, b) => b.adj - a.adj || b.games - a.games);
    const pool = rows.filter(h => h.games >= HERO_INS_MIN);
    const top = (xs, f) => xs.length ? xs.reduce((a, b) => f(b) > f(a) ? b : a) : null;
    const bestC = top(pool, h => h.adj), best = bestC && bestC.adj > base ? bestC : null;
    const avoidC = top(pool.filter(h => h !== best), h => -h.adj);
    const avoid = avoidC && avoidC.winRate <= base - HERO_INS_GAP && avoidC.adj < base ? avoidC : null;
    const ranked = rows.filter(h => h.hasDelta >= 5);
    const mp = top(ranked, h => h.net), dr = top(ranked, h => -h.net);
    const rs = top(rows.filter(h => h.trend != null), h => h.trend);
    return { n, days: HERO_INS_DAYS, base, rows, best, avoid,
      mostPts: mp && mp.net > 0 ? mp : null,
      drain: dr && dr.net < 0 && dr !== avoid ? dr : null,
      rising: rs && rs.trend >= 0.2 ? rs : null,
      most: top(rows, h => h.games) };
  }

  function badgeName(badge, tiers) {
    if (badge == null) return 'Unranked';
    const tier = Math.floor(badge / 10), sub = badge % 10;
    const name = (tiers && tiers[tier]) || TIER_NAMES[tier] || 'Tier ' + tier;
    return sub ? name + ' ' + sub : name;
  }

  // ---------------------------------------------------------------- small helpers

  const fmtInt = n => String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const wl = ms => { const w = ms.filter(m => m.won).length; return { w, l: ms.length - w }; };

  // ---------------------------------------------------------------- benchmark

  /* You vs better players on the same hero, minute for minute. End-of-game averages are useless
     here: win rate is ~50% at every rank and Phantom lobbies' totals look like Sentinel's because
     their games are shorter. Matched game times do separate them, but only from Phantom up
     (Sentinel → Emissary moved ~1% per tier when checked on 2026-10-21), so the reference is
     Phantom+ and your own bracket is shown as the baseline.
     Window per hero: games since the last big patch; under BENCH_MIN_PATCH of them it widens to
     BENCH_WIDE_DAYS and says so; under MIN_HERO_GAMES even then, the hero isn't benchmarked.
     A gap is only called when it beats 2 standard errors of YOUR mean (the reference averages
     thousands of games, so its own error is negligible) and is at least 5%. */
  const BENCH_MIN_PATCH = 8;
  const BENCH_WIDE_DAYS = 60;
  const BENCH_TIMES = [900, 1200, 1800];   // 30 min only counts games that lasted that long
  const BENCH_REL_FLOOR = 0.05;
  /* Each stat = the curve's fields summed. Lane and jungle souls each come in two parts (creep
     kills + the orbs you secure); those parts sum, with death losses, to net worth. Their SDs are
     added, not combined in quadrature, which errs towards calling fewer gaps. */
  const BENCH_STATS = [
    { key: 'souls', label: 'Souls', f: ['net_worth'], higher: true },
    { key: 'lane', label: 'Lane souls', f: ['gold_lane_creep', 'gold_lane_creep_orbs'], higher: true },
    { key: 'jungle', label: 'Jungle souls', f: ['gold_neutral_creep', 'gold_neutral_creep_orbs'], higher: true },
    { key: 'obj', label: 'Objective damage', f: ['boss_damage'], higher: true },
    { key: 'dmg', label: 'Hero damage', f: ['player_damage'], higher: true },
    { key: 'deaths', label: 'Deaths', f: ['deaths'], higher: false },
    { key: 'kills', label: 'Kills', f: ['kills'], higher: true },
    { key: 'assists', label: 'Assists', f: ['assists'], higher: true },
  ];

  /* The latest big-patch day at or before `now`, from /v1/patches/big-days (ISO strings). */
  function lastBigPatch(days, now) {
    const ts = (days || []).map(d => Date.parse(d) / 1000).filter(t => t <= now);
    return ts.length ? Math.max(...ts) : null;
  }

  /* Whole days, so the widened window (and the curve cache keyed on it) only moves once a day. */
  const benchWideFrom = now => Math.floor(now / 86400 - BENCH_WIDE_DAYS) * 86400;

  function benchWindow(games, hero, patchT, now) {
    const mine = games.filter(m => m.hero === hero);
    const wideFrom = benchWideFrom(now);
    if (patchT != null) {
      const n = mine.filter(m => m.t >= patchT).length;
      if (n >= BENCH_MIN_PATCH) return { hero, from: patchT, n, widened: false, spansPatch: false };
    }
    const from = patchT == null ? wideFrom : Math.min(patchT, wideFrom);
    const n = mine.filter(m => m.t >= from).length;
    if (n < MIN_HERO_GAMES) return null;
    return { hero, from, n, widened: true, spansPatch: patchT != null && from < patchT };
  }

  /* /v1/analytics/player-performance-curve (resolution=0) rows -> { [time]: { n, [stat]: [avg, sd] } }
     for BENCH_TIMES only. A few hundred bytes instead of ~20KB. */
  function compactCurve(rows) {
    const out = {};
    for (const r of rows || []) {
      if (!BENCH_TIMES.includes(r.game_time)) continue;
      const c = { n: r.samples || 0 };
      for (const s of BENCH_STATS) {
        c[s.key] = [s.f.reduce((x, f) => x + (r[f + '_avg'] || 0), 0), s.f.reduce((x, f) => x + (r[f + '_std'] || 0), 0)];
      }
      out[r.game_time] = c;
    }
    return out;
  }

  // ---------------------------------------------------------------- steam id

  /* Whatever the user pastes -> { account } (a 32-bit account id, what deadlock-api calls
     account_id / SteamID3) or { search } (a name to look up). Accepts a profile URL, SteamID64,
     [U:1:n], STEAM_0:x:y, a bare account id, or a persona name. */
  const STEAM64_BASE = 76561197960265728n;
  function parseSteamInput(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    let m = s.match(/steamcommunity\.com\/profiles\/(\d{17})/i) || s.match(/^(7656\d{13})$/);
    if (m) return { account: Number(BigInt(m[1]) - STEAM64_BASE) };
    m = s.match(/^\[?U:1:(\d+)\]?$/i);
    if (m) return { account: Number(m[1]) };
    m = s.match(/^STEAM_[0-5]:([01]):(\d+)$/i);
    if (m) return { account: Number(m[2]) * 2 + Number(m[1]) };
    m = s.match(/steamcommunity\.com\/id\/([^/?#]+)/i);
    if (m) return { search: decodeURIComponent(m[1]) };
    if (/^\d{1,10}$/.test(s) && Number(s) > 0 && Number(s) < 2 ** 32) return { account: Number(s) };
    return { search: s };
  }

  // ---------------------------------------------------------------- impact & game roles

  /* Every player's impact on their own team: their share of the team's souls, damage (or
     healing, whichever is bigger, so supports aren't invisible), kills + assists and objective
     damage, each relative to the team average (1.0 = an average teammate), minus a penalty for
     dying more than the team average. Team-relative on purpose: "did I carry THIS team" is
     about my five teammates, not the enemy's carry. */
  function lobbyImpact(L) {
    const P = L.p;
    const teams = [0, 1].map(t => P.map((p, i) => i).filter(i => P[i][0] === t));
    const out = P.map(() => null);
    for (const idx of teams) {
      if (!idx.length) continue;
      const avg = f => mean(idx.map(i => f(P[i])));
      const a = { souls: avg(p => p[1]), dmg: avg(p => p[5]), heal: avg(p => p[6]), ka: avg(p => p[2] + p[4]),
        obj: avg(p => p[8] || 0), d: avg(p => p[3]) };
      for (const i of idx) {
        const p = P[i];
        const r = {
          souls: p[1] / Math.max(1, a.souls),
          dmg: Math.max(p[5] / Math.max(1, a.dmg), a.heal > 0 ? 0.8 * p[6] / Math.max(1, a.heal) : 0),
          ka: (p[2] + p[4] + 1) / (a.ka + 1),
          obj: ((p[8] || 0) + 500) / (a.obj + 500),
          deaths: (p[3] + 1) / (a.d + 1),
        };
        const impact = 0.3 * r.souls + 0.3 * r.dmg + 0.25 * r.ka + 0.15 * r.obj - 0.25 * (r.deaths - 1);
        out[i] = { impact, r };
      }
      const order = idx.slice().sort((x, y) => out[y].impact - out[x].impact);
      order.forEach((i, k) => { out[i].teamRank = k + 1; out[i].teamSize = idx.length; });
    }
    return out;
  }

  const TAG2_LABEL = {
    mvp1: 'MVP', mvp2: '2nd MVP', mvp3: '3rd MVP', farm: 'Top farmer', dmg: 'Top damage',
    kills: 'Most kills', play: 'Playmaker', obj: 'Objective focus', heal: 'Healer', tank: 'Frontline',
    survivor: 'Survivor', fed: 'Feeding', stomp: 'Stomp', stomped: 'Stomped', long: 'Marathon',
  };

  /* The read on one game: your share of your own team ("#2 of 6") and any number of tags. Needs a
     v2 lobby. No verdict word (the old Carried / Passenger roles were retired, #11): team share does
     not predict the result (impact AUC 0.49, see "grounded reads"), and a support or tank low on the
     team's souls can still have played well. */
  function gameRole(L, won) {
    if (!L || L.v !== LOBBY_V) return null;
    const P = L.p, i = L.me, me = P[i];
    const imp = lobbyImpact(L)[i];
    const mvp = me[12] || 0;
    const top = (col, hi) => rankOf(P.map(p => p[col]), i, hi !== false) === 1;
    const tags = [];
    if (mvp >= 1 && mvp <= 3) tags.push('mvp' + mvp);
    if (top(1)) tags.push('farm');
    if (top(5)) tags.push('dmg');
    if (top(2)) tags.push('kills');
    if (rankOf(P.map(p => p[2] + p[4]), i, true) === 1) tags.push('play');
    if (top(8) && me[8] > 0) tags.push('obj');
    const heals = P.map(p => p[6]);
    if (top(6) && me[6] >= 3000 && me[6] >= 1.5 * mean(heals)) tags.push('heal');
    if (top(9) && me[9] > 0) tags.push('tank');
    if (top(3, false) && me[3] <= 3) tags.push('survivor');
    if (me[3] >= 10 || (top(3) && me[3] >= 8)) tags.push('fed');
    const dur = L.dur || 0;
    if (dur && dur < 20 * 60) tags.push(won ? 'stomp' : 'stomped');
    if (dur >= 45 * 60) tags.push('long');
    // lobbyFirst: Valve's own post-game MVP #1, the "1st in the lobby" shown in-game. Climb's impact
    // score is team-relative, so it doesn't rank across both teams; on 60 real games the two never agreed.
    return { tags, impact: imp.impact, teamRank: imp.teamRank, teamSize: imp.teamSize, r: imp.r, mvp, lobbyFirst: mvp === 1 };
  }

  /* Games read, Valve MVP (top 3) games and mean team share over a set of games, for the hero cards. */
  function roleSummary(games, lobbies) {
    let n = 0, impactSum = 0, mvp = 0;
    for (const m of games) {
      const g = gameRole(lobbies[m.id], m.won);
      if (!g) continue;
      n++; impactSum += g.impact;
      if (g.mvp >= 1 && g.mvp <= 3) mvp++;
    }
    return { n, mvp, impact: n ? impactSum / n : null };
  }

  // ---------------------------------------------------------------- rank ladder (Heroes tab)

  /* You on one hero against every rank from Initiate to Eternus, over the same dates. Curve
     metrics are at a chosen game minute; Win rate and Accuracy are whole-game. For each metric
     we say which rank's average you reach ("level"), and whether you are behind, on par or
     ahead of YOUR rank by more than your own game-to-game noise. */
  const LADDER_TIERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const LADDER_FLAT = 0.08;
  /* Fewer games than this on a stat and it is never called behind or ahead, only 'par'. At 8
     games a 50% rate has a binomial SE of ~0.18, so a call already needs a ~35-point gap; below
     that the normal approximation behind "2 SE" stops holding, and a curve stat's SD (taken from
     those same few games) is too unstable to trust. */
  const LADDER_MIN_N = 8;
  const LADDER_METRICS = [
    // rate: a 0-1 share, so its noise is binomial (see ladderSE).
    { key: 'wr', label: 'Win rate', src: 'stats', higher: true, fmt: 'pct', noLevel: true, rate: true },
    { key: 'acc', label: 'Accuracy', src: 'stats', higher: true, fmt: 'pct', rate: true },
    { key: 'souls', label: 'Souls', src: 'curve', higher: true },
    { key: 'lane', label: 'Lane souls', src: 'curve', higher: true },
    { key: 'jungle', label: 'Jungle souls', src: 'curve', higher: true },
    { key: 'dmg', label: 'Hero damage', src: 'curve', higher: true },
    { key: 'obj', label: 'Objective damage', src: 'curve', higher: true },
    { key: 'kills', label: 'Kills', src: 'curve', higher: true, fmt: 'dec' },
    { key: 'assists', label: 'Assists', src: 'curve', higher: true, fmt: 'dec' },
    { key: 'deaths', label: 'Deaths', src: 'curve', higher: false, fmt: 'dec' },
  ];

  /* /v1/analytics/hero-stats rows -> { [heroId]: { n, wr, acc } }. */
  function compactHeroStats(rows) {
    const out = {};
    for (const r of rows || []) {
      if (!r.matches) continue;
      const shots = (r.total_shots_hit || 0) + (r.total_shots_missed || 0);
      out[r.hero_id] = { n: r.matches, wr: r.wins / r.matches, acc: shots ? r.total_shots_hit / shots : null };
    }
    return out;
  }

  /* Standard error of YOUR value on one ladder stat, or null when there's no honest one (the
     stat is then only ever 'par'). Rates (win rate, accuracy) use the binomial SE
     sqrt(p(1-p)/n), p = the rank's average (the "no different from them" case), n = your games:
     accuracy is per shot, but shots in one game aren't independent, so games is the honest n.
     Other stats use your game-to-game SD / sqrt(n). Under LADDER_MIN_N games, or a non-rate stat
     with no SD -> null, never 0 (se = 0 called any gap at all, e.g. 41% vs 44% over 5 games). */
  function ladderSE(M, you, ref) {
    const n = (you && you.n) || 0;
    if (n < LADDER_MIN_N) return null;
    if (M.rate) return Math.sqrt(Math.max(ref * (1 - ref), 0.01) / n);
    return you.sd != null ? you.sd / Math.sqrt(n) : null;
  }

  function rankLadder(hero, t, mine, tiers, yourTier) {
    // mine = { curve, stats }, tiers = { [tier]: { curve, stats } }; curves are compactCurve shapes.
    const pick = (src, key) => {
      if (!src) return null;
      if (key === 'wr' || key === 'acc') { const s = src.stats && src.stats[hero]; return s && s[key] != null ? { v: s[key], sd: null, n: s.n } : null; }
      const c = src.curve && src.curve[t];
      return c && c[key] ? { v: c[key][0], sd: c[key][1], n: c.n } : null;
    };
    const rows = LADDER_METRICS.map(M => {
      const you = pick(mine, M.key);
      const ladder = LADDER_TIERS.map(tier => { const x = pick(tiers[tier], M.key); return { tier, v: x ? x.v : null, n: x ? x.n : 0 }; });
      if (!you) return Object.assign({ you: null, ladder, level: null, vsTier: null, own: null, next: null }, M);
      // "Plays like": the rank whose average is closest to yours. Some stats don't climb with
      // rank (low lobbies deal MORE damage in messier games), so "highest rank you beat" would
      // mislead. A stat that varies < LADDER_FLAT across ranks is 'flat': rank doesn't move it.
      let level = null;
      const vals = ladder.filter(L => L.v != null);
      if (!M.noLevel && vals.length) {
        const lo = Math.min(...vals.map(L => L.v)), hi = Math.max(...vals.map(L => L.v));
        const mid = mean(vals.map(L => L.v));
        if (mid && (hi - lo) / Math.abs(mid) < LADDER_FLAT) level = 'flat';
        else level = vals.reduce((b, L) => (Math.abs(L.v - you.v) < Math.abs(b.v - you.v) ? L : b)).tier;
      }
      // Behind / on par / ahead of one rank's average, by more than your own game-to-game noise.
      const versus = tier => {
        const o = ladder.find(L => L.tier === tier);
        if (!o || o.v == null) return { status: null, rel: null, v: null };
        const rel = o.v ? (you.v - o.v) / o.v : 0;
        const se = ladderSE(M, you, o.v);
        const gap = you.v - o.v;
        const sig = se != null && Math.abs(gap) > 2 * se && Math.abs(rel) >= BENCH_REL_FLOOR;
        return { status: !sig ? 'par' : (gap > 0) === M.higher ? 'ahead' : 'behind', rel, v: o.v };
      };
      const own = versus(yourTier), next = versus(Math.min(11, yourTier + 1));
      const vsTier = own.status, rel = own.rel;
      return Object.assign({ you: you.v, n: you.n, ladder, level, vsTier, rel, own, next }, M);
    });
    const behind = rows.filter(r => r.vsTier === 'behind').sort((a, b) => Math.abs(b.rel) - Math.abs(a.rel));
    const ahead = rows.filter(r => r.vsTier === 'ahead').sort((a, b) => Math.abs(b.rel) - Math.abs(a.rel));
    // What stands between you and the next rank: metrics where you trail its average, biggest first.
    const toNext = rows.filter(r => r.next && r.next.status === 'behind').sort((a, b) => Math.abs(b.next.rel) - Math.abs(a.next.rel));
    return { rows, behind, ahead, toNext };
  }

  // ---------------------------------------------------------------- coach debrief (AI)

  /* The AI coach only ever sees what this section hands it: a compact, factual brief of one
     match. Everything is computed here (pure, tested); coach.js just sends it. The rules in
     DEBRIEF_SYSTEM forbid using anything not in the brief, because general models know little
     about Deadlock and patches move fast. */

  /* /v1/assets/items/by-type/upgrade -> { id: [name, slot, tier, cost] } */
  function compactItems(rows) {
    const out = {};
    for (const i of rows || []) if (i && i.id && i.name) out[i.id] = [i.name, i.item_slot_type || '', i.item_tier || 0, i.cost || 0];
    return out;
  }

  const DETAIL_V = 5;   // 2 = + objectives and mid-boss; 3 = every player's deaths; 4 = farm sources (boxes, treasure, creeps available) and lane souls without the orb double count; 5 = objective damage and souls lost to deaths (the rulebook). Older cached details get re-fetched
  /* Full metadata for one match (items, death details, stat snapshots) -> what the brief needs.
     Snapshots: [t, souls, kills, deaths, assists, heroDamage, laneSouls, jungleSouls, lastHits, boxSouls, treasureSouls, creepsAvailable,
     objectiveDamage, soulsLostToDeaths]. */
  function compactMatchDetail(meta, accountId) {
    const teamNum = t => (typeof t === 'number' ? t : String(t).endsWith('1') ? 1 : 0);
    const players = (meta.players || []).map(p => ({
      slot: p.player_slot, team: teamNum(p.team), hero: p.hero_id, lane: p.assigned_lane || 0, acct: p.account_id,
      snaps: (p.stats || []).map(s => [s.time_stamp_s, s.net_worth || 0, s.kills || 0, s.deaths || 0, s.assists || 0, s.player_damage || 0,
        // gold_lane_creep already includes the part collected as orbs (orbs <= lane in every snapshot), so lane souls are not summed with them.
        s.gold_lane_creep || 0, (s.gold_neutral_creep || 0) + (s.gold_neutral_creep_orbs || 0), s.creep_kills || 0,
        s.gold_source_breakable_gold || 0, s.gold_treasure || 0, s.possible_creeps || 0, s.boss_damage || 0, s.gold_death_loss || 0]),
      items: p.account_id === accountId ? (p.items || []).map(x => [x.game_time_s, x.item_id, x.sold_time_s || 0]) : null,
      deaths: (p.death_details || []).map(d => [d.game_time_s, d.killer_player_slot,
        Math.round((d.death_pos || [])[0] || 0), Math.round((d.death_pos || [])[1] || 0), Math.round((d.time_to_kill_s || 0) * 10) / 10,
        // [5] seconds dead (death_duration_s), for farm missed while dead (#4). Added without a DETAIL_V bump, so details
        // cached before it have no [5]; readers fall back to EARLY_RESPAWN_S rather than re-fetching every match.
        d.death_duration_s == null ? null : Math.round(d.death_duration_s)]),
    }));
    const me = players.find(p => p.acct === accountId);
    if (!me) return null;
    // objs: [time destroyed, owning team] (the owner LOST it); mbs: [time, team that claimed the mid-boss].
    const objs = (meta.objectives || []).filter(o => o.destroyed_time_s).map(o => [o.destroyed_time_s, teamNum(o.team)]);
    const mbs = (meta.mid_boss || []).filter(b => b.destroyed_time_s).map(b => [b.destroyed_time_s, teamNum(b.team_claimed)]);
    return { v: DETAIL_V, dur: meta.duration_s || 0, win: meta.winning_team == null ? null : teamNum(meta.winning_team), players, objs, mbs };
  }

  /* World position -> a coarse zone a player can picture, from that player's side. The map is a
     circle (radius ~10.7k) with Amber's base at -y and Sapphire's at +y; lanes run along y at
     x ≈ -7k, 0 and +7k. Coarse on purpose: it says where, not exactly where. */
  function mapZone(x, y, team) {
    const own = team === 0 ? -y : y;   // + = towards your own base
    const half = own > 7500 ? 'near your base' : own > 1500 ? 'your half' : own < -7500 ? 'near the enemy base' : own < -1500 ? 'enemy half' : 'mid-map';
    const side = x < -3000 ? 'west side' : x > 3000 ? 'east side' : 'centre';
    return `${half}, ${side}`;
  }

  const clock = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  /* -> a plain object; JSON.stringify of it is the user message. opts: heroName, items (compact),
     tierName, ladder (rankLadder result at 20 min, optional), yourTier.
     No verdict word about your team role and no team-impact score or rank: impact cannot tell wins
     from losses (AUC 0.49, see "grounded reads"), so the coach would be reading noise. g only supplies
     the neutral team shares and tags (Healer, Frontline…), which tell the coach what kind of game it was. */
  function debriefBrief(m, L, D, g, perf, opts) {
    const o = Object.assign({ heroName: id => 'Hero ' + id, items: {}, tierName: t => 'Tier ' + t, ladder: null, yourTier: 0 }, opts);
    const me = D.players.find(p => p.acct === (L.p[L.me][15] || null)) || D.players.find(p => p.items);
    const bySlot = new Map(D.players.map(p => [p.slot, p]));
    const nm = id => o.heroName(id);
    const snapAt = (p, t) => { let best = null; for (const s of p.snaps) if (s[0] <= t) best = s; return best; };
    const laneOpp = D.players.filter(p => p.team !== me.team && p.lane === me.lane);
    const laneMate = D.players.filter(p => p.team === me.team && p.lane === me.lane && p !== me);
    const econ = [360, 540, 720, 900, 1200, 1500, 1800].filter(t => t <= D.dur).map(t => {
      const s = snapAt(me, t);
      if (!s) return null;
      const opp = laneOpp.map(p => snapAt(p, t)).filter(Boolean);
      const teamS = D.players.filter(p => p.team === me.team).map(p => snapAt(p, t)).filter(Boolean);
      const enemyS = D.players.filter(p => p.team !== me.team).map(p => snapAt(p, t)).filter(Boolean);
      return {
        at: clock(t), your_souls: s[1], lane_souls: s[6], jungle_souls: s[7], k_d_a: `${s[2]}/${s[3]}/${s[4]}`,
        lane_opponents_avg_souls: opp.length ? Math.round(mean(opp.map(x => x[1]))) : null,
        team_souls_total: teamS.reduce((a, x) => a + x[1], 0), enemy_souls_total: enemyS.reduce((a, x) => a + x[1], 0),
      };
    }).filter(Boolean);
    const deaths = (me.deaths || []).map(([t, slot, x, y, ttk]) => {
      const k = bySlot.get(slot);
      return { at: clock(t), killed_by: k ? nm(k.hero) : 'unknown', where: mapZone(x, y, me.team), seconds_to_die: ttk };
    });
    const items = (me.items || []).filter(([, id]) => o.items[id]).sort((x, y) => x[0] - y[0]).map(([t, id, sold]) => {
      const it = o.items[id];
      return Object.assign({ at: clock(t), item: it[0], slot: it[1], tier: it[2] }, sold ? { sold_at: clock(sold) } : {});
    });
    const row = r => ({ hero: nm(r[7]), k_d_a: `${r[2]}/${r[3]}/${r[4]}`, souls: r[1], hero_damage: r[5], healing: r[6], objective_damage: r[8], valve_mvp: r[12] || 0 });
    const team = t => L.p.filter(r => r[0] === t).map(r => Object.assign(row(r), r === L.p[L.me] ? { is_you: true } : {}));
    const brief = {
      match: {
        hero: nm(m.hero), result: m.won ? 'win' : 'loss', duration: clock(D.dur || m.dur), mode: m.mode,
        rank_points_change: m.delta, lobby_average_rank: L.avgBadge ? o.tierName(Math.floor(L.avgBadge / 10)) : null,
      },
      you: {
        k_d_a: `${m.k}/${m.d}/${m.a}`, souls: m.souls, last_hits: m.lh,
        share_vs_average_teammate: g ? Object.fromEntries(Object.entries(g.r).map(([k, v]) => [k, Math.round(v * 100) + '%'])) : null,
        tags: g ? g.tags.map(t => TAG2_LABEL[t]) : [],
        accuracy_pct: L.p[L.me][14] || null,
        lane_partners: laneMate.map(p => nm(p.hero)),
        lane_opponents: laneOpp.map(p => nm(p.hero)),
      },
      vs_your_usual_on_this_hero: perf ? Object.assign({ games_compared: perf.base },
        Object.fromEntries(Object.entries(perf.z).filter(([, v]) => v != null).map(([k, v]) => [{ souls: 'souls', farm: 'farm_souls_by_12min_vs_lane', dmg: 'damage', ka: 'kills_assists', deaths: 'staying_alive' }[k], Math.round(v * 10) / 10]))) : null,
      economy_timeline: econ,
      deaths,
      item_buys: items,
      your_team: team(L.p[L.me][0]),
      enemy_team: team(1 - L.p[L.me][0]),
    };
    if (o.win) {
      const pc = v => Math.round(v * 100) + '%';
      brief.win_chance = {
        note: 'Your team\'s win chance from Climb\'s model trained on deadlock-api matches (souls, kills, objectives and mid-boss gaps at each minute). Death costs are what a death like that USUALLY costs at that minute, not a measurement of that death.',
        timeline: o.win.timeline.filter(x => !x.end).map(x => ({ at: clock(x.t), your_team: pc(x.p) })),
        biggest_swings: o.win.turning.map(w => ({ from: clock(w.from), to: clock(w.to), change: (w.delta > 0 ? '+' : '') + Math.round(w.delta * 100) + ' pts',
          your_deaths: w.myDeaths.map(clock), team_deaths: w.teamDeaths, enemy_deaths: w.enemyDeaths, objectives_lost: w.objLost, objectives_taken: w.objTaken, souls_gap_change: w.soulsSwing })),
        your_deaths: o.win.deaths.map(d => ({ at: clock(d.t), killed_by: d.killerHero != null ? nm(d.killerHero) : 'unknown',
          typical_cost: `about ${Math.round(d.total * 100)} pts of win chance (~${d.souls} souls swing)` })),
      };
    }
    if (o.ladder) {
      brief.hero_vs_ranks = {
        note: `Your recent average on ${nm(m.hero)} vs the average ${nm(m.hero)} game in each rank's lobbies, at 20 min (win rate and accuracy whole-game). Your rank: ${o.yourTier ? o.tierName(o.yourTier) : 'unranked'}.`,
        stats: o.ladder.rows.filter(r => r.you != null).map(r => ({
          stat: r.label, you: Math.round(r.you * 100) / 100,
          your_rank_avg: r.own && r.own.v != null ? Math.round(r.own.v * 100) / 100 : null,
          next_rank_avg: r.next && r.next.v != null ? Math.round(r.next.v * 100) / 100 : null,
          vs_next_rank: r.next ? r.next.status : null,
        })),
      };
    }
    return brief;
  }

  const DEBRIEF_SYSTEM = [
    'You are a blunt, specific Deadlock coach reviewing ONE match for the player marked is_you.',
    'Rules:',
    '- Use ONLY facts in the brief. Every point must cite at least one number or time from it.',
    '- Never invent hero abilities, item effects, map details or patch facts. Only name items and heroes that appear in the brief.',
    '- Zones are coarse ("enemy half, east side"); do not claim more precision than that.',
    '- Start with farm: your_souls vs lane_opponents_avg_souls at 9:00 in economy_timeline, and farm_souls_by_12min_vs_lane in vs_your_usual_on_this_hero (0 = your usual, below 0 = less than your usual). Then late core items, then dying fast (low seconds_to_die = caught out).',
    '- Judge farm against the player\'s own usual on this hero, not against a carry. A support or tank can trail lane opponents and still have played well; say so if the brief shows it.',
    '- Deaths before 9:00 are context, never the main fix: mention them only to explain lost farm.',
    '- If the player played well, say so plainly, then give the one thing that would have made it better.',
    '- "fix" is one concrete thing to do next game, phrased as an instruction.',
    '- Plain words, no hype, no emojis. Short.',
  ].join('\n');

  const DEBRIEF_SCHEMA = {
    type: 'OBJECT',
    properties: {
      summary: { type: 'STRING', description: 'One sentence: what decided this game for the player.' },
      points: {
        type: 'ARRAY', minItems: 3, maxItems: 3,
        items: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'A few words.' },
            evidence: { type: 'STRING', description: 'The numbers/times from the brief that show it.' },
            fix: { type: 'STRING', description: 'One concrete instruction for next game.' },
            kind: { type: 'STRING', enum: ['strength', 'mistake'] },
          },
          required: ['title', 'evidence', 'fix', 'kind'],
        },
      },
      focus_next_game: { type: 'STRING', description: 'The single thing to focus on next game on this hero.' },
    },
    required: ['summary', 'points', 'focus_next_game'],
  };

  // ---------------------------------------------------------------- v13: grounded reads

  /* Team share (the match page's "#2 of 6", which replaced the old verdict words (#11)) is a neutral
     description, never good/bad. Checked 2026-10-23 on the user's last 400 games: a share of your OWN
     team's stats cannot predict the result (impact AUC 0.49; team #1 by impact won 49%, #5 won 59%),
     because the whole team wins or loses together. What does predict results is early-game play,
     measured before the outcome is decided (the focus habits). */

  /* Early-game rates over a set of games (needs match detail): the two habits that split the
     user's wins from losses most cleanly. -> { laneWon, nLane, laneSafe, nSafe } */
  function earlyRates(entries, items) {
    const rate = id => {
      const r = habitResults(habitById(id), entries, items).filter(x => x.pass != null);
      return { n: r.length, rate: r.length ? r.filter(x => x.pass).length / r.length : null };
    };
    const a = rate('lane_souls'), c = rate('lane_le1');
    return { laneWon: a.rate, nLane: a.n, laneSafe: c.rate, nSafe: c.n };
  }

  /* Which ladder stats move you toward the next rank, turned into training targets. Uses the
     rankLadder result for one hero. Each target says the number to hit and, where Climb can
     check it game by game, the focus habit that trains it. */
  const LADDER_HABIT = { lane: 'lane_souls', souls: 'lane_souls', deaths: 'lane_le1', jungle: null, dmg: null, obj: null, kills: null, assists: null, acc: null, wr: null };
  function nextRankPlan(lad) {
    const gaps = lad.rows.filter(r => r.key !== 'wr' && r.you != null && r.next && r.next.v != null && r.next.status === 'behind')
      .sort((a, b) => Math.abs(b.next.rel) - Math.abs(a.next.rel))
      .map(r => ({ key: r.key, label: r.label, you: r.you, target: r.next.v, gap: r.next.v - r.you, rel: r.next.rel, fmt: r.fmt, higher: r.higher, habit: LADDER_HABIT[r.key] || null }));
    const strengths = lad.rows.filter(r => r.key !== 'wr' && r.next && r.next.status === 'ahead').map(r => ({ label: r.label, you: r.you, target: r.next.v, fmt: r.fmt }));
    const onPar = lad.rows.filter(r => r.key !== 'wr' && r.next && r.next.status === 'par').map(r => r.label);
    return { gaps, strengths, onPar };
  }

  /* Does the win model hold up on YOUR games? For each of your games with detail that lasted to
     `t`, the model's win chance for your team at t vs whether you won. */
  function calibration(entries, W, t) {
    t = t || 1200;
    const rows = [];
    for (const e of entries) {
      const D = e.D, me = D && D.players.find(p => p.items);
      if (!me || !e.m || D.dur < t) continue;
      rows.push({ p: wpAt(W, t, gapsAt(D, me.team, t)), won: e.m.won });
    }
    const bin = (lo, hi) => { const r = rows.filter(x => x.p >= lo && x.p < hi); return { lo, hi, n: r.length, wins: r.filter(x => x.won).length, avgP: r.length ? mean(r.map(x => x.p)) : null }; };
    const fav = rows.filter(x => x.p >= 0.5), dog = rows.filter(x => x.p < 0.5);
    return { t, n: rows.length, bins: [bin(0, 0.35), bin(0.35, 0.65), bin(0.65, 1.01)],
      right: fav.filter(x => x.won).length + dog.filter(x => !x.won).length, avgP: rows.length ? mean(rows.map(x => x.p)) : null,
      winRate: rows.length ? rows.filter(x => x.won).length / rows.length : null };
  }

  /* The latest finished play session: from the helper's sessions when it runs, else a 2h gap
     between matches. -> { start, end, games } or null if it ended more than `maxAgeH` ago. */
  function lastSession(matches, helper, now, maxAgeH) {
    const maxAge = (maxAgeH || 18) * 3600;
    let start, end;
    const done = helper && helper.sessions ? helper.sessions.filter(x => x.end != null) : [];
    if (done.length && !(helper.playing)) {
      const s0 = done[done.length - 1];
      start = s0.start; end = s0.end;
    } else {
      const ss = sessionOf(matches);
      if (!ss.length) return null;
      start = ss[0].t; const last = ss[ss.length - 1]; end = last.t + last.dur;
      if (helper && helper.playing) return null;
    }
    if (now - end > maxAge) return null;
    const games = matches.filter(m => m.t >= start - 120 && m.t <= end + 60);
    return games.length ? { start, end, games } : null;
  }

  /* Friends = people you've played 10+ games with (random teammates almost never repeat that
     often). mates: /v1/players/{id}/mate-stats rows. history: your normalized matches. */
  const FRIEND_MIN = 10;
  function friendStats(mates, history) {
    const mine = new Map(history.map(m => [m.id, m]));
    return (mates || []).filter(x => x.matches_played >= FRIEND_MIN).map(x => {
      const ids = new Set(x.matches || []);
      const together = history.filter(m => ids.has(m.id));
      const apart = history.filter(m => !ids.has(m.id));
      const wr = ms => ms.length ? ms.filter(m => m.won).length / ms.length : null;
      const last = together.length ? together[together.length - 1].t : null;
      return { acct: x.mate_id, games: x.matches_played, wins: x.wins, wr: x.wins / x.matches_played,
        seen: together.length, wrTogether: wr(together), wrApart: wr(apart), last, ids: [...ids].filter(id => mine.has(id)) };
    }).sort((a, b) => (b.last || 0) - (a.last || 0) || b.games - a.games);
  }

  /* A match detail seen from another player's seat (so the habit tests run for a friend). */
  function asPlayer(D, acct) {
    if (!D || !D.players.some(p => p.acct === acct)) return null;
    return Object.assign({}, D, { players: D.players.map(p => Object.assign({}, p, { items: p.acct === acct ? (p.items || []) : null })) });
  }

  /* You vs a friend in your shared games that have detail: each one's habit passes, early deaths,
     and who died first in your losses. */
  function duo(entries, myAcct, friendAcct, habitId, items) {
    const h = habitById(habitId || 'early0');
    const rows = entries.filter(e => e.D && e.D.players.some(p => p.acct === friendAcct));
    const pass = acct => rows.map(e => { const D = asPlayer(e.D, acct); return D ? h.test(e.m, e.L, D, items) : null; }).filter(x => x != null);
    const early = acct => mean(rows.map(e => { const p = e.D.players.find(x => x.acct === acct); return p ? (p.deaths || []).filter(d => d[0] < LANE_END).length : 0; }));
    let firstMe = 0, firstThem = 0;
    for (const e of rows.filter(r => !r.m.won)) {
      const a = e.D.players.find(x => x.acct === myAcct), b = e.D.players.find(x => x.acct === friendAcct);
      const fa = a && a.deaths && a.deaths.length ? a.deaths[0][0] : Infinity, fb = b && b.deaths && b.deaths.length ? b.deaths[0][0] : Infinity;
      if (fa < fb) firstMe++; else if (fb < fa) firstThem++;
    }
    const pm = pass(myAcct), pf = pass(friendAcct);
    return { n: rows.length, habit: h.id, habitLabel: h.label, mePass: pm.filter(Boolean).length, meN: pm.length, themPass: pf.filter(Boolean).length, themN: pf.length,
      meEarly: rows.length ? early(myAcct) : null, themEarly: rows.length ? early(friendAcct) : null, firstMe, firstThem,
      wins: rows.filter(r => r.m.won).length };
  }

  // ---------------------------------------------------------------- squads
  /* Squads = you plus the friends on your team in a game. Everything here runs on one small row
     per game (~300 bytes) instead of full match detail (~6KB), so 90 days of shared games fit in
     localStorage. Only habits measured BEFORE the game is decided are used: tested on 266 games
     (2026-10-26), caught-out deaths over the whole game split wins 55/36 but before 15:00 they
     didn't (48/52), because losing teams get picked off late. Shared "squad rules" were dropped
     too: a friend's early deaths and caught-outs barely moved your result; yours did.
     row: { v, id, t, won, team: [[acct, hero, earlyDeaths (before LANE_END), ahead9 (1/0/null), caught15 (1/0),
     winChanceLostToDeaths (0–1, null without the model), worstDeath: [cost, t, killerHero] | null], ...] } */
  const SQUAD_V = 2;   // 2: early deaths and 'ahead' read at LANE_END (9:00), not 10:00 / 12:00 (#3); v1 rows rebuild once
  const SQUAD_DAYS = 90;
  const CAUGHT_BEFORE_S = 900;
  function squadRow(D, m, W) {
    const me = D && D.players.find(p => p.items);
    if (!me) return null;
    const ahead = habitById('ahead9');
    const team = D.players.filter(p => p.team === me.team && p.acct).map(p => {
      const seat = asPlayer(D, p.acct);
      const a = seat ? ahead.test(m, null, seat, null) : null;
      const costs = W && W.death && seat ? deathCosts(seat, W) : null;
      const worst = costs && costs.length ? costs.reduce((b, x) => x.total > b.total ? x : b) : null;
      return [p.acct, p.hero, (p.deaths || []).filter(d => d[0] < LANE_END).length, a == null ? null : a ? 1 : 0,
        (p.deaths || []).some(d => d[0] < CAUGHT_BEFORE_S && d[4] > 0 && d[4] <= FAST_DEATH_S) ? 1 : 0,
        costs ? Math.round(costs.reduce((s, x) => s + x.total, 0) * 1000) / 1000 : null,
        worst ? [Math.round(worst.total * 1000) / 1000, worst.t, worst.killerHero] : null];
    });
    return { v: SQUAD_V, id: m.id, t: m.t, won: m.won, team };
  }
  const seatOf = (row, acct) => row.team.find(s => s[0] === acct) || null;

  /* Win chance lost to deaths per game, for `acct` over rows where they played. */
  const costOf = (rows, acct) => {
    const xs = rows.map(r => seatOf(r, acct)).filter(s => s && s[5] != null).map(s => s[5]);
    return xs.length ? { mean: mean(xs), n: xs.length } : null;
  };
  /* "Better / worse / too close to call", you vs one friend, on win chance lost to deaths in your
     shared games. Committed only when the gap is BOARD_GAP+ and points the same way in both
     halves of the period (on 90 days of real data the order flipped between halves for 2 of 4
     regular friends). */
  const BOARD_MIN = 10, BOARD_GAP = 0.02;
  function versus(rows, me, friend) {
    const shared = rows.filter(r => seatOf(r, me) && seatOf(r, friend)).sort((a, b) => a.t - b.t);
    const all = [costOf(shared, me), costOf(shared, friend)];
    if (!all[0] || !all[1] || shared.length < BOARD_MIN) return { n: shared.length, me: all[0] && all[0].mean, them: all[1] && all[1].mean, call: 'few' };
    const half = Math.floor(shared.length / 2);
    const gap = rs => { const a = costOf(rs, me), b = costOf(rs, friend); return a && b ? b.mean - a.mean : 0; };
    const g = all[1].mean - all[0].mean, g1 = gap(shared.slice(0, half)), g2 = gap(shared.slice(half));
    const call = Math.abs(g) >= BOARD_GAP && Math.sign(g1) === Math.sign(g) && Math.sign(g2) === Math.sign(g) ? (g > 0 ? 'you' : 'them') : 'close';
    return { n: shared.length, me: all[0].mean, them: all[1].mean, gap: g, halves: [g1, g2], call };
  }
  /* Everyone ranked on win chance lost to deaths per game in games with you (you: all rows). */
  function friendBoard(rows, me, friends) {
    const people = friends.map(f => {
      const vs = versus(rows, me, f.acct);
      return { acct: f.acct, cost: vs.them, n: vs.n, call: vs.call, vs };
    }).filter(p => p.n >= BOARD_MIN && p.cost != null);
    const mine = costOf(rows, me);
    if (mine) people.push({ acct: me, cost: mine.mean, n: mine.n, call: 'self', you: true });
    return people.sort((a, b) => a.cost - b.cost);
  }

  /* "How you stack up": you and each friend in the games you played together on the same team, on four
     lobby-relative stats (1 = the lobby's average player in that game): souls, damage or healing (whichever
     is higher against the lobby, so supports aren't sunk), kills + assists, and staying alive. The overall
     is their geometric mean, averaged on a log scale per person and shrunk toward the lobby average by
     STACK_K games, so 12 games can't top 200. "Ahead / behind you" needs a STACK_GAP gap in your shared
     games that points the same way in both halves; otherwise it's even. Uses only cached lobbies (LOBBY_V).
     matches: your history; lobbies: { id: compactLobby }; friends: [{ acct, ids }]. */
  const STACK_K = 10, STACK_MIN = 10, STACK_GAP = 0.05, STACK_CAP = Math.log(4);
  const STACK_STATS = ['souls', 'out', 'ka', 'alive'];
  function stackGame(L, i) {
    const P = L.p, x = P[i], avg = k => mean(P.map(p => p[k]));
    const heal = avg(6), r = {
      souls: x[1] / Math.max(1, avg(1)),
      out: Math.max(x[5] / Math.max(1, avg(5)), heal > 0 ? x[6] / Math.max(1, heal) : 0),
      ka: (x[2] + x[4] + 1) / (mean(P.map(p => p[2] + p[4])) + 1),
      alive: (avg(3) + 1) / (x[3] + 1),
    };
    const lg = {};
    for (const k of STACK_STATS) lg[k] = Math.max(-STACK_CAP, Math.min(STACK_CAP, Math.log(Math.max(r[k], 0.01))));
    return { lg, score: mean(STACK_STATS.map(k => lg[k])), hero: x[7] };
  }
  function stackSum(games) {
    const n = games.length, stat = {};
    for (const k of STACK_STATS) stat[k] = Math.exp(mean(games.map(g => g.lg[k])));
    const sum = games.reduce((s, g) => s + g.score, 0);
    const heroes = [...games.reduce((m, g) => m.set(g.hero, (m.get(g.hero) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 3).map(h => h[0]);
    return { n, stat, raw: n ? Math.exp(sum / n) : null, index: Math.exp(sum / (n + STACK_K)), heroes };
  }
  function stackBoard(matches, lobbies, me, friends) {
    const byId = new Map(matches.map(m => [m.id, m]));
    const mineAll = new Map();
    const people = [];
    for (const f of friends) {
      const pairs = [];
      for (const id of f.ids) {
        const L = lobbies[id], m = byId.get(id);
        if (!L || L.v !== LOBBY_V || !m) continue;
        const j = L.p.findIndex(p => p[15] === f.acct);
        if (j < 0 || L.p[j][0] !== L.p[L.me][0]) continue;
        const a = stackGame(L, L.me), b = stackGame(L, j);
        pairs.push({ id, t: m.t, a, b });
      }
      if (pairs.length < STACK_MIN) continue;
      for (const p of pairs) mineAll.set(p.id, p.a);
      pairs.sort((x, y) => x.t - y.t);
      const gap = ps => mean(ps.map(p => p.b.score - p.a.score)), half = Math.floor(pairs.length / 2);
      const g = gap(pairs), g1 = gap(pairs.slice(0, half)), g2 = gap(pairs.slice(half));
      const call = Math.abs(g) >= STACK_GAP && Math.sign(g1) === Math.sign(g) && Math.sign(g2) === Math.sign(g) ? (g > 0 ? 'them' : 'you') : 'close';
      people.push(Object.assign(stackSum(pairs.map(p => p.b)), { acct: f.acct, call, gap: g, you: stackSum(pairs.map(p => p.a)) }));
    }
    if (mineAll.size) people.push(Object.assign(stackSum([...mineAll.values()]), { acct: me, self: true, call: 'self' }));
    return people.sort((a, b) => b.index - a.index);
  }

  /* You vs one friend on the early-game habits + cost, and a catch-up plan for whoever trails.
     metrics: { id, label, me, them, better: 'me'|'them'|null } (rates 0–1; cost: lower is better).
     split: in your shared games, your team's win rate when the trailing player passed vs missed. */
  const SCORE_METRICS = [
    { id: 'early0', label: 'No deaths to 9:00', get: s => s[2] === 0 ? 1 : 0, how: 'Play the laning phase (to 9:00) for zero deaths: back off when your lane opponent has the souls lead or a teammate is missing, and don’t chase under their guardian.' },
    { id: 'ahead9', label: 'Ahead of your lane at 9:00', get: s => s[3], how: 'Last-hit and deny every wave you can, take the urn and jungle camps between waves, and don’t trade health for kills that aren’t there.' },
    { id: 'caught15', label: 'Not caught out before 15:00', get: s => s[4] ? 0 : 1, how: 'Before 15:00 don’t walk alone into fog on the enemy half; move with a teammate or stay where your lane can see you.' },
  ];
  const PLAN_GAP = 0.1;
  function scorecard(rows, me, friend) {
    const shared = rows.filter(r => seatOf(r, me) && seatOf(r, friend));
    const rate = (acct, get) => { const xs = shared.map(r => get(seatOf(r, acct))).filter(x => x != null); return xs.length ? mean(xs) : null; };
    const metrics = SCORE_METRICS.map(x => {
      const a = rate(me, x.get), b = rate(friend, x.get);
      return { id: x.id, label: x.label, me: a, them: b, better: a == null || b == null || Math.abs(a - b) < 0.05 ? null : a > b ? 'me' : 'them' };
    });
    const vs = versus(rows, me, friend);
    metrics.push({ id: 'cost', label: 'Win chance lost to deaths per game', me: vs.me, them: vs.them, lowerBetter: true,
      better: vs.call === 'you' ? 'me' : vs.call === 'them' ? 'them' : null });
    const behindMetrics = who => metrics.filter(x => x.better && x.better !== who).length;
    const trailing = vs.call === 'you' ? 'them' : vs.call === 'them' ? 'me' : behindMetrics('me') > behindMetrics('them') ? 'me' : behindMetrics('them') > behindMetrics('me') ? 'them' : null;
    const plan = [];
    if (trailing) {
      const acct = trailing === 'me' ? me : friend;
      for (const x of SCORE_METRICS) {
        const mm = metrics.find(y => y.id === x.id);
        const mine = trailing === 'me' ? mm.me : mm.them, other = trailing === 'me' ? mm.them : mm.me;
        if (mine == null || other == null || other - mine < PLAN_GAP) continue;
        const pass = shared.filter(r => x.get(seatOf(r, acct)) === 1), fail = shared.filter(r => x.get(seatOf(r, acct)) === 0);
        plan.push({ id: x.id, label: x.label, how: x.how, from: mine, to: other, gap: other - mine,
          wrPass: pass.length ? pass.filter(r => r.won).length / pass.length : null, wrFail: fail.length ? fail.filter(r => r.won).length / fail.length : null, nPass: pass.length, nFail: fail.length });
      }
      plan.sort((a, b) => b.gap - a.gap);
    }
    return { n: shared.length, wins: shared.filter(r => r.won).length, metrics, vs, trailing, plan: plan.slice(0, 2) };
  }

  const DUO_SYSTEM = [
    'You are a blunt, specific Deadlock coach for two friends who queue together.',
    'You get their shared games: each player\'s rate on early-game habits, the win chance each loses to deaths per game, who is trailing, and the win rate in their shared games when the trailing player passes each habit vs misses it.',
    'Rules:',
    '- Use ONLY numbers in the brief, and cite them. No invented hero abilities, items or map facts.',
    '- Coach the trailing player toward the leading one. Also give the duo one thing to do together.',
    '- Friendly banter is fine, but every point must be useful. Plain words, no emojis, short.',
  ].join('\n');
  const DUO_SCHEMA = {
    type: 'OBJECT',
    properties: {
      verdict: { type: 'STRING', description: 'One sentence: who is ahead in these games, and by how much.' },
      catch_up: { type: 'ARRAY', minItems: 2, maxItems: 3, items: { type: 'STRING', description: 'One concrete instruction for the trailing player, citing a number.' } },
      together: { type: 'STRING', description: 'One thing to do as a duo next session.' },
    },
    required: ['verdict', 'catch_up', 'together'],
  };
  function duoBrief(sc, names) {
    const pc = v => v == null ? null : Math.round(v * 100) + '%';
    const nm = k => k === 'me' ? names.me : names.them;
    return {
      players: { you: names.me, friend: names.them }, shared_games: sc.n, shared_wins: sc.wins,
      habits: sc.metrics.map(x => ({ habit: x.label, [names.me]: x.lowerBetter ? (x.me == null ? null : (x.me * 100).toFixed(1) + ' pts') : pc(x.me),
        [names.them]: x.lowerBetter ? (x.them == null ? null : (x.them * 100).toFixed(1) + ' pts') : pc(x.them), lower_is_better: !!x.lowerBetter, better: x.better ? nm(x.better) : 'too close to call' })),
      trailing_player: sc.trailing ? nm(sc.trailing) : 'neither clearly',
      biggest_gaps: sc.plan.map(p => ({ habit: p.label, trailing_rate: pc(p.from), leading_rate: pc(p.to), team_win_rate_when_trailing_player_passed: pc(p.wrPass), when_missed: pc(p.wrFail) })),
    };
  }

  // ---------------------------------------------------------------- data freshness

  /* How far behind deadlock-api is for this account. deadlock-api only has a match once it has
     collected it (Valve hands out match keys sparingly), so recent games can be missing for hours.
     With the Climb helper we can tell: play time recorded after the newest match ended is play
     deadlock-api hasn't seen yet. Only finished sessions count. -> { newestT, newestEnd, sinceS, unseenS, sessions } */
  const UNSEEN_GRACE_S = 10 * 60;     // a match can end a few minutes before Deadlock is closed
  function freshness(matches, helper, now) {
    const last = matches.length ? matches.reduce((a, b) => (b.t > a.t ? b : a)) : null;
    const newestEnd = last ? last.t + (last.dur || 0) : null;
    let unseenS = 0, sessions = 0;
    if (helper && helper.sessions && newestEnd != null) {
      for (const x of helper.sessions) {
        if (x.end == null) continue;   // still playing: that game isn't "missing" yet
        const end = x.end;
        const from = Math.max(x.start, newestEnd + UNSEEN_GRACE_S);
        if (end > from) { unseenS += end - from; sessions++; }
      }
    }
    return { newestT: last ? last.t : null, newestEnd, newestId: last ? last.id : null, sinceS: newestEnd != null ? now - newestEnd : null, unseenS, sessions };
  }

  // ---------------------------------------------------------------- win chance (trained model)

  /* W is window.WPMODEL from js/wpmodel.js, written by model/train.py from deadlock-api's data
     lake. win[t] holds logistic weights for the gaps [souls, kills, objectives destroyed,
     mid-bosses claimed] (my team minus enemy, divided by `scale`) at snapshot minute t. Between
     trained minutes the weights are interpolated linearly. A death's cost comes from `death.cost`:
     the median team-souls swing measured around deaths where nobody else in the lobby died, by
     minute and by how rich the victim was. It's what a death like that USUALLY costs, not a
     measurement of that particular death. */
  function wpWeights(W, t) {
    const ts = Object.keys(W.win).map(Number).sort((a, b) => a - b);
    if (t <= ts[0]) return W.win[ts[0]].map(w => w * Math.max(0, t) / ts[0]);   // fades to 50/50 at 0:00
    if (t >= ts[ts.length - 1]) return W.win[ts[ts.length - 1]];
    const hi = ts.findIndex(x => x >= t), a = ts[hi - 1], b = ts[hi];
    const f = (t - a) / (b - a);
    return W.win[a].map((w, i) => w + f * (W.win[b][i] - w));
  }
  function wpAt(W, t, gaps) {
    const w = wpWeights(W, t);
    const z = gaps.reduce((s, g, i) => s + (g / W.scale[i]) * w[i], 0);
    return 1 / (1 + Math.exp(-z));
  }

  /* Team gaps at time t from a compact match detail, from `team`'s side. */
  function gapsAt(D, team, t) {
    const sum = (tm, col) => D.players.filter(p => p.team === tm).reduce((s, p) => { const x = snapAtT(p, t); return s + (x ? x[col] : 0); }, 0);
    const souls = sum(team, 1) - sum(1 - team, 1);
    const kills = sum(team, 2) - sum(1 - team, 2);
    const objs = (D.objs || []).filter(o => o[0] <= t);
    const obj = objs.filter(o => o[1] !== team).length - objs.filter(o => o[1] === team).length;
    const mbs = (D.mbs || []).filter(b => b[0] <= t);
    const mb = mbs.filter(b => b[1] === team).length - mbs.filter(b => b[1] !== team).length;
    return [souls, kills, obj, mb];
  }

  /* -> [{ t, p, gaps }] for your team at 0:00, every snapshot, and the end. */
  function winTimeline(D, W, team) {
    const me = D.players.find(p => p.items) || D.players[0];
    if (team == null) team = me.team;
    const times = [0, ...me.snaps.map(s => s[0]).filter(t => t > 0 && t < D.dur)];
    const pts = times.map(t => { const g = gapsAt(D, team, t); return { t, p: t === 0 ? 0.5 : wpAt(W, t, g), gaps: g }; });
    if (D.win != null) pts.push({ t: D.dur, p: D.win === team ? 1 : 0, gaps: gapsAt(D, team, D.dur), end: true });
    return pts;
  }

  const bucketOf = (buckets, x) => { const i = buckets.findIndex(([lo, hi]) => x >= lo && (hi == null || x < hi)); return i < 0 ? buckets.length - 1 : i; };

  /* Each of your deaths with what a death like it usually costs: souls (the measured swing) and
     win-chance points at that moment, plus the extra objective risk in the next 90s. */
  function deathCosts(D, W) {
    const me = D.players.find(p => p.items);
    if (!me || !W.death) return [];
    const bySlot = new Map(D.players.map(p => [p.slot, p]));
    return (me.deaths || []).map(([t, slot, x, y, ttk]) => {
      const before = Math.max(0, ...me.snaps.map(s => s[0]).filter(s => s <= t));
      const lobbyAvg = mean(D.players.map(p => { const s = snapAtT(p, before); return s ? s[1] : 0; }));
      const mine = snapAtT(me, before);
      const share = lobbyAvg > 0 && mine ? mine[1] / lobbyAvg : 1;
      const mb = bucketOf(W.death.minute_buckets, t), sb = bucketOf(W.death.share_buckets, share);
      const souls = W.death.cost[mb][sb];
      const g = gapsAt(D, me.team, t);
      const p0 = wpAt(W, t, g);
      const pts = p0 - wpAt(W, t, [g[0] - souls, g[1] - 1, g[2], g[3]]);
      const objLift = W.death.objective_lift_90s[mb] || 0;
      const objPts = Math.max(0, objLift) * (p0 - wpAt(W, t, [g[0], g[1], g[2] - 1, g[3]]));
      const k = bySlot.get(slot);
      return { t, killerHero: k ? k.hero : null, x, y, ttk, share, souls, pts, objPts, objLift, total: pts + objPts, p: p0 };
    });
  }

  /* The windows where your team's win chance moved most, with what happened in each. */
  function turningPoints(D, W, n) {
    const me = D.players.find(p => p.items);
    const tl = winTimeline(D, W, me.team).filter(x => !x.end);
    const deaths = D.players.flatMap(p => (p.deaths || []).map(d => ({ t: d[0], team: p.team, slot: p.slot, hero: p.hero, me: p === me, killer: d[1] })));
    const out = [];
    for (let i = 1; i < tl.length; i++) {
      const a = tl[i - 1], b = tl[i];
      const inW = x => x > a.t && x <= b.t;
      const ds = deaths.filter(d => inW(d.t));
      out.push({
        from: a.t, to: b.t, p0: a.p, p1: b.p, delta: b.p - a.p,
        soulsSwing: (b.gaps[0] - a.gaps[0]),
        myDeaths: ds.filter(d => d.me).map(d => d.t),
        teamDeaths: ds.filter(d => d.team === me.team).length, enemyDeaths: ds.filter(d => d.team !== me.team).length,
        objLost: (D.objs || []).filter(o => inW(o[0]) && o[1] === me.team).length,
        objTaken: (D.objs || []).filter(o => inW(o[0]) && o[1] !== me.team).length,
        midboss: (D.mbs || []).filter(m => inW(m[0])).map(m => m[1] === me.team ? 'yours' : 'theirs'),
      });
    }
    return out.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, n || 3).sort((x, y) => x.from - y.from);
  }

  /* ---- souls of farm lost to early deaths (#4) ----
     Owner rule: deaths in the laning phase are never the player's fault; they are context, given as one number.
     So this is a neutral figure with no good/bad call, no threshold and no tone attached.
     souls = dropped + missed, for your deaths before t (default LANE_END, 9:00; a death AT t is not early, as everywhere):
     - dropped: what the API counts as souls lost on death (stats gold_death_loss, snapshot column 13, DETAIL_V 5).
       It is cumulative and only grows in snapshot intervals that hold a death (checked on match 133394875: 45 of 45
       increases had a death, 16 of 61 death intervals lost 0), so each early death gets the increase of the interval
       (prev snapshot, next snapshot] it falls in, shared equally with every death of yours in that interval. Null when
       the detail predates column 13; a death after the last snapshot adds 0 (nothing measured it).
     - missed: seconds dead × your own lane farm rate, i.e. lane creep souls (column 6) at the last snapshot at or before
       t divided by that snapshot's time. That rate counts the time dead and before the first wave, so it reads low
       rather than high. Seconds dead are death_duration_s (death tuple [5]), capped at the end of the game.
     EARLY_RESPAWN_S: the stand-in for deaths cached before [5] existed: the mean of the 13 deaths before 9:00 in match
     133394875 (all 12 players; 8 to 20 s, 8 s before ~4:20 and 12 to 20 s after). `est` counts deaths that used it.
     The match page mock (#25) asked for earlyDeathCost(D, W, 600) from deathCosts().souls, the model's average swing for
     a death; this measures the souls this game actually lost instead, and takes the cutoff as t so 10:00 stays an option. */
  const EARLY_RESPAWN_S = 10;
  function earlyDeathCost(D, t) {
    t = t == null ? LANE_END : t;
    const me = meOf(D);
    if (!me || !me.snaps) return null;
    const all = me.deaths || [], early = all.filter(d => d[0] < t);
    const snaps = me.snaps, hasLoss = snaps.length > 0 && snaps.every(s => s.length >= 14);
    let dropped = hasLoss ? 0 : null, deadS = 0, est = 0;
    for (const d of early) {
      if (hasLoss) {
        const i = snaps.findIndex(s => s[0] >= d[0]);
        if (i >= 0) {
          const from = i > 0 ? snaps[i - 1][0] : -Infinity, base = i > 0 ? snaps[i - 1][13] : 0;
          const shared = all.filter(x => x[0] > from && x[0] <= snaps[i][0]).length;
          dropped += (snaps[i][13] - base) / shared;
        }
      }
      const dead = d[5] == null ? (est++, EARLY_RESPAWN_S) : d[5];
      deadS += Math.max(0, Math.min(dead, (D.dur || Infinity) - d[0]));
    }
    const lane = snapAtT(me, t);
    const rate = lane && lane[0] > 0 ? lane[6] / lane[0] : 0;
    const missed = Math.round(rate * deadS);
    if (dropped != null) dropped = Math.round(dropped);
    return { n: early.length, souls: (dropped || 0) + missed, dropped, missed, deadS, est };
  }
  /* Over a set of games ([{ D }] entries as Coach and the recap hold them, or bare details): the mean souls lost per game
     and the mean early deaths, over the games that have detail (n). Games without detail are left out, not counted as 0. */
  function earlyDeathCostMean(entries, t) {
    const rows = (entries || []).map(e => earlyDeathCost(e && e.players ? e : e && e.D, t)).filter(Boolean);
    if (!rows.length) return { n: 0, souls: null, deaths: null };
    return { n: rows.length, souls: Math.round(mean(rows.map(r => r.souls))), deaths: mean(rows.map(r => r.n)) };
  }

  // ---------------------------------------------------------------- overall analysis (last N games)

  /* Patterns across many games, counted here (free, exact) so the AI only has to read one
     summary instead of N match briefs. entries: [{ m, L, D }] (normalized match, v2 lobby,
     compactMatchDetail). items: compactItems map, for tier lookups. Every number the Coach tab
     shows comes from this, AI or not. */
  const PHASES = [[0, LANE_END, '0–9 min'], [LANE_END, 1200, '9–20 min'], [1200, 1800, '20–30 min'], [1800, Infinity, '30+ min']];
  const ECON_TIMES = [360, LANE_END, 1200];
  const FAST_DEATH_S = 5;

  function aggregateGames(entries, items, heroName) {
    const hn = heroName || (id => 'Hero ' + id);
    const rows = entries.filter(e => e.m && e.L && e.L.v === LOBBY_V && e.D);
    const out = { n: rows.length, wins: 0, losses: 0 };
    if (!rows.length) return out;
    const split = () => ({ all: [], win: [], loss: [] });
    const push = (s, won, v) => { if (v == null || Number.isNaN(v)) return; s.all.push(v); s[won ? 'win' : 'loss'].push(v); };
    const avg = xs => xs.length ? mean(xs) : null;
    const fin = s => ({ all: avg(s.all), win: avg(s.win), loss: avg(s.loss), n: s.all.length });

    const deathsPerGame = split(), early = split(), fast = split();
    const phase = PHASES.map(() => split());
    const zones = new Map(), killers = new Map();
    let deathTotal = 0, fastTotal = 0;
    const econ = ECON_TIMES.map(() => ({ diff: split(), ahead: split() }));
    const lateSwing = split();
    const t3 = split(), t4 = split();
    const impact = split();
    const heroes = new Map();

    for (const { m, L, D } of rows) {
      const won = m.won;
      out[won ? 'wins' : 'losses']++;
      const me = D.players.find(p => p.items) || D.players.find(p => p.acct === L.p[L.me][15]);
      if (!me) continue;
      // deaths
      const ds = me.deaths || [];
      push(deathsPerGame, won, ds.length);
      push(early, won, ds.filter(d => d[0] < LANE_END).length);
      push(fast, won, ds.filter(d => d[4] > 0 && d[4] <= FAST_DEATH_S).length);
      PHASES.forEach(([a, b], i) => { if (D.dur > a) push(phase[i], won, ds.filter(d => d[0] >= a && d[0] < b).length); });
      for (const [, slot, x, y, ttk] of ds) {
        deathTotal++;
        if (ttk > 0 && ttk <= FAST_DEATH_S) fastTotal++;
        const z = mapZone(x, y, me.team);
        zones.set(z, (zones.get(z) || 0) + 1);
        const k = D.players.find(p => p.slot === slot);
        if (k) killers.set(k.hero, (killers.get(k.hero) || 0) + 1);
      }
      // economy vs lane opponents
      const at = (p, t) => { let best = null; for (const s of p.snaps) if (s[0] <= t) best = s; return best; };
      const opps = D.players.filter(p => p.team !== me.team && p.lane === me.lane);
      ECON_TIMES.forEach((t, i) => {
        if (D.dur < t || !opps.length) return;
        const mine = at(me, t), theirs = opps.map(p => at(p, t)).filter(Boolean);
        if (!mine || !theirs.length) return;
        const diff = mine[1] - mean(theirs.map(s => s[1]));
        push(econ[i].diff, won, diff);
        push(econ[i].ahead, won, diff > 0 ? 1 : 0);
      });
      if (D.dur >= 1800 && opps.length) {
        const g = p => { const a = at(p, 1200), b = at(p, 1800); return a && b ? b[1] - a[1] : null; };
        const mine = g(me), theirs = opps.map(g).filter(v => v != null);
        if (mine != null && theirs.length) push(lateSwing, won, mine - mean(theirs));
      }
      // item timings
      const firstTier = tier => { const x = (me.items || []).filter(([, id]) => items && items[id] && items[id][2] >= tier).sort((a, b) => a[0] - b[0])[0]; return x ? x[0] : null; };
      push(t3, won, firstTier(3));
      push(t4, won, firstTier(4));
      // team share (neutral; it does not predict the result)
      const g = gameRole(L, won);
      if (g) push(impact, won, g.impact);
      // per hero
      if (!heroes.has(m.hero)) heroes.set(m.hero, { hero: m.hero, n: 0, w: 0, deaths: 0, early: 0 });
      const h = heroes.get(m.hero);
      h.n++; if (won) h.w++; h.deaths += ds.length; h.early += ds.filter(d => d[0] < LANE_END).length;
    }

    const top = (map, k) => [...map].sort((a, b) => b[1] - a[1]).slice(0, k);
    Object.assign(out, {
      deaths: {
        perGame: fin(deathsPerGame), before9: fin(early), fast: fin(fast),
        fastShare: deathTotal ? fastTotal / deathTotal : null,
        byPhase: PHASES.map(([, , label], i) => Object.assign({ label }, fin(phase[i]))),
        zones: top(zones, 4).map(([zone, n]) => ({ zone, n, share: n / deathTotal })),
        killers: top(killers, 4).map(([hero, n]) => ({ hero, name: hn(hero), n })),
        total: deathTotal,
      },
      economy: ECON_TIMES.map((t, i) => ({ t, diff: fin(econ[i].diff), aheadRate: fin(econ[i].ahead) })),
      lateSwing: fin(lateSwing),
      items: { tier3: fin(t3), tier4: fin(t4) },
      impact: fin(impact),
      heroes: [...heroes.values()].sort((a, b) => b.n - a.n).map(h => Object.assign(h, { name: hn(h.hero), winRate: h.w / h.n, deathsPerGame: h.deaths / h.n, before9PerGame: h.early / h.n })),
    });
    return out;
  }

  /* The aggregate -> what Gemini reads. Rounded, labelled, nothing it has to compute. Farm comes first
     because it is what the coach should read first. No verdict words about your team role and no
     team-impact score: impact cannot tell wins from losses (AUC 0.49, see "grounded reads"). */
  function analysisBrief(agg, opts) {
    const o = Object.assign({ rankName: null, ladderGaps: [] }, opts);
    const r1 = v => v == null ? null : Math.round(v * 10) / 10;
    const r0 = v => v == null ? null : Math.round(v);
    const pc = v => v == null ? null : Math.round(v * 100) + '%';
    const mmss = s => s == null ? null : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
    const wl = (f, x) => ({ all: f(x.all), in_wins: f(x.win), in_losses: f(x.loss) });
    return {
      sample: { games: agg.n, wins: agg.wins, losses: agg.losses, current_rank: o.rankName },
      souls_vs_lane_opponents: agg.economy.map(e => ({ at: mmss(e.t), avg_difference: wl(r0, e.diff), games_ahead: wl(pc, e.aheadRate) })),
      souls_gained_20_to_30_min_vs_lane_opponents: wl(r0, agg.lateSwing),
      deaths: {
        per_game: wl(r1, agg.deaths.perGame),
        before_9_min_per_game: wl(r1, agg.deaths.before9),
        caught_out_per_game: Object.assign(wl(r1, agg.deaths.fast), { note: `deaths where you died within ${FAST_DEATH_S}s of taking damage` }),
        share_of_deaths_caught_out: pc(agg.deaths.fastShare),
        per_game_by_phase: agg.deaths.byPhase.map(p => ({ phase: p.label, all: r1(p.all), in_wins: r1(p.win), in_losses: r1(p.loss) })),
        most_common_zones: agg.deaths.zones.map(z => ({ zone: z.zone, deaths: z.n, share: pc(z.share) })),
        most_frequent_killers: agg.deaths.killers.map(k => ({ hero: k.name, kills_on_you: k.n })),
      },
      first_tier3_item_at: wl(mmss, agg.items.tier3),
      first_tier4_item_at: wl(mmss, agg.items.tier4),
      heroes: agg.heroes.slice(0, 6).map(h => ({ hero: h.name, games: h.n, win_rate: pc(h.winRate), deaths_per_game: r1(h.deathsPerGame), deaths_before_9_per_game: r1(h.before9PerGame) })),
      biggest_gaps_vs_next_rank: o.ladderGaps,
    };
  }

  const ANALYSIS_SYSTEM = [
    'You are a blunt, specific Deadlock coach reviewing a player\'s last games as a whole.',
    'The brief is pre-computed statistics. Every number is exact; do not recompute or estimate others.',
    'Rules:',
    '- Use ONLY facts in the brief. Every pattern must cite numbers from it, ideally a wins-vs-losses contrast.',
    '- Start with farm: souls_vs_lane_opponents, in wins vs losses. Then the other patterns, biggest win/loss contrasts first.',
    '- A support or tank can trail lane opponents in souls and still win; judge farm by the wins-vs-losses contrast, not by how far behind it is.',
    '- Deaths before 9:00 are context, never the main pattern or practice: mention them only to explain lost farm.',
    '- Never invent hero abilities, item effects, map details or patch facts.',
    '- Small samples (a hero with 1–3 games) are anecdotes; do not build a pattern on them.',
    '- "practice" is a concrete drill or habit for the next few sessions, not a platitude.',
    '- Plain words, no hype, no emojis.',
  ].join('\n');

  const ANALYSIS_SCHEMA = {
    type: 'OBJECT',
    properties: {
      headline: { type: 'STRING', description: 'One sentence: the state of this player\'s game right now.' },
      patterns: {
        type: 'ARRAY', minItems: 3, maxItems: 3,
        items: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            evidence: { type: 'STRING', description: 'Numbers from the brief, wins vs losses where possible.' },
            why_it_costs_games: { type: 'STRING' },
            practice: { type: 'STRING', description: 'A concrete habit or drill.' },
          },
          required: ['title', 'evidence', 'why_it_costs_games', 'practice'],
        },
      },
      strengths: { type: 'ARRAY', minItems: 1, maxItems: 2, items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, evidence: { type: 'STRING' } }, required: ['title', 'evidence'] } },
      next_sessions_plan: { type: 'ARRAY', minItems: 3, maxItems: 3, items: { type: 'STRING' }, description: 'Three short steps for the next few play sessions.' },
    },
    required: ['headline', 'patterns', 'strengths', 'next_sessions_plan'],
  };

  // ---------------------------------------------------------------- focus loop (one habit at a time)

  /* Why habits and not averaged goals: on the user's 60 games (2026-10-22) per-game counts were
     far too noisy. A 1-death drop in late deaths needs ~60 games to show, while a pass/fail habit
     gives feedback every game and a pass RATE settles in ~15. Each habit is checkable from one
     game's data. `outcome: true` marks habits that partly follow the result (losing causes late
     deaths), which are offered last. A habit is only offered when passing it actually split YOUR
     wins from losses (FOCUS_MIN_LIFT), so advice like "tier 3 by 13:00", which made no
     difference (52%/52%), never becomes a goal. */
  const FOCUS_MIN_GAMES = 15;     // games before the pass rate gets a verdict
  const FOCUS_GRAD = [7, 10];     // graduate at 7 passes in your last 10
  const FOCUS_MIN_LIFT = 0.10;    // win-rate gap (pass vs fail) a habit needs to be offered
  const FOCUS_MIN_SIDE = 5;       // games on each side of that split

  const deathsIn = (D, a, b) => { const me = D && D.players.find(p => p.items); return me ? (me.deaths || []).filter(d => d[0] >= a && d[0] < b) : null; };
  const meOf = D => D && D.players.find(p => p.items);
  const snapAtT = (p, t) => { let b = null; for (const s of p.snaps) if (s[0] <= t) b = s; return b; };
  const firstTierAt = (D, items, tier) => {
    const me = meOf(D);
    if (!me || !items) return null;
    const x = (me.items || []).filter(([, id]) => items[id] && items[id][2] >= tier).sort((a, b) => a[0] - b[0])[0];
    return x ? x[0] : Infinity;
  };
  /* ---- farm: where your souls came from, against the players in your lane ----
     The API gives cumulative souls by source at about 10 snapshots a match (every 3 to 5 minutes), for
     every player. It does NOT say which camp or box was taken or when, so this compares totals by
     source and never claims anything about individual spawns. Needs DETAIL_V 4 snapshots (12 columns). */
  const FARM_SRC = [['lane', 'Lane creeps', 6], ['camps', 'Jungle camps', 7], ['boxes', 'Boxes & breakables', 9]];
  const FARM_T = LANE_END;            // farm is read at the end of the lane (9:00), the same moment as lane_souls (#3)
  const FARM_MIN_GAMES = 8, FARM_MIN_GAP = 150;   // games for a profile; souls a gap needs to count as real
  const hasFarm = s => s && s.length >= 12;
  function farmAt(D, t) {
    t = t || FARM_T;
    const me = D && D.players.find(p => p.items);
    const a = me && snapAtT(me, t);
    if (!hasFarm(a) || D.dur < t) return null;
    const opps = me.lane ? D.players.filter(p => p.team !== me.team && p.lane === me.lane).map(p => snapAtT(p, t)).filter(hasFarm) : [];
    const avg = i => opps.length ? mean(opps.map(s => s[i])) : null;
    const eff = s => s[11] > 0 ? s[8] / s[11] : null;
    return { t: a[0], nOpp: opps.length,
      src: FARM_SRC.map(([key, label, i]) => ({ key, label, me: a[i], opp: avg(i) })),
      eff: { me: eff(a), opp: opps.length ? mean(opps.map(eff).filter(x => x != null)) : null } };
  }
  /* Farm for the form score: your lane + camp + box souls at FARM_T (9:00) over your lane opponents' average.
     Null without detail, a game shorter than 9:00, or no lane opponent to compare with. */
  function farmRatio(D) {
    const f = D && D.v === DETAIL_V ? farmAt(D) : null;
    if (!f || !f.nOpp) return null;
    const sum = k => f.src.reduce((s, x) => s + x[k], 0);
    return (sum('me') + 100) / (sum('opp') + 100);
  }

  /* Lane ids (assigned_lane) are 1, 4 and 6. Early deaths across 25 games put 1 at x ~ -7,000, 4 at ~0 and 6
     at ~ +7,000 on BOTH teams' players, so they are fixed places on the map. Seen from your own base (team 0 at
     -y looks towards +y, team 1 the other way) that is left, centre or right. Colours aren't in the data. */
  const LANE_X = { 1: -1, 4: 0, 6: 1 };
  const LANE_COLOR = { 1: 'Yellow', 4: 'Blue', 6: 'Green' };   // fixed on the map: x ~ -8.3k / 0 / +7k
  const laneColor = lane => LANE_COLOR[lane] || null;
  function laneSide(lane, team) {
    if (!(lane in LANE_X)) return null;
    const x = LANE_X[lane] * (team === 0 ? 1 : -1);
    return x < 0 ? 'left' : x > 0 ? 'right' : 'centre';
  }
  const srcFilter = key => key ? FARM_SRC.filter(x => x[0] === key) : FARM_SRC;
  /* Per lane at time t: souls per player from the chosen source (or all of them), your side vs theirs,
     with who was in the lane. */
  function farmLanes(D, t, key) {
    t = t || FARM_T;
    const me = D && D.players.find(p => p.items);
    if (!me || D.dur < t) return null;
    const srcs = srcFilter(key);
    const per = ps => { const ss = ps.map(p => snapAtT(p, t)).filter(hasFarm); return ss.length ? { n: ss.length, souls: mean(ss.map(s => srcs.reduce((x, [, , i]) => x + s[i], 0))) } : null; };
    const out = [];
    for (const lane of [...new Set(D.players.map(p => p.lane).filter(Boolean))].sort((a, b) => (LANE_X[a] ?? 9) - (LANE_X[b] ?? 9))) {
      const mp = D.players.filter(p => p.lane === lane && p.team === me.team), tp = D.players.filter(p => p.lane === lane && p.team !== me.team);
      const mine = per(mp), theirs = per(tp);
      if (mine && theirs) out.push({ lane, side: laneSide(lane, me.team), yours: lane === me.lane, mine: mine.souls, theirs: theirs.souls, nMine: mine.n, nTheirs: theirs.n,
        mineHeroes: mp.map(p => ({ hero: p.hero, you: p === me })), theirHeroes: tp.map(p => ({ hero: p.hero })) });
    }
    return out.length ? out : null;
  }
  /* One source at every snapshot: you vs the average of your lane opponents. */
  function farmSeries(D, key) {
    const me = D && D.players.find(p => p.items);
    const col = (FARM_SRC.find(x => x[0] === key) || [])[2];
    if (!me || col == null) return null;
    const opps = me.lane ? D.players.filter(p => p.team !== me.team && p.lane === me.lane) : [];
    const rows = me.snaps.filter(hasFarm).filter(a => a[0] > 0).map(a => {
      const os = opps.map(p => snapAtT(p, a[0])).filter(hasFarm);
      const eff = s => s[11] > 0 ? s[8] / s[11] : null;
      return { t: a[0], me: a[col], opp: os.length ? mean(os.map(s => s[col])) : null,
        effMe: eff(a), effOpp: os.length ? mean(os.map(eff).filter(x => x != null)) : null };
    });
    return rows.length ? rows : null;
  }
  /* Your habits across games: per source, your souls minus your lane opponents' at FARM_T (9:00), averaged.
     A gap is only called when it is at least FARM_MIN_GAP souls AND has the same sign in both halves
     of your games. entries: [{ m, L, D }] oldest first. */
  function farmProfile(entries) {
    const rows = (entries || []).map(e => farmAt(e.D)).filter(f => f && f.nOpp);
    const n = rows.length;
    if (n < FARM_MIN_GAMES) return { n, ready: false, need: FARM_MIN_GAMES - n };
    const half = Math.floor(n / 2);
    const gap = (rs, i) => mean(rs.map(f => f.src[i].me - f.src[i].opp));
    const src = FARM_SRC.map(([key, label], i) => {
      const d = gap(rows, i), d1 = gap(rows.slice(0, half), i), d2 = gap(rows.slice(half), i);
      const call = Math.abs(d) >= FARM_MIN_GAP && Math.sign(d1) === Math.sign(d) && Math.sign(d2) === Math.sign(d) ? (d > 0 ? 'ahead' : 'behind') : 'even';
      return { key, label, me: mean(rows.map(f => f.src[i].me)), opp: mean(rows.map(f => f.src[i].opp)), gap: d, call };
    });
    const effs = rows.filter(f => f.eff.me != null && f.eff.opp != null);
    const behind = src.filter(x => x.call === 'behind').sort((a, b) => a.gap - b.gap)[0] || null;
    return { n, ready: true, src, headline: behind, eff: effs.length ? { me: mean(effs.map(f => f.eff.me)), opp: mean(effs.map(f => f.eff.opp)) } : null };
  }

  /* ---- the rulebook: rules proven on everyone's games (model/habits.py, 2026-11-08) ----
     62,984 ranked matches, 755,808 player-games. Each effect is the SAME player's win rate in games keeping the
     rule minus games breaking it, so skill can't pose as the rule; 9:00-20:00 rules are compared from the same
     9:00 team position (all) and, stricter, the same 15:00 one (lo): the real effect sits between. Every one
     helped in every rank band, on 89%+ of heroes and in both halves of the players. Bands: cal (placement),
     b1 Initiate-Seeker, b2 Acolyte-Sentinel, b3 Mystic-Ritualist, b4 Emissary-Oracle, b5 Phantom-Eternus. */
  const MID_T = 1200;
  const lobbyAt = (D, t, i) => D.players.map(p => { const s = snapAtT(p, t); return s && s.length > i ? s[i] : null; }).filter(x => x != null);
  const PROVEN = {
    lane_souls: { all: 0.123, lo: null, bands: { cal: 0.115, b1: 0.145, b2: 0.132, b3: 0.113, b4: 0.11, b5: 0.127 } },
    lane_le1: { all: 0.079, lo: null, bands: { cal: 0.086, b1: 0.09, b2: 0.089, b3: 0.074, b4: 0.068, b5: 0.072 } },
    mid_le2: { all: 0.124, lo: 0.05, bands: { cal: 0.118, b1: 0.12, b2: 0.125, b3: 0.118, b4: 0.129, b5: 0.142 } },
    mid_nolone: { all: 0.069, lo: 0.025, bands: { cal: 0.059, b1: 0.063, b2: 0.071, b3: 0.065, b4: 0.069, b5: 0.08 } },
    mid_obj: { all: 0.067, lo: 0.038, bands: { cal: 0.072, b1: 0.063, b2: 0.069, b3: 0.063, b4: 0.068, b5: 0.064 } },
    mid_bank: { all: 0.061, lo: 0.028, bands: { cal: 0.054, b1: 0.054, b2: 0.058, b3: 0.061, b4: 0.068, b5: 0.073 } },
    mid_nocaught: { all: 0.051, lo: 0.024, bands: { cal: 0.045, b1: 0.044, b2: 0.05, b3: 0.046, b4: 0.057, b5: 0.066 } },
  };
  const rankBandOf = badge => { const t = badge > 0 ? Math.floor(badge / 10) : 0; return t <= 0 ? 'cal' : t <= 2 ? 'b1' : t <= 4 ? 'b2' : t <= 6 ? 'b3' : t <= 8 ? 'b4' : 'b5'; };
  /* What keeping a rule is worth at your rank, in win-rate points: [lo, hi] (lo = hi for lane rules). */
  function ruleWorth(id, badge) {
    const pr = PROVEN[id];
    if (!pr) return null;
    const hi = pr.bands[rankBandOf(badge)] != null ? pr.bands[rankBandOf(badge)] : pr.all;
    return [pr.lo == null ? hi : pr.lo * hi / pr.all, hi];
  }
  const RULES = [
    { id: 'lane_souls', label: 'Win your lane: souls ≥ your lane opponents at 9:00', short: 'Win your lane', how: 'Last-hit and deny every wave, take the jungle camps and boxes between waves, and only trade when it costs them more than you.',
      test: (m, L, D) => { const me = meOf(D); if (!me || D.dur < LANE_END) return null;
        const opp = D.players.filter(p => p.team !== me.team && p.lane === me.lane && me.lane).map(p => snapAtT(p, LANE_END)).filter(Boolean), mine = snapAtT(me, LANE_END);
        return mine && opp.length ? mine[1] >= mean(opp.map(q => q[1])) : null; } },
    { id: 'lane_le1', label: 'At most 1 death to 9:00', short: '≤1 death in lane', how: 'Back off when your lane opponent has the souls lead or a teammate is missing, and don’t chase under their guardian.',
      test: (m, L, D) => { const d = deathsIn(D, 0, LANE_END); return d ? d.length <= 1 : null; } },
    { id: 'mid_le2', label: 'At most 2 deaths from 9:00 to 20:00', short: '≤2 mid-game deaths', how: 'Fight with your team, not ahead of it; leave a fight that has turned before you’re the last one in it.',
      test: (m, L, D) => { if (!D || D.dur < MID_T) return null; const d = deathsIn(D, LANE_END, MID_T); return d ? d.length <= 2 : null; } },
    { id: 'mid_nolone', label: 'No lone deaths 9:00–20:00 (nobody else died within 10s)', short: 'Don’t die alone', how: 'A death in a fight can be a trade; a death on your own is free for them. Don’t farm or walk alone where the enemy can reach you unseen.',
      test: (m, L, D) => { const me = meOf(D); if (!me || D.dur < MID_T) return null;
        const others = D.players.filter(p => p !== me).flatMap(p => (p.deaths || []).map(d => d[0]));
        return !(me.deaths || []).some(d => d[0] >= LANE_END && d[0] < MID_T && !others.some(t => Math.abs(t - d[0]) <= 10)); } },
    { id: 'mid_obj', label: 'Objective damage by 20:00 ≥ the lobby average', short: 'Hit objectives', how: 'When a fight is won or a wave is pushed, turn it into guardian, walker or shrine damage before going back to farm.',
      test: (m, L, D) => { const me = meOf(D); if (!me || D.dur < MID_T) return null; const all = lobbyAt(D, MID_T, 12), s = snapAtT(me, MID_T);
        return s && s.length > 12 && all.length > 1 ? s[12] >= mean(all) : null; } },
    { id: 'mid_bank', label: 'Souls lost to deaths by 20:00 ≤ the lobby median', short: 'Bank your souls', how: 'Spend before you take a risk: buy at the shop before a fight or a long walk so a death doesn’t drop unspent souls.',
      test: (m, L, D) => { const me = meOf(D); if (!me || D.dur < MID_T) return null; const all = lobbyAt(D, MID_T, 13).sort((a, b) => a - b), s = snapAtT(me, MID_T);
        return s && s.length > 13 && all.length > 1 ? s[13] <= all[Math.floor((all.length - 1) / 2)] : null; } },
    { id: 'mid_nocaught', label: 'Never caught out before 20:00 (killed within 5s of first taking damage)', short: 'Never caught out', how: 'Keep an escape and a teammate in reach; if you can’t see two or more enemies on the map, assume they’re coming for you.',
      test: (m, L, D) => { if (!D || D.dur < MID_T) return null; const d = deathsIn(D, 0, MID_T); return d ? !d.some(x => x[4] > 0 && x[4] <= FAST_DEATH_S) : null; } },
  ];
  /* Habits Climb offered before the rulebook. Kept so Friends' scorecard and past focuses still read; never offered. */
  const LEGACY_HABIT = { early0: 'lane_le1', early1: 'lane_le1', ahead9: 'lane_souls', cs9: 'lane_souls', jungle9: 'lane_souls', creeps9: 'lane_souls', nocatch: 'mid_nocaught', rate: 'mid_le2', late2: 'mid_le2', tier3: null, tier4: null };
  /* Habit ids renamed when their checkpoint moved from 12:00 to LANE_END (#3). Focus goals and history saved
     in localStorage keep the old id, so habitById / isLegacyHabit read them through this map. */
  const HABIT_RENAMED = { ahead12: 'ahead9', cs12: 'cs9', jungle12: 'jungle9', creeps12: 'creeps9' };
  const habitIdOf = id => Object.prototype.hasOwnProperty.call(HABIT_RENAMED, id) ? HABIT_RENAMED[id] : id;
  /* cs9: the old "25 last hits by 12:00" scaled to 9:00. Lane waves arrive at a steady rate, so 25 × 9/12 = 18.75 -> 19. */
  const CS9_MIN = 19;

  /* test(m, L, D, items) -> true / false / null (can't tell from this game's data). */
  const HABITS = [
    { id: 'early0', label: 'No deaths to 9:00', short: 'No early deaths', test: (m, L, D) => { const d = deathsIn(D, 0, LANE_END); return d ? d.length === 0 : null; } },
    { id: 'early1', label: 'At most 1 death to 9:00', short: '≤1 early death', test: (m, L, D) => { const d = deathsIn(D, 0, LANE_END); return d ? d.length <= 1 : null; } },
    { id: 'nocatch', label: `Never caught out (no death within ${FAST_DEATH_S}s of taking damage)`, short: 'Never caught out', test: (m, L, D) => { const me = meOf(D); return me ? !(me.deaths || []).some(d => d[4] > 0 && d[4] <= FAST_DEATH_S) : null; } },
    { id: 'ahead9', label: 'Ahead of your lane opponents in souls at 9:00', short: 'Ahead at 9:00', test: (m, L, D) => {
      const me = meOf(D); if (!me || D.dur < LANE_END) return null;
      const opps = D.players.filter(p => p.team !== me.team && p.lane === me.lane).map(p => snapAtT(p, LANE_END)).filter(Boolean);
      const mine = snapAtT(me, LANE_END); return mine && opps.length ? mine[1] > mean(opps.map(s => s[1])) : null; } },
    { id: 'cs9', label: `${CS9_MIN}+ last hits at 9:00`, short: `${CS9_MIN} CS at 9:00`, test: (m, L, D) => { const me = meOf(D); const s = me && D.dur >= LANE_END ? snapAtT(me, LANE_END) : null; return s ? s[8] >= CS9_MIN : null; } },
    { id: 'jungle9', label: 'More camp + box souls than your lane opponents at 9:00', short: 'Out-jungle lane opp', test: (m, L, D) => {
      const f = farmAt(D); if (!f || !f.nOpp) return null;
      const j = k => f.src.filter(x => x.key === 'camps' || x.key === 'boxes').reduce((a, x) => a + x[k], 0);
      return j('me') > j('opp'); } },
    { id: 'creeps9', label: 'Kill 80%+ of the lane creeps to 9:00', short: '80% of creeps to 9:00', test: (m, L, D) => { const f = farmAt(D); return f && f.eff.me != null ? f.eff.me >= 0.8 : null; } },
    { id: 'tier3', label: 'First tier-3 item before 13:00', short: 'Tier 3 by 13:00', test: (m, L, D, items) => { const t = firstTierAt(D, items, 3); return t == null ? null : t < 780; } },
    { id: 'tier4', label: 'First tier-4 item before 24:00', short: 'Tier 4 by 24:00', test: (m, L, D, items) => { const t = firstTierAt(D, items, 4); return t == null || (t === Infinity && D.dur < 1440) ? null : t < 1440; } },
    { id: 'rate', label: 'Under 1.2 deaths per 10 minutes', short: '<1.2 deaths / 10 min', outcome: true, test: m => m.dur ? (m.d / (m.dur / 60)) * 10 < 1.2 : null },
    { id: 'late2', label: 'At most 2 deaths after 20:00', short: '≤2 late deaths', outcome: true, test: (m, L, D) => { if (!D || D.dur < 1500) return null; const d = deathsIn(D, 1200, Infinity); return d ? d.length <= 2 : null; } },
  ];
  const habitById = id => { const k = habitIdOf(id); return RULES.find(h => h.id === k) || HABITS.find(h => h.id === k) || null; };

  /* entries: [{ m, L, D }] -> [{ m, pass }] where pass is true / false / null. */
  function habitResults(habit, entries, items) {
    return entries.map(e => ({ m: e.m, pass: e.m ? habit.test(e.m, e.L, e.D, items) : null }));
  }

  /* The rulebook over a sample of your games: how often you keep each proven rule, how often you broke it in your
     losses, your own win rate kept vs broken, and what it's worth at your rank. priority = worth × how often
     you break it when you lose: the rule costing you the most games. badge: your current badge (for the band). */
  function habitCatalog(entries, items, badge) {
    return RULES.map(h => {
      const r = habitResults(h, entries, items).filter(x => x.pass != null);
      const yes = r.filter(x => x.pass), no = r.filter(x => !x.pass), losses = r.filter(x => !x.m.won);
      const wr = xs => xs.length ? xs.filter(x => x.m.won).length / xs.length : null;
      const worth = ruleWorth(h.id, badge), missLoss = losses.length ? losses.filter(x => !x.pass).length / losses.length : null;
      return { id: h.id, label: h.label, short: h.short, how: h.how, outcome: false, n: r.length, passRate: r.length ? yes.length / r.length : null,
        wrPass: wr(yes), wrFail: wr(no), nPass: yes.length, nFail: no.length, lift: yes.length && no.length ? wr(yes) - wr(no) : null,
        worth, nLoss: losses.length, missLoss, priority: worth && missLoss != null ? (worth[0] + worth[1]) / 2 * missLoss : 0,
        eligible: r.length >= RULE_MIN_GAMES };
    }).sort((a, b) => (b.eligible - a.eligible) || (b.priority - a.priority));
  }
  const RULE_MIN_GAMES = 5;

  /* Climb's pick for your focus: the rule costing you the most in your losses that you don't already keep 7 in 10. */
  function suggestHabit(catalog) {
    const ok = catalog.filter(c => c.eligible && c.passRate < FOCUS_GRAD[0] / FOCUS_GRAD[1]);
    return (ok.length ? ok : catalog.filter(c => c.eligible)).sort((a, b) => b.priority - a.priority)[0] || null;
  }

  /* One game against the rulebook: [{ id, short, label, pass (true/false/null), worth }] in rulebook order. */
  function ruleCard(e, items, badge) {
    return RULES.map(h => ({ id: h.id, short: h.short, label: h.label, pass: e && e.m ? h.test(e.m, e.L, e.D, items) : null, worth: ruleWorth(h.id, badge) }));
  }
  /* A saved focus on a habit Climb no longer offers -> the rule that replaced it (or null). */
  const isLegacyHabit = id => Object.prototype.hasOwnProperty.call(LEGACY_HABIT, habitIdOf(id));

  function focusProgress(goal, entries, items) {
    const h = habitById(goal.habit);
    if (!h) return null;
    // Games added by id (m.added) are backfill Valve's history left out, so they never count as new games on a goal.
    const r = habitResults(h, entries.filter(e => e.m && !e.m.added && e.m.t >= goal.start), items).filter(x => x.pass != null);
    const passes = r.filter(x => x.pass).length, n = r.length;
    const rate = n ? passes / n : null;
    const recent = r.slice(-FOCUS_GRAD[1]).map(x => x.pass);
    const p0 = goal.baseline && goal.baseline.rate != null ? goal.baseline.rate : null;
    let verdict = 'early';
    if (n >= FOCUS_MIN_GAMES && p0 != null) {
      const se = Math.sqrt(Math.max(p0 * (1 - p0), 0.04) / n);
      verdict = rate - p0 > 2 * se ? 'improved' : p0 - rate > 2 * se ? 'worse' : 'same';
    }
    const graduated = recent.length >= FOCUS_GRAD[1] && recent.filter(Boolean).length >= FOCUS_GRAD[0];
    return { n, passes, rate, recent, verdict, graduated, results: r, baseline: p0, needed: Math.max(0, FOCUS_MIN_GAMES - n) };
  }

  /* Did the focus habit pay off? Win rate over your last IMPACT_BEFORE_N games before the goal vs
     every game since (games added by id never count, as in focusProgress), plus your win rate in the
     games where you passed the habit vs where you didn't. A win-rate change is only called when it
     clears two standard errors, and "held" says the pass rate beat its baseline in BOTH halves of the
     games since, so one lucky stretch can't read as progress. all: your matches (any detail), oldest first;
     p: the focusProgress result for this goal. */
  const IMPACT_BEFORE_N = 30;
  function focusImpact(goal, all, p) {
    if (!goal || !p) return null;
    const wr = xs => xs.length ? xs.filter(m => m.won).length / xs.length : null;
    const before = (all || []).filter(m => m.t < goal.start).slice(-IMPACT_BEFORE_N);
    const after = (all || []).filter(m => !m.added && m.t >= goal.start);
    const res = p.results || [];
    const yes = res.filter(r => r.pass).map(r => r.m), no = res.filter(r => !r.pass).map(r => r.m);
    const half = Math.floor(res.length / 2);
    const rate = xs => xs.length ? xs.filter(r => r.pass).length / xs.length : null;
    const halves = [rate(res.slice(0, half)), rate(res.slice(half))];
    const p0 = p.baseline;
    const held = p0 != null && halves[0] != null && halves[1] != null && halves[0] > p0 && halves[1] > p0;
    const out = { nBefore: before.length, nAfter: after.length, wrBefore: wr(before), wrAfter: wr(after), halves, held,
      split: { nPass: yes.length, nFail: no.length, wrPass: wr(yes), wrFail: wr(no) }, call: 'early', diff: null };
    if (before.length < FOCUS_MIN_GAMES || after.length < FOCUS_MIN_GAMES) return out;
    const a = out.wrAfter, b = out.wrBefore;
    out.diff = a - b;
    const se = Math.sqrt(b * (1 - b) / before.length + a * (1 - a) / after.length);
    out.call = out.diff > 2 * se ? 'up' : out.diff < -2 * se ? 'down' : 'same';
    return out;
  }

  /* Evidence for one hero's "Coach me" tab, from that hero's games that have match detail
     (entries: [{ m, L, D }], oldest first). The same habit catalog as the Coach tab, but over this
     hero only, plus the deaths/economy aggregate. `focus` is the habit that split THIS hero's wins
     from losses most (suggestHabit's rule); nothing is called under HERO_COACH_MIN games, and
     below HERO_COACH_FIRM the sample is flagged thin. */
  const HERO_COACH_MIN = 8, HERO_COACH_FIRM = 15;
  function heroCoach(entries, items, heroName) {
    const rows = entries.filter(e => e.m && e.D);
    const n = rows.length;
    if (n < HERO_COACH_MIN) return { n, ready: false, thin: true, need: HERO_COACH_MIN - n };
    const catalog = habitCatalog(rows, items).filter(x => x.n > 0);
    return { n, ready: true, thin: n < HERO_COACH_FIRM, catalog, focus: suggestHabit(catalog), agg: aggregateGames(rows, items, heroName) };
  }

  /* ---- the state of your game: what a coach would tell you (#/report) ----
     Each note pairs something you do well with the habit that undoes it: "good at / but you / so".
     Rules are judged against the OTHER ELEVEN PLAYERS in the same games, never a fixed target: per game, did you
     keep the rule minus the share of the lobby that did. A hero is judged against the rest of your own games.
     Nothing is called unless it clears NOISE_Z standard errors AND points the same way in both halves of the
     sample. 'sure' needs REPORT_SURE_Z (about 5% across the seven checks together); anything between the two is
     'maybe', because with a dozen heroes a pure coin-flip player still shows a "maybe" hero about 4 times in 10
     (simulated in tests.js). Deaths before 9:00 are left out on purpose: they are context, not a leak. */
  const REPORT_N = 60, REPORT_MIN = 15, REPORT_SURE_Z = 2.7, REPORT_HERO_MIN = 15, REPORT_FOE_MIN = 30, REPORT_FOE_Z = 3, REPORT_WEEK = 5;
  const REPORT_TOPICS = [['souls', ['farm_mid', 'lane_souls', 'mid_bank']], ['fights', ['mid_obj', 'mid_nocaught', 'mid_nolone', 'mid_le2']]];
  /* The snapshot column behind a rule, for a plain "you vs the lobby" figure at 20:00. */
  const REPORT_COL = { mid_bank: 13, mid_obj: 12 };
  const seatOfPlayer = (D, p) => Object.assign({}, D, { players: D.players.map(q => q === p ? Object.assign({}, q, { items: q.items || [] }) : q.items ? Object.assign({}, q, { items: null }) : q) });
  /* Paired differences (you minus the lobby, one per game) -> { d, z, halves } or null. */
  function pairedCall(xs) {
    const n = xs.length;
    if (n < REPORT_MIN) return null;
    const d = mean(xs), se = Math.sqrt(xs.reduce((s, x) => s + (x - d) ** 2, 0) / (n - 1) / n), h = Math.floor(n / 2);
    const same = mean(xs.slice(0, h)) * d > 0 && mean(xs.slice(h)) * d > 0;
    const z = se > 0 ? d / se : 0;
    return { d, z, level: !same || Math.abs(z) < NOISE_Z ? null : Math.abs(z) >= REPORT_SURE_Z ? 'sure' : 'maybe' };
  }
  /* Souls you gained 9:00–20:00 minus the lobby average, for one game (null if it ended earlier). */
  function midFarm(D) {
    const me = meOf(D);
    if (!me || D.dur < MID_T) return null;
    const gain = p => { const a = snapAtT(p, LANE_END), b = snapAtT(p, MID_T); return a && b ? b[1] - a[1] : null; };
    const mine = gain(me), rest = D.players.filter(p => p !== me).map(gain).filter(x => x != null);
    return mine == null || !rest.length ? null : { me: mine, ref: mean(rest) };
  }
  function reportRule(id, entries, items, badge) {
    const rows = [];
    for (const e of entries) {
      if (!e.m || !e.D) continue;
      const me = meOf(e.D);
      if (id === 'farm_mid') { const f = midFarm(e.D); if (f) rows.push({ m: e.m, me: f.me, ref: f.ref, pass: f.me >= f.ref }); continue; }
      const h = habitById(id), mine = h.test(e.m, e.L, e.D, items);
      if (mine == null) continue;
      const rest = e.D.players.filter(p => p !== me).map(p => h.test(e.m, e.L, seatOfPlayer(e.D, p), items)).filter(x => x != null);
      if (!rest.length) continue;
      const col = REPORT_COL[id], s = col && snapAtT(me, MID_T);
      rows.push({ m: e.m, me: mine ? 1 : 0, ref: mean(rest.map(Number)), pass: mine,
        fig: s ? [s[col], mean(e.D.players.filter(p => p !== me).map(p => snapAtT(p, MID_T)).filter(Boolean).map(q => q[col]))] : null });
    }
    const call = pairedCall(rows.map(r => r.me - r.ref));
    const out = { kind: id === 'farm_mid' ? 'farm' : 'rule', id, n: rows.length, level: call ? call.level : null, dir: call ? Math.sign(call.d) : 0, z: call ? call.z : 0,
      me: rows.length ? mean(rows.map(r => r.me)) : null, ref: rows.length ? mean(rows.map(r => r.ref)) : null, rows };
    const figs = rows.filter(r => r.fig).map(r => r.fig);
    out.fig = figs.length ? { me: mean(figs.map(f => f[0])), ref: mean(figs.map(f => f[1])) } : null;
    /* Wins per 100 games from keeping it FOCUS_GRAD often (7 in 10) instead of as often as you do now, at the
       middle of the rulebook's range. mid-game farm has no proven worth yet (#49), so it has none here. */
    const w = ruleWorth(id, badge), goal = FOCUS_GRAD[0] / FOCUS_GRAD[1];
    out.worth = w && out.me != null && out.me < goal ? 100 * (goal - out.me) * (w[0] + w[1]) / 2 : null;
    return out;
  }
  /* Win rate on one subset of games vs all the others: shrunk edge, z, and whether both halves agree. */
  function subsetCall(ms, rest, sureZ) {
    const n = ms.length, k = rest.length, won = xs => xs.filter(m => m.won).length;
    if (!n || !k) return null;
    const a = won(ms) / n, b = won(rest) / k, p = (won(ms) + won(rest)) / (n + k), se = Math.sqrt(p * (1 - p) * (1 / n + 1 / k)), h = Math.floor(n / 2);
    const z = se > 0 ? (a - b) / se : 0, half = xs => xs.length ? won(xs) / xs.length - b : 0;
    const same = half(ms.slice(0, h)) * z > 0 && half(ms.slice(h)) * z > 0;
    return { n, me: a, ref: b, z, dir: Math.sign(z), edge: (won(ms) + HERO_INS_K * b) / (n + HERO_INS_K) - b, level: !same || Math.abs(z) < NOISE_Z ? null : Math.abs(z) >= sureZ ? 'sure' : 'maybe' };
  }
  function reportHeroes(recent) {
    const last = recent.slice(-REPORT_N), out = [];
    for (const hero of new Set(recent.map(m => m.hero))) {
      const ms = recent.filter(m => m.hero === hero);
      if (ms.length < REPORT_HERO_MIN) continue;
      const c = subsetCall(ms, recent.filter(m => m.hero !== hero), REPORT_SURE_Z);
      if (!c || !c.level) continue;
      const played = last.filter(m => m.hero === hero).length;
      // Advice about a hero you no longer pick is no use: it has to show up in your last REPORT_N games.
      if (!played) continue;
      out.push(Object.assign(c, { kind: 'hero', id: 'hero', hero, played, of: last.length, worth: c.dir < 0 ? -100 * c.edge * played / last.length : null }));
    }
    return out;
  }
  /* The enemy hero you do worst against. Called only past REPORT_FOE_Z: there are ~40 heroes to be fooled by. */
  function reportFoe(recent, lobbies) {
    const by = new Map(), all = [];
    for (const m of recent) {
      const L = lobbies && lobbies[m.id];
      if (!L || !L.p[L.me]) continue;
      all.push(m);
      for (const h of new Set(L.p.filter(p => p[0] !== L.p[L.me][0]).map(p => p[7]))) { if (!by.has(h)) by.set(h, []); by.get(h).push(m); }
    }
    const rows = [...by].filter(([h, ms]) => h && ms.length >= REPORT_FOE_MIN).map(([hero, ms]) => {
      const ids = new Set(ms.map(m => m.id)), c = subsetCall(ms, all.filter(m => !ids.has(m.id)), REPORT_FOE_Z);
      return c && Object.assign(c, { hero });
    }).filter(Boolean).sort((a, b) => a.z - b.z);
    const w = rows[0];
    return w && w.z < 0 ? { hero: w.hero, n: w.n, me: w.me, ref: w.ref, called: w.level === 'sure', of: all.length } : null;
  }
  /* entries: [{ m, L, D }] oldest first (your last REPORT_N games); games: every match, oldest first.
     -> { n, ready, need, notes: [{ topic, good, bad, week }], foe }. Notes with a leak come first: sure before
     maybe, then by what fixing it is worth. week: your last REPORT_WEEK games on that note's fix, oldest first. */
  function coachReport(entries, games, lobbies, items, badge, now) {
    const rows = (entries || []).filter(e => e && e.m && e.D && meOf(e.D)), n = rows.length;
    const recent = (games || []).filter(m => now - m.t <= HERO_INS_DAYS * 86400);
    if (n < REPORT_MIN) return { n, ready: false, need: REPORT_MIN - n, notes: [], foe: null };
    const rank = xs => xs.sort((a, b) => (b.level === 'sure') - (a.level === 'sure') || (b.worth || 0) - (a.worth || 0) || Math.abs(b.z) - Math.abs(a.z))[0] || null;
    const strong = xs => xs.sort((a, b) => Math.abs(b.z) - Math.abs(a.z))[0] || null;
    const notes = [], add = (topic, found, week) => {
      const good = strong(found.filter(f => f.level && f.dir > 0)), bad = rank(found.filter(f => f.level && f.dir < 0));
      if (good || bad) notes.push({ topic, good, bad, week: week(good, bad) });
    };
    for (const [topic, ids] of REPORT_TOPICS) add(topic, ids.map(id => reportRule(id, rows, items, badge)), (good, bad) => (bad || good).rows.slice(-REPORT_WEEK).map(r => r.pass));
    add('heroes', reportHeroes(recent), (good, bad) => recent.slice(-REPORT_WEEK).map(m => bad ? m.hero !== bad.hero : m.hero === good.hero));
    for (const x of notes) for (const f of [x.good, x.bad]) if (f) delete f.rows;
    const key = x => x.bad ? [1, x.bad.level === 'sure' ? 1 : 0, x.bad.worth || 0] : [0, x.good.level === 'sure' ? 1 : 0, Math.abs(x.good.z)];
    notes.sort((a, b) => { const p = key(a), q = key(b); return q[0] - p[0] || q[1] - p[1] || q[2] - p[2]; });
    return { n, ready: true, need: 0, days: HERO_INS_DAYS, notes, foe: reportFoe(recent, lobbies) };
  }

  const FOCUS_SYSTEM = [
    'You are a Deadlock coach choosing ONE habit for the player to work on next.',
    'You get the player\'s recent stats and Climb\'s rulebook: rules proven on 63,000 ranked matches to raise win rate for the same player, each with what it is worth at this player\'s rank (win-rate points), how often the player keeps it, and how often they broke it in their losses.',
    'Rules:',
    '- Choose only an id from the catalog with eligible=true. Prefer rules the player keeps less than 70% of the time.',
    '- Pick the rule most likely to win them games: high worth at their rank AND often broken in their losses.',
    '- "why" cites the numbers. "how" gives 2–3 concrete things to do in-game to pass it. No invented hero or item facts.',
  ].join('\n');
  const focusSchema = ids => ({
    type: 'OBJECT',
    properties: {
      habit_id: { type: 'STRING', enum: ids },
      why: { type: 'STRING', description: 'One or two sentences with the numbers.' },
      how: { type: 'ARRAY', minItems: 2, maxItems: 3, items: { type: 'STRING' } },
    },
    required: ['habit_id', 'why', 'how'],
  });

  const Engine = {
    REPORT_N, REPORT_MIN, REPORT_SURE_Z, REPORT_HERO_MIN, REPORT_FOE_MIN, coachReport,
    freshness,
    EARLY_RESPAWN_S, earlyDeathCost, earlyDeathCostMean,
    SQUAD_V, SQUAD_DAYS, BOARD_MIN, squadRow, versus, friendBoard, scorecard, DUO_SYSTEM, DUO_SCHEMA, duoBrief,
    earlyRates, nextRankPlan, calibration, lastSession, FRIEND_MIN, friendStats, asPlayer, duo,
    DETAIL_V, wpAt, wpWeights, gapsAt, winTimeline, deathCosts, turningPoints,
    HERO_COACH_MIN, HERO_COACH_FIRM, heroCoach, focusImpact, FARM_SRC, FARM_T, FARM_MIN_GAMES, FARM_MIN_GAP, laneSide, laneColor, farmAt, farmRatio, farmLanes, farmSeries, farmProfile, IMPACT_BEFORE_N, rankForecast, nextBadge, rankStatus, roadTier, rankOutlook, OUTLOOK_N, OUTLOOK_K, OUTLOOK_DRIFT, OUTLOOK_STEP, matchRanks, MATCH_TAGS, matchTags, LANE_END, playerRankAt, avgBadge, heroRecord, heroTags, TAG_K, matchTotals, matchDays, heroInsights, HERO_INS_DAYS, HERO_INS_MIN, HERO_INS_K, stackBoard, STACK_K, STACK_MIN, RANK_PROJ_AT, RANK_FC_N, RANK_FC_MIN,
    HABITS, RULES, PROVEN, LEGACY_HABIT, isLegacyHabit, ruleWorth, rankBandOf, ruleCard, RULE_MIN_GAMES, FOCUS_MIN_GAMES, FOCUS_GRAD, FOCUS_MIN_LIFT, habitById, habitResults, habitCatalog, suggestHabit, focusProgress, FOCUS_SYSTEM, focusSchema,
    aggregateGames, analysisBrief, ANALYSIS_SYSTEM, ANALYSIS_SCHEMA, FAST_DEATH_S,
    compactItems, compactMatchDetail, mapZone, debriefBrief, DEBRIEF_SYSTEM, DEBRIEF_SCHEMA,
    LOBBY_V, TAG2_LABEL, LADDER_TIERS, LADDER_METRICS,
    parseSteamInput, lobbyImpact, gameRole, roleSummary, compactHeroStats, rankLadder, ladderSE, LADDER_MIN_N,
    BENCH_TIMES, BENCH_STATS, BENCH_MIN_PATCH, BENCH_WIDE_DAYS,
    lastBigPatch, benchWindow, compactCurve,
    ACCOUNT_ID, MIN_HERO_GAMES, COMPARE_N, TIER_NAMES,
    ladder, normalizeMatch, normalizeHistory, matchFromMeta, mergeAdded, compactLobby, lobbyStats, perfScores, classify,
    seasonOf, sessionOf, windowsFor, summarize, rankUnit, verdict, NOISE_Z, VERDICT_MIN_N, rankSeries, heroBreakdown, badgeName,
  };
  root.Engine = Engine;
  if (typeof module === 'object' && module.exports) module.exports = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
