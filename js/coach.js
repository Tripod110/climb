/* The coach: your games + a hero's playbook + how others play that hero -> what to work on. Pure, no page code. */
import { metric, summarise, bought, mean, LANE_END, MID_END } from './metrics.js';

export const GAMES = 25, MIN_GAMES = 8, LAST = 5;
const BANDS = ['1-2', '3-4', '5-6', '7-8', 'high'];
/* badge = tier * 10 + subrank. Tiers 9 and 10 have no band of their own, so they compare with 7-8. */
export const bandOf = badge => { const t = Math.floor((badge || 0) / 10); return !t ? '3-4' : t <= 2 ? '1-2' : t <= 4 ? '3-4' : t <= 6 ? '5-6' : t <= 10 ? '7-8' : 'high'; };

const keyOf = x => x.build ? x.metric + '@' + x.id : x.metric;
/* Do players who do more of this win more? Top third against bottom third, inside each band, then pooled from your band up. */
export function evidence(hero, x, band) {
  let d = 0, w = 0, n = 0;
  for (const b of BANDS.slice(BANDS.indexOf(band))) {
    const s = hero[b] && hero[b].metrics[keyOf(x)];
    if (!s) continue;
    const [lo, , hi] = s.thirds, best = x.more ? hi : lo, worst = x.more ? lo : hi, p = (best.win * best.n + worst.win * worst.n) / (best.n + worst.n), v = p * (1 - p) * (1 / best.n + 1 / worst.n);
    if (v > 0) { d += (best.win - worst.win) / v; w += 1 / v; n += s.n; }
  }
  if (!w) return { level: 'habit', lift: 0, n: 0 };
  const lift = d / w, z = lift * Math.sqrt(w);
  const own = hero[band] && hero[band].metrics[keyOf(x)], t = own && own.thirds;
  return { level: z >= 2.5 ? 'wins' : 'habit', lift, z, n, atYourRank: !!t && (x.more ? t[2].win - t[0].win : t[0].win - t[2].win) > 0.05 };
}

/* 'work' = clearly short of high-rank play and not already ahead of your own rank. */
function judge(rows, x, hero, band) {
  const keep = x.build ? bought(x.build) : null, me = summarise(rows, x.metric, keep), k = keyOf(x);
  const peer = hero[band] && hero[band].metrics[k], high = hero.high && hero.high.metrics[k];
  if (!me || me.n < MIN_GAMES || !peer || !high) return null;
  const s = x.more ? 1 : -1, zHigh = s * (high.mean - me.mean) / Math.hypot(me.se, high.se), zPeer = s * (peer.mean - me.mean) / Math.hypot(me.se, peer.se);
  return { me, peer, high, zHigh, zPeer, state: zHigh >= 2 && zPeer > -1 ? 'work' : 'fine' };
}

/* rows newest or oldest first; marks: { pointId: 'useful'|'obvious'|'wrong' }. */
export function session(allRows, pb, bench, marks = {}) {
  const rows = allRows.slice().sort((a, b) => a.t - b.t).slice(-GAMES), hero = bench.heroes[pb.id];
  const badge = (rows.slice().reverse().find(r => r.badge) || {}).badge || 0, band = bandOf(badge);
  const base = { hero: pb.id, name: pb.name, games: rows.length, wins: rows.filter(r => r.won).length, badge, band };
  if (rows.length < MIN_GAMES || !hero) return { ...base, ready: false, need: MIN_GAMES - rows.length, points: [], hidden: [], fine: [] };
  const work = [], fine = [];
  for (const x of pb.points) {
    const j = judge(rows, x, hero, band);
    if (!j) continue;
    if (j.state === 'fine') { fine.push({ text: x.ok, done: true, id: x.id }); continue; }
    const goal = j.zPeer > 1 ? j.peer.mean : j.high.mean, f = metric(x.metric), keep = x.build ? bought(x.build) : () => true;
    const recent = rows.filter(keep).map(r => ({ id: r.id, won: r.won, x: f(r) })).filter(o => o.x != null).slice(-LAST).map(o => ({ ...o, hit: x.more ? o.x >= goal : o.x <= goal }));
    work.push({ ...x, ...j, goal, goalIs: j.zPeer > 1 ? 'your rank' : 'high rank', recent, fixing: recent.length === LAST && recent.filter(o => o.hit).length >= 4, evidence: evidence(hero, x, band), mark: marks[x.id] || null });
  }
  work.sort((a, b) => a.fixing - b.fixing || (b.evidence.level === 'wins') - (a.evidence.level === 'wins') || b.zHigh - a.zHigh);
  for (const x of pb.fine) { const j = judge(rows, x, hero, band); if (j && (x.more ? j.me.mean >= j.peer.mean - j.me.se : j.me.mean <= j.peer.mean + j.me.se)) fine.push({ text: x.text, id: x.metric }); }
  const off = p => p.mark === 'obvious' || p.mark === 'wrong';
  return { ...base, ready: true, points: work.filter(p => !off(p)), hidden: work.filter(off), fine };
}

/* Casts of the main button in one replay -> the longest stretch you were alive without it, 9:00–20:00. */
export function castGaps(casts, deaths, from = LANE_END, to = MID_END) {
  const t = casts.filter(c => c >= 0).sort((a, b) => a - b).filter((c, i, a) => !i || c - a[i - 1] > 1.5), gaps = [];
  for (let i = 1; i < t.length; i++) if (t[i - 1] >= from && t[i] <= to && !deaths.some(d => d >= t[i - 1] && d <= t[i])) gaps.push({ from: t[i - 1], to: t[i], s: t[i] - t[i - 1] });
  gaps.sort((a, b) => b.s - a.s);
  const all = gaps.reduce((s, g) => s + g.s, 0);
  return { casts: t, by20: t.filter(c => c <= MID_END).length, worst: gaps[0] || null, gaps: gaps.slice(0, 6), idle: all ? gaps.filter(g => g.s > 30).reduce((s, g) => s + g.s, 0) / all : null };
}

/* What you were doing in that stretch, from everyone's positions (one sample a second). */
export function describeGap(match, slot, g) {
  const P = match.match_paths, me = P && P.paths.find(p => p.player_slot === slot), mine = match.players.find(p => p.player_slot === slot);
  if (!me || !mine) return null;
  const R = P.x_resolution, pos = (q, t) => t < q.x_pos.length ? [q.x_min + q.x_pos[t] * (q.x_max - q.x_min) / R, q.y_min + q.y_pos[t] * (q.y_max - q.y_min) / R] : null;
  const foes = match.players.filter(p => p.team !== mine.team).map(p => ({ q: P.paths.find(z => z.player_slot === p.player_slot), dead: p.death_details || [] })).filter(f => f.q);
  let near = 0, n = 0, walked = 0;
  for (let t = Math.ceil(g.from); t < g.to; t++) {
    const a = pos(me, t), b = pos(me, t - 1);
    if (!a) continue;
    n++;
    if (b) walked += Math.min(60, Math.hypot(a[0] - b[0], a[1] - b[1]) / 39.37);
    if (foes.some(f => { const c = pos(f.q, t); return c && !f.dead.some(d => t >= d.game_time_s && t < d.game_time_s + d.death_duration_s) && Math.hypot(a[0] - c[0], a[1] - c[1]) < 1200; })) near++;
  }
  if (!n) return null;
  const share = near / n;
  return { share, walked: Math.round(walked), kind: share >= 0.5 ? 'fight' : share <= 0.25 ? 'empty' : 'mixed' };
}

/* The clip has to show the mistake the advice is about: enemies near (Lash's Flog) or nobody near (Mina's camps). */
export const CLIP_MIN = { fight: 20, empty: 45 };
export const fits = (what, want) => !!what && (want === 'empty' ? what.share <= 0.25 : what.share >= 0.4);

/* Two sessions side by side: what you do on both, and what only one of them needs. */
export function compare(a, b, replays) {
  const idle = h => { const v = (replays[h] || []).map(r => r.idle).filter(x => x != null); return v.length ? mean(v) : null; };
  return [a, b].map(s => ({ name: s.name, hero: s.hero, wins: s.wins, games: s.games, idle: idle(s.hero), replays: (replays[s.hero] || []).length, lead: s.points[0] || null, fine: s.fine }));
}
