/* deadlock-api, one request at a time. Nothing leaves the browser except the account and match numbers it needs. */
const BASE = 'https://api.deadlock-api.com', wait = ms => new Promise(r => setTimeout(r, ms));
let line = Promise.resolve();
const queue = fn => { const p = line.then(fn); line = p.catch(() => {}).then(() => wait(400)); return p; };
async function call(path, opt) {
  for (let i = 0; ; i++) {
    const r = await fetch(BASE + path, opt);
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && i < 2) { await wait(1000 * Math.min(20, Number(r.headers.get('retry-after')) || 5)); continue; }
    throw Object.assign(new Error('deadlock-api said ' + r.status), { status: r.status });
  }
}
const get = path => queue(() => call(path));

export const findPlayers = q => get('/v1/players/steam-search?limit=8&search_query=' + encodeURIComponent(q));
export const profile = id => get('/v1/players/steam?account_ids=' + id).then(r => r[0] || null);
export const heroGames = (account, hero, limit) => get('/v1/matches/metadata?' + new URLSearchParams({ include_info: true, include_player_info: true, include_player_stats: true, include_player_items: true, include_player_death_details: true,
  account_ids: account, only_filtered_players: true, hero_ids: hero, game_mode: 'normal', min_duration_s: 900, order_by: 'start_time', order_direction: 'desc', limit }));
export const fullMatch = id => get(`/v1/matches/${id}/metadata`).then(r => r.match_info);

/* When an ability was cast in one match, read from its replay. null = the replay isn't available. */
export async function casts(matchId, table) {
  const queries = [`SELECT DISTINCT "m_flCooldownStart" AS s FROM ${table}`, 'SELECT max("m_pGameRules__m_flGameStartTime") AS gst FROM CCitadelGameRulesProxy'];
  let job;
  try { job = await queue(() => call('/v1/matches/demo/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ match_id: matchId, format: 'ndjson', queries }) })); }
  catch (e) { if (e.status === 404 || e.status === 400) return null; throw e; }
  for (let i = 0; i < 30; i++) {
    await wait(4000);
    const s = await get('/v1/matches/demo/query/' + job.job_id);
    if (s.status === 'failed') return null;
    if (s.status !== 'done') continue;
    const [c, g] = await Promise.all(s.result_urls.map(async u => {
      const buf = new Uint8Array(await (await fetch(u)).arrayBuffer());
      return new TextDecoder().decode(window.fzstd.decompress(buf)).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    }));
    return c.map(x => x.s).filter(x => x > 0).map(x => x - g[0].gst).filter(x => x >= 0);
  }
  return null;
}
