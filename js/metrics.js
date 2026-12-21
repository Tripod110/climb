/* What one game says about how you played. Pure: a match row from deadlock-api in, a number out (null = can't say).
   A row is { dur, won, t, id, badge, p } where p is the player as /v1/matches/metadata returns them. */
export const LANE_END = 540, MID_END = 1200;

export const toRow = (m, p) => ({ id: m.match_id, t: typeof m.start_time === 'number' ? m.start_time : Date.parse(String(m.start_time).replace(' ', 'T') + 'Z') / 1000,
  dur: m.duration_s, won: p.team === m.winning_team, badge: p.player_rank_initial_display_rank || 0, hero: p.hero_id, k: p.kills, d: p.deaths, a: p.assists, p });

const at = (r, t) => { if (r.dur < t) return null; let b = null; for (const s of r.p.stats || []) if (s.time_stamp_s <= t) b = s; return b; };
const upTo = key => t => r => { const s = at(r, t); return s ? s[key] : null; };
const between = (key, a, b) => r => { const x = at(r, a), y = at(r, b); return x && y ? y[key] - x[key] : null; };
/* An ability is maxed on its 4th entry: the unlock plus three upgrades. */
const maxedAt = id => r => { const e = (r.p.items || []).filter(i => i.item_id === id).sort((x, y) => x.game_time_s - y.game_time_s)[3]; return e ? e.game_time_s : null; };

export const METRICS = {
  jungle20: upTo('neutral_kills')(MID_END),
  jungle69: between('neutral_kills', 360, LANE_END),
  heal9: upTo('self_healing')(LANE_END),
  hitsMid: r => { const h = between('hero_bullets_hit', LANE_END, MID_END)(r); return h == null ? null : h / 11; },
  souls20: upTo('net_worth')(MID_END),
  taken20: upTo('player_damage_taken')(MID_END),
  dealt20: upTo('player_damage')(MID_END),
  deaths20: upTo('deaths')(MID_END),
};
export const metric = key => METRICS[key] || (key.startsWith('maxed:') ? maxedAt(Number(key.slice(6))) : null);

export const bought = ids => r => (r.p.items || []).some(i => ids.includes(i.item_id));

export const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };

/* One metric over many games: average, spread, and how often each third of players won. */
export function summarise(rows, key, keep) {
  const f = metric(key), v = rows.filter(r => !keep || keep(r)).map(r => ({ x: f(r), won: r.won })).filter(o => o.x != null && Number.isFinite(o.x));
  if (v.length < 5) return null;
  const s = v.slice().sort((a, b) => a.x - b.x), k = Math.floor(s.length / 3), third = i => s.slice(i * k, i === 2 ? s.length : (i + 1) * k);
  const xs = v.map(o => o.x);
  return { n: v.length, mean: mean(xs), se: sd(xs) / Math.sqrt(xs.length),
    thirds: [0, 1, 2].map(i => { const q = third(i); return { from: q[0].x, to: q[q.length - 1].x, n: q.length, win: mean(q.map(o => +o.won)) }; }) };
}
