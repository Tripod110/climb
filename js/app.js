import * as api from './api.js';
import { settings, cache } from './store.js';
import { PLAYBOOKS, playbook } from './playbooks/index.js';
import { toRow } from './metrics.js';
import { session, castGaps, describeGap, compare, fits, CLIP_MIN, GAMES } from './coach.js';
import * as page from './page.js';

const $ = s => document.querySelector(s), main = $('#main'), FRESH = 10 * 60e3, REPLAYS = 6, HIGH_IDLE = 0.4;
const S = { account: settings.get('account', null), name: settings.get('name', ''), marks: settings.get('marks', {}), rows: {}, clip: {}, error: null, bench: null };
const route = () => location.hash.replace(/^#\/?/, '') || String(settings.get('hero', PLAYBOOKS[0].id));

async function loadHero(hero) {
  if (S.rows[hero]) return;
  const acct = S.account, key = `games3:${acct}:${hero}`, old = await cache.get(key);
  if (old && Date.now() - old.at < FRESH) { S.rows[hero] = old.rows; return; }
  try {
    const ms = await api.heroGames(acct, hero, GAMES);
    if (acct !== S.account) return;
    S.rows[hero] = ms.flatMap(m => m.players.filter(p => p.account_id === acct && p.hero_id === hero).map(p => toRow(m, p)));
    cache.set(key, { at: Date.now(), rows: S.rows[hero] });
  } catch (e) { if (!old) throw e; S.rows[hero] = old.rows; }
}

/* Reads the main ability's casts from the last few replays, then explains the longest gap. Each replay is read once, ever. */
async function loadClip(pb) {
  if (S.clip[pb.id]) return;
  const acct = S.account, rows = S.rows[pb.id].slice().sort((a, b) => b.t - a.t).slice(0, REPLAYS), st = S.clip[pb.id] = { loading: true, done: 0, total: rows.length, games: [] };
  await Promise.all(rows.map(async r => {
      const key = `casts1:${r.id}:${pb.id}`;
      let c = await cache.get(key);
      if (c === undefined) { try { c = await api.casts(r.id, pb.main.table); if (c || Date.now() / 1000 - r.t > 7 * 86400) cache.set(key, c); } catch { c = null; } }
      if (acct !== S.account) return;
      if (c && c.length) st.games.push({ id: r.id, t: r.t, won: r.won, dur: r.dur, slot: r.p.player_slot, ...castGaps(c, (r.p.death_details || []).map(d => d.game_time_s)) });
      st.done++; draw();
  }));
  st.checked = st.games.length;
  const want = pb.main.clip, tries = st.games.flatMap(g => g.gaps.filter(x => x.s >= CLIP_MIN[want]).map(x => ({ g, x }))).sort((p, q) => q.x.s - p.x.s), full = {};
  let best = null;
  for (const { g, x } of tries) {
    const key = `gap1:${g.id}:${pb.id}:${Math.round(x.from)}`;
    let what = await cache.get(key);
    if (what === undefined) { try { full[g.id] = full[g.id] || await api.fullMatch(g.id); what = describeGap(full[g.id], g.slot, x); cache.set(key, what); } catch { what = null; } }
    if (acct !== S.account) return;
    if (fits(what, want)) { best = { ...g, worst: x, what }; break; }
  }
  st.best = best; st.loading = false;
  if (acct === S.account) draw();
}

function draw() {
  const at = route(), focus = document.activeElement && document.activeElement.dataset ? { ...document.activeElement.dataset } : {};
  $('#who').hidden = !S.account; $('#who').textContent = S.name || 'You'; $('#who').title = 'Change player';
  $('#tabs').innerHTML = S.account ? [...PLAYBOOKS.map(p => [String(p.id), p.name]), ['both', 'Side by side']].map(([h, n]) => `<a href="#/${h}"${h === at ? ' aria-current="page"' : ''}>${n}</a>`).join('') : '';
  if (!S.account) { main.innerHTML = page.welcomeHtml(); return; }
  if (S.error) { main.innerHTML = `<div class="empty"><h1>Couldn’t load your games.</h1><p>${page.esc(S.error)}</p><button type="button" class="go" data-retry>Try again</button></div>`; return; }
  const need = at === 'both' ? PLAYBOOKS.slice(0, 2) : [playbook(at)];
  if (!need[0]) { location.hash = '#/'; return; }
  if (!S.bench || need.some(p => !S.rows[p.id])) { main.innerHTML = '<div class="empty"><h1>Watching your games…</h1></div>'; return; }
  const ses = need.map(p => session(S.rows[p.id], p, S.bench, S.marks));
  if (at === 'both') { const reps = {}; for (const p of need) reps[p.id] = (S.clip[p.id] || {}).games || []; main.innerHTML = page.compareHtml(compare(ses[0], ses[1], reps), HIGH_IDLE); }
  else main.innerHTML = page.sessionHtml(ses[0], need[0], page.clipHtml(need[0], S.clip[at] || { loading: true, done: 0, total: 0 }));
  if (focus.mark) { const b = main.querySelector(`[data-mark="${focus.mark}"][data-id="${focus.id}"]`); if (b) b.focus(); }
}

async function go() {
  S.error = null; draw();
  if (!S.account) return;
  const at = route(), need = at === 'both' ? PLAYBOOKS.slice(0, 2) : [playbook(at)].filter(Boolean);
  if (at !== 'both' && need[0]) settings.set('hero', need[0].id);
  try {
    if (!S.bench) S.bench = await (await fetch('data/bench.json')).json();
    for (const p of need) await loadHero(p.id);
    draw();
    for (const p of need) if (S.rows[p.id].length) await loadClip(p);
  } catch (e) { S.error = e.message; draw(); }
}
function setAccount(id, name) { Object.assign(S, { account: id, name: name || '', rows: {}, clip: {} }); settings.set('account', id); settings.set('name', S.name); go(); }

/* A profile link or Steam ID becomes an account number; anything else is a name to search. */
function accountFrom(q) { const m = q.match(/7656\d{13}/); if (m) return Number(BigInt(m[0]) - 76561197960265728n); return /^\d{4,10}$/.test(q) ? Number(q) : null; }
document.addEventListener('submit', async e => {
  if (e.target.id !== 'find') return;
  e.preventDefault();
  const q = $('#q').value.trim(), id = accountFrom(q), out = $('#found');
  out.innerHTML = '<p class="quiet">Looking…</p>';
  try { if (id) { const p = await api.profile(id).catch(() => null); setAccount(id, p && p.personaname); } else out.innerHTML = page.foundHtml(await api.findPlayers(q)); }
  catch (x) { out.innerHTML = `<p class="quiet">Couldn’t search right now: ${page.esc(x.message)}</p>`; }
});
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'who') setAccount(null, '');
  else if (b.dataset.acct) setAccount(Number(b.dataset.acct), b.querySelector('b').textContent);
  else if (b.dataset.mark) { const id = b.dataset.id; if (S.marks[id] === b.dataset.mark) delete S.marks[id]; else S.marks[id] = b.dataset.mark; settings.set('marks', S.marks); draw(); }
  else if ('unhide' in b.dataset) { for (const p of playbook(route()).points) if (S.marks[p.id] !== 'useful') delete S.marks[p.id]; settings.set('marks', S.marks); draw(); }
  else if (b.dataset.copy) navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = b.dataset.copy; }, 1200); }).catch(() => {});
  else if ('retry' in b.dataset) go();
});
addEventListener('hashchange', () => { scrollTo(0, 0); go(); });
go();
