/* Builds data/bench.json: how each playbook hero is played at each rank band. Run: node tools/bench.js (one request per hero and band). */
import fs from 'node:fs';
import { PLAYBOOKS } from '../js/playbooks/index.js';
import { toRow, summarise, bought } from '../js/metrics.js';
const BANDS = [['1-2', 11, 26], ['3-4', 31, 46], ['5-6', 51, 66], ['7-8', 71, 86], ['high', 101, 116]];
const days = 45, since = Math.floor(Date.now() / 1000) - days * 86400, out = { made: new Date().toISOString().slice(0, 10), days, heroes: {} };
for (const pb of PLAYBOOKS) {
  const H = out.heroes[pb.id] = {};
  for (const [band, lo, hi] of BANDS) {
    const q = new URLSearchParams({ include_info: true, include_player_info: true, include_player_stats: true, include_player_items: true, hero_ids: pb.id, min_average_badge: lo, max_average_badge: hi,
      game_mode: 'normal', min_unix_timestamp: since, min_duration_s: 1200, order_by: 'start_time', order_direction: 'desc', limit: 240 });
    const r = await fetch('https://api.deadlock-api.com/v1/matches/metadata?' + q);
    if (!r.ok) throw new Error(band + ' ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const rows = (await r.json()).flatMap(m => m.players.filter(p => p.hero_id === pb.id).map(p => toRow(m, p)));
    const B = H[band] = { games: rows.length, metrics: {} };
    for (const x of [...pb.points, ...pb.fine]) { const k = x.build ? x.metric + '@' + x.id : x.metric; const s = summarise(rows, x.metric, x.build ? bought(x.build) : null); if (s) B.metrics[k] = s; }
    console.log(pb.name, band, rows.length, Object.entries(B.metrics).map(([k, s]) => `${k} ${s.mean.toFixed(1)} n${s.n} win ${s.thirds.map(t => Math.round(100 * t.win)).join('/')}`).join(' | '));
    await new Promise(z => setTimeout(z, 3000));
  }
}
fs.writeFileSync(new URL('../data/bench.json', import.meta.url), JSON.stringify(out, (k, v) => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v));
