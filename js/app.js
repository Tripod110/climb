/* app.js — state, loading and routing. The page is four tabs (Overview, Matches, Heroes, Play
   time) plus About, addressed by the URL hash so the back button works. Views live in views.js
   and only turn the model into HTML; every number comes from Engine so the tests cover it. */
(function () {
  'use strict';
  const E = window.Engine, A = window.Api, S = window.Store, C = window.Charts, P = window.Play, V = window.Views, K = window.Coach;
  const LOG = window.CHANGELOG || [];
  const VERSION = LOG.length ? LOG[0].v : 0;
  const verName = v => '0.' + v;   // shown as 0.N: pre-1.0; the integer N stays the ?v= cache key
  const HISTORY_TTL = 3 * 60 * 1000;
  const ASSET_TTL = 7 * 86400 * 1000;
  const PROFILE_TTL = 86400 * 1000;
  const PATCH_TTL = 86400 * 1000;
  const CURVE_TTL = 3600 * 1000;   // the API caches analytics for an hour, so asking sooner gains nothing
  const BLEND_DAYS = 120;          // unranked games older than this never enter a baseline

  const $ = s => document.querySelector(s);

  const settings = Object.assign({ window: 'last20', blend: false, games: 'all', benchT: 1200, account: null }, S.get('settings', {}));

  /* One-time move from the single-account Climb (v1–v5): its caches sat at climb.<key> and the
     account was hard-coded. Adopt that account and carry its history over. */
  if (!settings.account && S.get('history', null)) {
    settings.account = E.ACCOUNT_ID;
    S.useAccount(settings.account);
    S.setData('history', S.get('history', null));
    S.set('history', null); S.set('lobbies', null); S.set('curves', null);
  }
  if (settings.seenV == null) settings.seenV = settings.account ? 0 : VERSION;
  S.set('settings', settings);

  const state = {
    coach: S.get('coach', { key: '', model: null, models: [] }),   // your Gemini key: this browser only
    items: S.get('items', null),          // { at, map: compactItems }
    coaching: {},                         // matchId -> 'working' while a debrief runs
    analyzing: null,                      // status text while the overall analysis runs
    detailsBusy: false,
    settings,
    assets: S.get('assets', null),        // { at, heroes: {id: {name, icon}}, tiers: [names] }
    patch: S.get('patch', null),          // { at, t }: the last big patch day
    helper: S.get('helper', null),        // last /sessions payload from the local helper, + `at`
    helperLive: false,
    status: '', busy: false,
    route: { tab: 'overview' },
    search: null,                         // onboarding: { q, results, busy, error }
    reviews: {},                          // matchId -> { status: 'loading'|'ready'|'error', done, of, M, error } (match review)
  };
  function loadAccountData() {
    S.useAccount(settings.account);
    state.history = S.getData('history', null);     // { at, matches: [...normalized] }
    state.added = S.getData('added', {});           // { matchId: match } games Valve's history left out, added by id
    state.lobbies = S.getData('lobbies', {});       // { matchId: compactLobby | null }
    state.curves = S.getData('curves', {});         // { key: { at, c } } curves + hero stats
    state.profile = S.getData('profile', null);     // { at, name, avatar, rank }
    state.debriefs = S.getData('debriefs', {});     // { matchId: { at, model, data } | { error } }
    state.details = S.getData('details', {});       // { matchId: compactMatchDetail } (last ~60)
    state.analysis = S.getData('analysis', null);   // { at, lastId, n, model, data } (+ error)
    state.focus = S.getData('focus', { active: null, history: [] });  // the focus loop (see Engine.focusProgress)
    // A focus on a habit Climb no longer offers (before the rulebook, 0.49) moves to Past habits as 'retired'.
    const fa = state.focus.active;
    if (fa && E.isLegacyHabit(fa.habit)) {
      state.focus.history.unshift({ habit: fa.habit, start: fa.start, end: Math.floor(Date.now() / 1000), baseline: fa.baseline ? fa.baseline.rate : null, rate: null, n: 0, verdict: 'early', outcome: 'retired' });
      state.focus.active = null;
      S.setData('focus', state.focus);
    }
    state.friends = S.getData('friends', null);     // { at, mates: [...mate-stats rows], people: {acct: {name, avatar, badge}} }
    state.squad = S.getData('squad', {});           // { matchId: Engine.squadRow } shared games, last SQUAD_DAYS
    state.matchPlayers = S.getData('matchPlayers', {});   // { matchId: { at, p: { acct: { rank, rec } } } } match page: everyone's rank + hero record
    state.duoCoach = S.getData('duoCoach', {});     // { friendAcct: { at, model, data } | { error } } "Coach us"
  }
  loadAccountData();

  // ---------------------------------------------------------------- model
  function model() {
    const all = E.mergeAdded((state.history && state.history.matches) || [], state.added);
    const ranked = all.filter(m => m.mode === 'ranked');
    const season = E.seasonOf(ranked);
    const since = season.length ? season[0].t : 0;
    // 'all' = every ranked + unranked game since the ranked season began. Rank points still come
    // only from ranked games (summarize skips null deltas), so the rank signal stays honest.
    const allMode = settings.games === 'all';
    const scope = allMode ? all.filter(m => m.t >= since) : season;
    const blendFrom = Math.max(since, Date.now() / 1000 - BLEND_DAYS * 86400);
    const pool = allMode ? scope
      : settings.blend ? all.filter(m => m.mode === 'ranked' ? m.t >= since : m.t >= blendFrom)
      : season;
    const perf = E.perfScores(pool, state.lobbies, scope, state.details);
    const w = E.windowsFor(settings.window, allMode ? scope : ranked);
    const cur = E.summarize(w.cur, perf, state.lobbies);
    const prev = w.prev.length ? E.summarize(w.prev, perf, state.lobbies) : null;
    const curRanked = E.summarize(w.cur.filter(m => m.mode === 'ranked'), perf, state.lobbies);
    const v = E.verdict(cur, prev, E.rankUnit(season));
    // One direction on Overview (#12): the outlook defers to the verdict's call.
    const dir = E.headlineDir(v), outlook = E.outlookFor(E.rankOutlook(ranked), dir);
    const seasonSum = E.summarize(season, perf, state.lobbies);
    const lastRanked = ranked[ranked.length - 1];
    const badge = (state.profile && state.profile.badge) || (lastRanked && lastRanked.badge) || null;
    return { all, ranked, season, scope, allMode, pool, perf, w, cur, prev, curRanked, v, dir, outlook, seasonSum, badge, ranks: E.matchRanks(all) };
  }

  // ---------------------------------------------------------------- context handed to views
  const heroName = id => (state.assets && state.assets.heroes[id] && state.assets.heroes[id].name) || 'Hero ' + id;
  const heroIcon = id => (state.assets && state.assets.heroes[id] && state.assets.heroes[id].icon) || '';
  const ctx = {
    E, A, C, P, state, settings, LOG, VERSION, verName,
    heroName, heroIcon,
    tiers: () => state.assets && state.assets.tiers,
    tierName: t => E.badgeName(t * 10, state.assets && state.assets.tiers),
    esc: s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    signed: C.signed, fmtInt: C.fmtInt,
    pct: x => x == null ? '—' : Math.round(x * 100) + '%',
    kfmt: v => v == null ? '—' : Math.abs(v) >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)),
    ago: t => {
      const s = Date.now() / 1000 - t;
      if (s < 60) return 'just now';
      if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm ago';
      if (s < 86400) return Math.round(s / 3600) + 'h ago';
      if (s < 86400 * 14) return Math.round(s / 86400) + 'd ago';
      return new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    },
    go: hash => { if (location.hash !== hash) location.hash = hash; else render(); },
    save: () => S.set('settings', settings),
    render: () => render(),
    benchPlan, ensureHeroLadder, searchAccount, setAccount, runDebrief, saveCoachKey, setCoachModel, clearCoach, ensureMatchDetail, matchWin, ensureDetails, runAnalysis, analysisEntries, ANALYSIS_N: 30,
    focusCatalog, focusNow, startFocus, endFocus, coachPickHabit,
    ensureFriends, ensureDetailsFor, friendList, entryOf: m => ({ m, L: state.lobbies[m.id], D: state.details[m.id] }), dismissRecap, dismissMissing, freshnessNow,
    addMatch, ensureSquad, squadRows, runDuoCoach, ensureMatchPlayers, ensureReview, retryReview,
  };

  // ---------------------------------------------------------------- routing + render
  function parseRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const tab = ['overview', 'coach', 'matches', 'match', 'heroes', 'friends', 'friend', 'play', 'about'].includes(parts[0]) ? parts[0] : 'overview';
    return { tab, id: parts[1] ? Number(parts[1]) : null, sub: parts[2] || null };
  }

  let lastDrawn = null;
  function render() {
    state.route = parseRoute();
    const onboarding = !settings.account;
    document.body.classList.toggle('onboarding', onboarding);
    renderTop(onboarding);
    const main = $('#view');
    if (onboarding) { V.welcome(main, ctx); return; }
    const M = model();
    ctx.M = M;
    const tab = state.route.tab === 'match' ? 'matches' : state.route.tab === 'friend' ? 'friends' : state.route.tab;
    document.querySelectorAll('#nav a').forEach(a => a.setAttribute('aria-current', a.dataset.tab === tab ? 'page' : 'false'));
    const view = state.route.tab === 'match' && state.route.sub === 'review' ? V.review
      : { overview: V.overview, coach: V.coach, matches: V.matches, match: V.match, heroes: V.heroes, friends: V.friends, friend: V.friend, play: V.play, about: V.about }[state.route.tab];
    // Views redraw the whole page as data arrives, so on the same page keep what you opened
    // (<details>) and where you scrolled sideways ([data-keep-x] strips).
    const here = location.hash, same = here === lastDrawn;
    const opened = same ? new Set([...main.querySelectorAll('details[open] > summary')].map(s => s.textContent)) : null;
    const scrolled = same ? [...main.querySelectorAll('[data-keep-x]')].map(el => [el.dataset.keepX, el.scrollLeft]) : [];
    view(main, ctx);
    lastDrawn = here;
    if (opened && opened.size) main.querySelectorAll('details > summary').forEach(s => { if (opened.has(s.textContent)) s.parentElement.open = true; });
    for (const [k, x] of scrolled) { const el = main.querySelector(`[data-keep-x="${k}"]`); if (el) el.scrollLeft = x; }
    $('#status').textContent = state.status;
  }

  function renderTop(onboarding) {
    $('#nav').hidden = onboarding;
    $('#refresh').hidden = onboarding;
    $('#refresh').disabled = state.busy;
    const p = state.profile;
    $('#who').hidden = onboarding;
    $('#who').innerHTML = onboarding ? '' : `
      ${p && p.avatar ? `<img src="${ctx.esc(p.avatar)}" alt="" width="28" height="28">` : '<span class="av-ph"></span>'}
      <span class="who-name">${ctx.esc((p && p.name) || 'Account ' + settings.account)}</span>`;
  }

  function setStatus(s) { state.status = s; const el = $('#status'); if (el) el.textContent = s; }

  // ---------------------------------------------------------------- account
  async function searchAccount(q) {
    const parsed = E.parseSteamInput(q);
    if (!parsed) return;
    if (parsed.account) { await setAccount(parsed.account); return; }
    state.search = { q, results: null, busy: true, error: null };
    render();
    try {
      const rows = await A.steamSearch(parsed.search);
      state.search = { q, busy: false, error: null, results: (rows || []).map(r => ({ account: r.account_id, name: r.personaname, avatar: r.avatarmedium || r.avatar, games: r.matches_played_last_30d })) };
    } catch (e) {
      state.search = { q, busy: false, results: null, error: 'Couldn’t search right now: ' + e.message };
    }
    render();
  }

  async function setAccount(acct) {
    settings.account = acct;
    settings.seenV = VERSION;
    ctx.save();
    state.search = null;
    loadAccountData();
    location.hash = '#/overview';
    render();
    await refresh(false);
  }

  // ---------------------------------------------------------------- loading
  async function loadAssets() {
    if (state.assets && Date.now() - state.assets.at < ASSET_TTL) return;
    const [heroes, ranks] = await Promise.all([A.heroes(), A.ranks()]);
    const h = {};
    for (const x of heroes) h[x.id] = { name: x.name, icon: x.images && (x.images.icon_image_small_webp || x.images.icon_image_small) };
    const t = [];
    for (const r of ranks) t[r.tier] = r.name;
    state.assets = { at: Date.now(), heroes: h, tiers: t };
    S.set('assets', state.assets);
  }

  async function loadProfile() {
    if (state.profile && Date.now() - state.profile.at < PROFILE_TTL) return;
    const acct = settings.account;
    const [p, r] = await Promise.all([A.steamProfile(acct).catch(() => null), A.rank(acct).catch(() => null)]);
    if (acct !== settings.account) return;
    state.profile = { at: Date.now(), name: p && p.personaname, avatar: p && (p.avatarmedium || p.avatar), badge: (r && r.badge) || null };
    S.setData('profile', state.profile);
  }

  async function loadHistory(force) {
    if (!force && state.history && Date.now() - state.history.at < HISTORY_TTL) return;
    const acct = settings.account;
    const rows = await A.history(acct);
    if (acct !== settings.account) return;
    state.history = { at: Date.now(), matches: E.normalizeHistory(rows) };
    S.setData('history', state.history);
  }

  async function loadPatch() {
    if (state.patch && Date.now() - state.patch.at < PATCH_TTL) return;
    const t = E.lastBigPatch(await A.bigPatchDays(), Date.now() / 1000);
    state.patch = { at: Date.now(), t };
    S.set('patch', state.patch);
  }

  /* Lobbies for every game in the pool (season, or season + blend). A cached lobby of an older
     shape counts as missing so roles get computed for it. */
  const nullTried = new Set();
  async function loadLobbies() {
    const acct = settings.account;
    // The season pool first (it feeds form and the verdict), then every older match so the
    // Matches tab can read any game. Once cached, a lobby is never fetched again.
    const M0 = model();
    const inPool = new Set(M0.pool.map(m => m.id));
    const want = [...M0.all.filter(m => !inPool.has(m.id)).map(m => m.id), ...inPool];
    // A null lobby (the API had nothing yet) is retried once per visit while the game is under 3 days old.
    const born = new Map(M0.all.map(m => [m.id, m.t])), young = id => Date.now() / 1000 - (born.get(id) || 0) < 3 * 86400;
    const missing = want.filter(id => !(id in state.lobbies) || (state.lobbies[id] && state.lobbies[id].v !== E.LOBBY_V)
      || (state.lobbies[id] === null && young(id) && !nullTried.has(id))).reverse();
    for (let i = 0; i < missing.length; i += A.BATCH) {
      const ids = missing.slice(i, i + A.BATCH);
      setStatus(`Loading lobbies… ${Math.min(i + A.BATCH, missing.length)}/${missing.length}`);
      const metas = await A.metadata(ids);
      if (acct !== settings.account) return;
      const got = new Set();
      for (const meta of metas) {
        const L = E.compactLobby(meta, acct);
        if (L) { state.lobbies[meta.match_id] = L; got.add(meta.match_id); }
      }
      // A match the API has no metadata for is recorded as null so we don't ask forever.
      for (const id of ids) if (!got.has(id)) { state.lobbies[id] = null; nullTried.add(id); }
      S.setData('lobbies', state.lobbies);
      render();
      if (i + A.BATCH < missing.length) await A.sleep(A.SPACING_MS);
    }
  }

  async function loadHelper() {
    const h = await A.helper();
    state.helperLive = !!h;
    if (h) { state.helper = Object.assign(h, { at: Date.now() }); S.set('helper', state.helper); }
  }

  /* Runs fetch jobs 4 at a time (the analytics limit is 200/min, so this never trips it). */
  async function runJobs(jobs, label) {
    let done = 0;
    const worker = async () => {
      while (jobs.length) {
        const j = jobs.shift();
        const data = await j.fetch();
        state.curves[j.key] = { at: Date.now(), c: j.compact(data) };
        done++;
        setStatus(`${label}… ${done}`);
        if (done % 4 === 0) render();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  const fresh = key => state.curves[key] && Date.now() - state.curves[key].at < CURVE_TTL;

  // ---------------------------------------------------------------- per-hero ladder data
  /* The window for a hero: games since the last big patch, widened to 60 days under 8 games
     (Engine.benchWindow). A hero with too few games still gets the 60-day window so the ladder
     can show what the ranks do, with your row marked as thin. */
  function benchPlan(M, hero) {
    const now = Date.now() / 1000;
    const patchT = state.patch ? state.patch.t : null;
    const w = E.benchWindow(M.all, hero, patchT, now);
    const wideFrom = Math.min(patchT == null ? Infinity : patchT, Math.floor(now / 86400 - E.BENCH_WIDE_DAYS) * 86400);
    const n = M.all.filter(m => m.hero === hero && m.t >= wideFrom).length;
    return w || { hero, from: wideFrom, n, widened: true, spansPatch: patchT != null && wideFrom < patchT, thin: true };
  }
  const ladderKeys = (hero, from, acct) => {
    const f = Math.floor(from);
    const k = { me: `c|${hero}|${f}|a${acct}`, meStats: `s|${f}|a${acct}`, tiers: {} };
    for (const t of E.LADDER_TIERS) k.tiers[t] = { curve: `c|${hero}|${f}|t${t}`, stats: `s|${f}|t${t}` };
    return k;
  };
  ctx.ladderKeys = ladderKeys;

  let ladderBusy = null;
  async function ensureHeroLadder(hero) {
    if (ladderBusy === hero) return;
    const M = model();
    const plan = benchPlan(M, hero);
    const acct = settings.account;
    const k = ladderKeys(hero, plan.from, acct);
    const jobs = [];
    const curveJob = (key, who) => ({ key, fetch: () => A.curve(hero, plan.from, who), compact: E.compactCurve });
    const statsJob = (key, who) => ({ key, fetch: () => A.heroStats(plan.from, who), compact: E.compactHeroStats });
    if (!fresh(k.me)) jobs.push(curveJob(k.me, { account: acct }));
    if (!fresh(k.meStats)) jobs.push(statsJob(k.meStats, { account: acct }));
    for (const t of E.LADDER_TIERS) {
      const who = { minBadge: t * 10 + 1, maxBadge: t * 10 + 6 };
      if (!fresh(k.tiers[t].curve)) jobs.push(curveJob(k.tiers[t].curve, who));
      if (!fresh(k.tiers[t].stats)) jobs.push(statsJob(k.tiers[t].stats, who));
    }
    if (!jobs.length) return;
    ladderBusy = hero;
    try {
      await runJobs(jobs, 'Loading rank comparison');
      // Drop cached curves/stats nothing points at any more (old windows, other heroes > 7 days).
      for (const key of Object.keys(state.curves)) if (Date.now() - state.curves[key].at > 7 * 86400 * 1000) delete state.curves[key];
      S.setData('curves', state.curves);
      setStatus('');
    } catch (e) {
      setStatus(e.waitMs ? 'deadlock-api is rate-limiting. Try again in a minute.' : 'Couldn’t load the rank comparison: ' + e.message);
    } finally {
      ladderBusy = null;
      render();
    }
  }

  // ---------------------------------------------------------------- coach (Gemini)
  async function saveCoachKey(key) {
    key = String(key || '').trim();
    if (!key) return { error: 'Paste a key first.' };
    try {
      const list = await K.models(key);
      if (!list.length) return { error: 'That key works, but it can’t reach any Gemini text models.' };
      state.coach = { key, models: list, model: K.pickDefault(list) };
      S.set('coach', state.coach);
      render();
      return { ok: true };
    } catch (e) { return { error: e.message }; }
  }
  function setCoachModel(id) { state.coach.model = id; S.set('coach', state.coach); }
  function clearCoach() { state.coach = { key: '', model: null, models: [] }; S.set('coach', state.coach); render(); }

  async function loadItems() {
    if (state.items && Date.now() - state.items.at < ASSET_TTL) return;
    state.items = { at: Date.now(), map: E.compactItems(await A.upgradeItems()) };
    S.set('items', state.items);
  }

  /* Debrief one match: full match detail + item names + (if loadable) your rank ladder on that
     hero -> a compact brief -> Gemini -> cached per match. `force` re-asks. */
  /* One match's detail for the match page (win chance needs it). Cached with the others; an
     older or missing detail is fetched once per visit. */
/* Everyone in a match: their rank (/v1/players/rank, one call for all 12) and their record on the hero they
     played (/v1/players/hero-stats, ~350KB for a lobby, so compacted at once to a few hundred bytes). Kept for
     the last MP_KEEP matches opened and refreshed after a day, since ranks move. */
  const MP_KEEP = 40, MP_TTL = 86400 * 1000, mpBusy = new Set();
  async function ensureMatchPlayers(matchId) {
    const have = state.matchPlayers[matchId], L = state.lobbies[matchId], m = model().all.find(x => x.id === matchId);
    if (!L || L.v !== E.LOBBY_V || !m || mpBusy.has(matchId) || (have && Date.now() - have.at < MP_TTL)) return;
    const ids = L.p.map(p => p[15]).filter(Boolean);
    if (!ids.length) return;
    mpBusy.add(matchId);
    try {
      const [ranks, heroes] = await Promise.all([A.playerRanks(ids), A.playerHeroStats(ids)]);
      const p = {};
      for (const row of L.p) {
        const acct = row[15]; if (!acct) continue;
        p[acct] = { rank: E.playerRankAt((ranks || []).find(x => x.account_id === acct), m),
          rec: E.heroRecord((heroes || []).filter(x => x.account_id === acct), row[7]) };
      }
      state.matchPlayers[matchId] = { at: Date.now(), p };
      const keep = Object.entries(state.matchPlayers).sort((a, b) => b[1].at - a[1].at).slice(0, MP_KEEP);
      state.matchPlayers = Object.fromEntries(keep);
      S.setData('matchPlayers', state.matchPlayers);
    } catch (e) { /* the scoreboard just shows no ranks */ }
    mpBusy.delete(matchId);
    render();
  }

  /* The match review (#/match/<id>/review): the replay's queries -> Review.pack -> one compact match, kept in
     IndexedDB (Store.big, newest 12). Queries run three at a time against the replay API's shared 200/hour limit;
     each one is a server job of ~10-60 s. The zstd decoder (js/vendor/fzstd.js) loads only when a review does. */
  const loadScript = src => new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = () => rej(new Error('could not load ' + src)); document.head.appendChild(el); });
  /* The quick review (0.52+): Valve's match data (Api.matchMeta, one request) -> Review.packMeta. Kept in Store.big
     under "<account>.<match>.q". */
  async function ensureReview(matchId) {
    if (state.reviews[matchId]) return;
    const R = window.Review, key = settings.account + '.' + matchId + '.q';
    const rv = state.reviews[matchId] = { status: 'loading', done: 0, of: 1 };
    try {
      const saved = await S.big.get(key);
      if (saved && saved.v === R.QUICK_V) { Object.assign(rv, { status: 'ready', M: saved }); render(); return; }
      const meta = await A.matchMeta(matchId);
      const M = R.packMeta(meta, settings.account, matchId);
      S.big.put(key, M);
      Object.assign(rv, { status: 'ready', M, done: 1 });
    } catch (e) {
      Object.assign(rv, { status: 'error', error: e.status === 404 ? 'deadlock-api has no data for this match.' : e instanceof Error ? e.message : String(e) });
    }
    render();
  }
  /* The full replay review (0.50-0.51), kept for when deadlock-api's replay service is fast enough: 11 SQL queries
     over the demo (Api.demoQuery) -> Review.pack. Not called at the moment. */
  async function ensureReplayReview(matchId) {
    if (state.reviews[matchId]) return;
    const R = window.Review, key = settings.account + '.' + matchId;
    const rv = state.reviews[matchId] = { status: 'loading', done: 0, of: Object.keys(R.QUERIES).length };
    try {
      const saved = await S.big.get(key);
      if (saved && saved.v === R.PACK_V) { Object.assign(rv, { status: 'ready', M: saved }); render(); return; }
      if (!window.fzstd) await loadScript('js/vendor/fzstd.js?v=' + VERSION);
      const names = Object.keys(R.QUERIES), Q = {};
      let next = 0;
      const worker = async () => { while (next < names.length) { const n = names[next++]; Q[n] = await A.demoQuery(matchId, R.QUERIES[n]); rv.done++; render(); } };
      await Promise.all([worker(), worker(), worker()]);
      const M = R.pack(Q, settings.account, matchId);
      S.big.put(key, M);
      Object.assign(rv, { status: 'ready', M });
    } catch (e) {
      Object.assign(rv, { status: 'error', error: e.noDemo ? 'Valve no longer has the replay for this match.' : e instanceof Error ? e.message : String(e) });
    }
    render();
  }
  function retryReview(id) { delete state.reviews[id]; ensureReview(id); }

  const detailTried = new Set();
  async function ensureMatchDetail(matchId) {
    const have = state.details[matchId];
    if ((have && have.v === E.DETAIL_V) || detailTried.has(matchId)) return;
    detailTried.add(matchId);
    try {
      const meta = await A.matchDetail(matchId);
      const D = meta && E.compactMatchDetail(meta, settings.account);
      if (D) { state.details[matchId] = D; S.setData('details', state.details); }
    } catch (e) { /* the card says it couldn't load */ }
    render();
  }

  /* Win chance for a match: timeline, turning points and death costs, or null without a model
     or detail. window.WPMODEL comes from js/wpmodel.js (model/train.py). */
  function matchWin(matchId) {
    const W = window.WPMODEL, D = state.details[matchId];
    if (!W || !D || D.v !== E.DETAIL_V) return null;
    const me = D.players.find(p => p.items);
    if (!me) return null;
    return { W, D, timeline: E.winTimeline(D, W, me.team), turning: E.turningPoints(D, W, 3), deaths: E.deathCosts(D, W) };
  }

  async function runDebrief(matchId, force) {
    if (state.coaching[matchId]) return;
    if (!state.coach.key || !state.coach.model) return;
    if (!force && state.debriefs[matchId] && state.debriefs[matchId].data) return;
    const M = model();
    const m = M.all.find(x => x.id === matchId);
    const L = state.lobbies[matchId];
    if (!m || !L || L.v !== E.LOBBY_V) return;
    state.coaching[matchId] = 'Reading the match…'; render();
    try {
      const [meta] = await Promise.all([A.matchDetail(matchId), loadItems()]);
      const D = meta && E.compactMatchDetail(meta, settings.account);
      if (!D) throw new Error('deadlock-api has no detailed data for this match yet.');
      state.details[matchId] = D;
      state.coaching[matchId] = 'Comparing with your rank…'; render();
      let ladder = null;
      const yourTier = M.badge ? Math.floor(M.badge / 10) : 0;
      try {
        await ensureHeroLadder(m.hero);
        const plan = benchPlan(M, m.hero), k = ladderKeys(m.hero, plan.from, settings.account);
        const get = key => state.curves[key] ? state.curves[key].c : null;
        const tiersData = {};
        for (const t of E.LADDER_TIERS) tiersData[t] = { curve: get(k.tiers[t].curve), stats: get(k.tiers[t].stats) };
        const mine = { curve: get(k.me), stats: get(k.meStats) };
        if (mine.curve && mine.stats) ladder = E.rankLadder(m.hero, 1200, mine, tiersData, yourTier);
      } catch (e) { /* the debrief still works without the ladder */ }
      const brief = E.debriefBrief(m, L, D, E.gameRole(L, m.won), M.perf.get(m.id), {
        heroName, items: state.items.map, tierName: ctx.tierName, ladder, yourTier, win: matchWin(matchId),
      });
      state.coaching[matchId] = 'Coach is thinking…'; render();
      const out = await K.json(state.coach.key, state.coach.model, E.DEBRIEF_SYSTEM, JSON.stringify(brief), E.DEBRIEF_SCHEMA,
        K.fallbacks(state.coach.models || [], state.coach.model), msg => { state.coaching[matchId] = msg; render(); });
      state.debriefs[matchId] = { at: Date.now(), model: out.model, data: out.data, tokens: out.usage && out.usage.totalTokenCount };
    } catch (e) {
      state.debriefs[matchId] = { at: Date.now(), error: e.message };
    } finally {
      delete state.coaching[matchId];
      S.setData('debriefs', state.debriefs);
      render();
    }
  }

  // ---------------------------------------------------------------- overall analysis (Coach tab)
  const ANALYSIS_N = 30;
  const DETAILS_KEEP = 60, GOAL_KEEP = 300;
  const lastGames = () => model().all.slice(-ANALYSIS_N);
  /* How many recent games get match detail: ANALYSIS_N, or every game since the focus started (up to
     GOAL_KEEP) so a long goal doesn't lose its early games' results. Cached details are kept for at
     least DETAILS_KEEP games. */
  const detailCap = () => {
    const f = state.focus && state.focus.active;
    const since = f ? model().all.filter(m => !m.added && m.t >= f.start).length : 0;
    return Math.min(GOAL_KEEP, Math.max(ANALYSIS_N, since));
  };
  /* Games that need match detail: the last ANALYSIS_N, plus everything since the focus started (detailCap). */
  const detailGames = () => {
    const all = model().all;
    const f = state.focus && state.focus.active;
    return all.slice(-detailCap());
  };

  /* Match detail for your last ANALYSIS_N games, 10 per request, cached. Details older than the
     last DETAILS_KEEP games are dropped so localStorage stays small (~6KB each). */
  async function ensureDetails() {
    if (state.detailsBusy || !settings.account) return;
    const acct = settings.account;
    const missing = detailGames().filter(m => !state.details[m.id] || state.details[m.id].v !== E.DETAIL_V).map(m => m.id);
    if (!missing.length) return;
    state.detailsBusy = true; render();
    try {
      await loadItems();
      for (let i = 0; i < missing.length; i += 10) {
        const ids = missing.slice(i, i + 10);
        setStatus(`Reading match details… ${Math.min(i + 10, missing.length)}/${missing.length}`);
        const metas = await A.matchDetails(ids);
        if (acct !== settings.account) return;
        for (const meta of metas || []) {
          const D = E.compactMatchDetail(meta, acct);
          if (D) state.details[meta.match_id] = D;
          const L = E.compactLobby(meta, acct);
          const have = state.lobbies[meta.match_id];
          if (L && !(have && have.v === E.LOBBY_V)) state.lobbies[meta.match_id] = L;
        }
        render();
      }
      const keep = new Set(model().all.slice(-Math.max(DETAILS_KEEP, detailCap())).map(m => m.id));
      // Keep the last DETAILS_KEEP games plus up to 40 shared games with friends (fetched on their page).
      const shared = new Set(friendList().flatMap(f => f.ids.slice(-10)));
      for (const id of Object.keys(state.details)) if (!keep.has(Number(id)) && !shared.has(Number(id))) delete state.details[id];
      S.setData('details', state.details);
      S.setData('lobbies', state.lobbies);
      setStatus('');
    } catch (e) {
      setStatus(e.waitMs ? 'deadlock-api is rate-limiting. Try again in a minute.' : 'Couldn’t load match details: ' + e.message);
    } finally {
      state.detailsBusy = false; render();
    }
  }

  // ---------------------------------------------------------------- focus loop
  const entryOf = m => ({ m, L: state.lobbies[m.id], D: state.details[m.id] });
  function focusEntries() { return detailGames().map(entryOf); }
  /* The habit catalog over your last ANALYSIS_N games (the baseline any new habit starts from). */
  function focusCatalog() { return E.habitCatalog(lastGames().map(entryOf), state.items && state.items.map, model().badge); }
  function focusNow() {
    const f = state.focus.active;
    return f ? E.focusProgress(f, focusEntries(), state.items && state.items.map) : null;
  }
  function saveFocus() { S.setData('focus', state.focus); }

  /* Start a habit now. Its baseline is your pass rate over the last ANALYSIS_N games, so the
     verdict compares the new you with the you who picked it. Only games after this moment count. */
  function startFocus(habitId, why, how, by) {
    const c = focusCatalog().find(x => x.id === habitId);
    if (!c) return;
    if (state.focus.active) endFocus('switched');
    state.focus.active = { habit: habitId, start: Math.floor(Date.now() / 1000), baseline: { rate: c.passRate, n: c.n, wrPass: c.wrPass, wrFail: c.wrFail },
      why: why || null, how: how || null, by: by || 'you' };
    saveFocus(); render();
  }

  /* outcome: 'graduated' | 'dropped' | 'switched'. The result is kept in history either way. */
  function endFocus(outcome) {
    const f = state.focus.active;
    if (!f) return;
    const p = focusNow();
    state.focus.history.unshift({ habit: f.habit, start: f.start, end: Math.floor(Date.now() / 1000), baseline: f.baseline.rate,
      rate: p ? p.rate : null, n: p ? p.n : 0, verdict: p ? p.verdict : 'early', outcome });
    state.focus.history = state.focus.history.slice(0, 30);
    state.focus.active = null;
    saveFocus(); render();
  }

  /* Ask Gemini to choose from the eligible habits (an enum, so it can't invent one). Uses the
     30-game aggregate as context. Falls back to Climb's own pick if there's no key. */
  async function coachPickHabit() {
    if (state.analyzing) return;
    const setA = msg => { state.analyzing = msg; render(); };
    try {
      setA('Reading your last games…');
      await ensureDetails();
      const cat = focusCatalog();
      const eligible = cat.filter(c => c.eligible);
      if (!eligible.length) throw new Error('Not enough of your recent games have match detail to check the rules yet. Play a few more games.');
      if (!state.coach.key || !state.coach.model) {
        const s = E.suggestHabit(cat);
        startFocus(s.id, `Climb’s pick: at your rank it’s worth about +${Math.round(s.worth[1] * 100)} win-rate points, you broke it in ${Math.round((s.missLoss || 0) * 100)}% of your losses, and you keep it in ${Math.round(s.passRate * 100)}% of games.`, s.how ? [s.how] : null, 'climb');
        return;
      }
      const agg = E.aggregateGames(analysisEntries(), state.items && state.items.map, heroName);
      const pc = v => v == null ? null : Math.round(v * 100) + '%';
      const brief = {
        recent_stats: E.analysisBrief(agg, {}),
        habit_catalog: cat.map(c => ({ id: c.id, habit: c.label, eligible: c.eligible, worth_at_your_rank: c.worth ? `+${Math.round(c.worth[0] * 100)} to +${Math.round(c.worth[1] * 100)} win-rate points` : null,
          you_keep_it: pc(c.passRate), broken_in_your_losses: pc(c.missLoss), win_rate_when_kept: pc(c.wrPass), win_rate_when_broken: pc(c.wrFail), games: c.n })),
        past_habits: state.focus.history.slice(0, 5).map(h => ({ habit: (E.habitById(h.habit) || {}).label, outcome: h.outcome, pass_rate_before: pc(h.baseline), pass_rate_during: pc(h.rate) })),
      };
      setA('Coach is choosing your habit…');
      const out = await K.json(state.coach.key, state.coach.model, E.FOCUS_SYSTEM, JSON.stringify(brief), E.focusSchema(eligible.map(c => c.id)),
        K.fallbacks(state.coach.models || [], state.coach.model), setA);
      const pick = eligible.find(c => c.id === out.data.habit_id) || E.suggestHabit(cat);
      startFocus(pick.id, out.data.why, out.data.how, 'coach');
    } catch (e) {
      state.focusError = e.message;
    } finally {
      state.analyzing = null; render();
    }
  }

  // ---------------------------------------------------------------- friends
  const FRIENDS_TTL = 86400 * 1000;
  let friendsBusy = false;
  /* Teammate history (who you queue with) + names, avatars and ranks for the repeat ones. */
  async function ensureFriends(force) {
    if (friendsBusy || !settings.account) return;
    if (!force && state.friends && Date.now() - state.friends.at < FRIENDS_TTL) return;
    friendsBusy = true;
    const acct = settings.account;
    try {
      const mates = (await A.mateStats(acct) || []).filter(x => x.matches_played >= E.FRIEND_MIN);
      const ids = mates.map(x => x.mate_id).slice(0, 40);
      const [profiles, ranks] = await Promise.all([A.steamProfiles(ids).catch(() => []), A.playerRanks(ids).catch(() => [])]);
      if (acct !== settings.account) return;
      const people = {};
      for (const p of profiles || []) people[p.account_id] = { name: p.personaname, avatar: p.avatarmedium || p.avatar };
      for (const k of ranks || []) people[k.account_id] = Object.assign(people[k.account_id] || {}, { badge: k.badge || null });
      state.friends = { at: Date.now(), mates, people };
      S.setData('friends', state.friends);
    } catch (e) {
      setStatus('Couldn’t load friends: ' + e.message);
    } finally { friendsBusy = false; render(); }
  }
  function friendList() {
    if (!state.friends) return [];
    return E.friendStats(state.friends.mates, model().all).map(f => Object.assign(f, state.friends.people[f.acct] || {}));
  }

  /* Match detail for specific games (a friend's shared games), 10 per request. */
  const detailsAsked = new Set();
  async function ensureDetailsFor(ids) {
    const missing = ids.filter(id => (!state.details[id] || state.details[id].v !== E.DETAIL_V) && !detailsAsked.has(id));
    if (!missing.length || state.detailsBusy) return;
    missing.forEach(id => detailsAsked.add(id));
    state.detailsBusy = true;
    try {
      for (let i = 0; i < missing.length; i += 10) {
        const metas = await A.matchDetails(missing.slice(i, i + 10));
        for (const meta of metas || []) { const D = E.compactMatchDetail(meta, settings.account); if (D) state.details[meta.match_id] = D; }
      }
      S.setData('details', state.details);
    } catch (e) { /* the view shows what it has */ }
    finally { state.detailsBusy = false; render(); }
  }

  /* Squads: one small row per shared game in the last SQUAD_DAYS (Engine.squadRow), built from
     match detail that's then thrown away. Uses a cached detail when there is one; otherwise 10
     matches per request, spaced out for the rate limit. Once built, a row is never fetched again. */
  let squadBusy = false;
  const squadAsked = new Set();
  function squadRows() { return Object.values(state.squad); }
  async function ensureSquad() {
    if (squadBusy || !settings.account || !state.friends) return;
    const acct = settings.account, since = Date.now() / 1000 - E.SQUAD_DAYS * 86400;
    const shared = new Set(friendList().flatMap(f => f.ids));
    const games = model().all.filter(m => m.t >= since && shared.has(m.id));
    const byId = new Map(games.map(m => [m.id, m]));
    let changed = false;
    for (const m of games) {
      const D = state.details[m.id];
      if ((!state.squad[m.id] || state.squad[m.id].v !== E.SQUAD_V) && D && D.v === E.DETAIL_V) {
        const r = E.squadRow(D, m, window.WPMODEL); if (r) { state.squad[m.id] = r; changed = true; }
      }
    }
    const missing = games.filter(m => (!state.squad[m.id] || state.squad[m.id].v !== E.SQUAD_V) && !squadAsked.has(m.id)).map(m => m.id).reverse();
    for (const id of Object.keys(state.squad)) if (!byId.has(Number(id))) { delete state.squad[id]; changed = true; }
    if (changed) S.setData('squad', state.squad);
    if (!missing.length) return;
    missing.forEach(id => squadAsked.add(id));
    squadBusy = true;
    try {
      for (let i = 0; i < missing.length; i += 10) {
        setStatus(`Reading your games with friends… ${Math.min(i + 10, missing.length)}/${missing.length}`);
        const metas = await A.matchDetails(missing.slice(i, i + 10));
        if (acct !== settings.account) return;
        for (const meta of metas || []) {
          const D = E.compactMatchDetail(meta, acct), m = byId.get(meta.match_id);
          const r = D && m && E.squadRow(D, m, window.WPMODEL);
          if (r) state.squad[meta.match_id] = r;
        }
        S.setData('squad', state.squad);
        render();
        if (i + 10 < missing.length) await A.sleep(A.SPACING_MS);
      }
      setStatus('');
    } catch (e) {
      setStatus(e.waitMs ? 'deadlock-api is rate-limiting. Try again in a minute.' : 'Couldn’t load your games with friends: ' + e.message);
    } finally { squadBusy = false; render(); }
  }

  /* "Coach us": Climb's scorecard for you + one friend -> Gemini -> cached per friend. */
  async function runDuoCoach(friendAcct) {
    if (state.coaching['duo' + friendAcct] || !state.coach.key || !state.coach.model) return;
    const f = friendList().find(x => x.acct === friendAcct);
    const sc = E.scorecard(squadRows(), settings.account, friendAcct);
    if (!f || !sc.n) return;
    const names = { me: (state.profile && state.profile.name) || 'You', them: f.name || 'Your friend' };
    if (names.me === names.them) names.them += ' (friend)';
    const key = 'duo' + friendAcct;
    try {
      state.coaching[key] = 'Coach is thinking…'; render();
      const out = await K.json(state.coach.key, state.coach.model, E.DUO_SYSTEM, JSON.stringify(E.duoBrief(sc, names)), E.DUO_SCHEMA,
        K.fallbacks(state.coach.models || [], state.coach.model), msg => { state.coaching[key] = msg; render(); });
      state.duoCoach[friendAcct] = { at: Date.now(), model: out.model, data: out.data, n: sc.n };
    } catch (e) {
      state.duoCoach[friendAcct] = { at: Date.now(), error: e.message };
    } finally {
      delete state.coaching[key];
      S.setData('duoCoach', state.duoCoach);
      render();
    }
  }

  function dismissRecap(end) { settings.recapSeen = end; ctx.save(); render(); }
  /* A game Valve's match history leaves out, added by its match id. deadlock-api must already have
     it (someone sent it the match key, e.g. the ingest tool while you opened it in-game). Resolves
     to { ok, msg, id }; the game and its lobby are cached so it's never fetched again. */
  async function addMatch(input) {
    const id = Number(String(input || '').replace(/\D/g, ''));
    if (!id) return { ok: false, msg: 'That doesn’t look like a match id. It’s the long number on the match in Deadlock’s match history.' };
    if (model().all.some(m => m.id === id)) return { ok: true, id, msg: 'That game is already in your matches.' };
    const acct = settings.account;
    let meta;
    try { meta = (await A.metadata([id]))[0]; } catch (e) { return { ok: false, msg: 'Couldn’t reach deadlock-api: ' + e.message }; }
    if (acct !== settings.account) return { ok: false, msg: '' };
    if (!meta) return { ok: false, msg: 'deadlock-api doesn’t have that match yet. Open it in Deadlock’s match history while the ingest tool runs, wait a minute, then try again.' };
    const m = E.matchFromMeta(meta, acct);
    if (!m) return { ok: false, msg: 'This account isn’t in that match.' };
    if (m.mode === 'other') return { ok: false, msg: 'That isn’t a normal ranked or unranked game, so Climb doesn’t count it.' };
    state.added[id] = m;
    S.setData('added', state.added);
    const L = E.compactLobby(meta, acct);
    if (L) { state.lobbies[id] = L; S.setData('lobbies', state.lobbies); }
    render();
    return { ok: true, id, msg: '' };
  }
  function dismissMissing(id) { settings.missingSeen = id; ctx.save(); render(); }
  /* How current deadlock-api is for this account (Engine.freshness), using the helper's sessions. */
  function freshnessNow() { return E.freshness(model().all, state.helper, Date.now() / 1000); }

  function analysisEntries() {
    return lastGames().map(m => ({ m, L: state.lobbies[m.id], D: state.details[m.id] }));
  }

  /* Aggregate locally, add the next-rank gaps for your two most-played heroes in the sample,
     then ONE Gemini call. Cached until you play a new game (keyed on the latest match id). */
  async function runAnalysis(force) {
    if (state.analyzing || !state.coach.key || !state.coach.model) return;
    const games = lastGames();
    if (!games.length) return;
    const lastId = games[games.length - 1].id;
    if (!force && state.analysis && state.analysis.data && state.analysis.lastId === lastId) return;
    const setA = msg => { state.analyzing = msg; render(); };
    try {
      setA('Reading your last ' + games.length + ' games…');
      await ensureDetails();
      const agg = E.aggregateGames(analysisEntries(), state.items && state.items.map, heroName);
      if (agg.n < 5) throw new Error('Not enough games with match detail yet (' + agg.n + '). Try again in a minute.');
      setA('Comparing your top heroes with the next rank…');
      const M = model();
      const yourTier = M.badge ? Math.floor(M.badge / 10) : 0;
      const gaps = [];
      for (const h of agg.heroes.slice(0, 2)) {
        try {
          await ensureHeroLadder(h.hero);
          const plan = benchPlan(M, h.hero), k = ladderKeys(h.hero, plan.from, settings.account);
          const get = key => state.curves[key] ? state.curves[key].c : null;
          const tiersData = {};
          for (const t of E.LADDER_TIERS) tiersData[t] = { curve: get(k.tiers[t].curve), stats: get(k.tiers[t].stats) };
          const mine = { curve: get(k.me), stats: get(k.meStats) };
          if (!mine.curve || !mine.stats) continue;
          const lad = E.rankLadder(h.hero, 1200, mine, tiersData, yourTier);
          for (const r of lad.toNext.slice(0, 2)) {
            gaps.push({ hero: h.name, stat: r.label, you: Math.round(r.you * 100) / 100, next_rank_avg: Math.round(r.next.v * 100) / 100, at: r.src === 'curve' ? '20:00' : 'whole game' });
          }
        } catch (e) { /* the analysis still works without these */ }
      }
      const brief = E.analysisBrief(agg, { rankName: M.badge ? E.badgeName(M.badge, ctx.tiers()) : null, ladderGaps: gaps });
      setA('Coach is reading ' + agg.n + ' games…');
      const out = await K.json(state.coach.key, state.coach.model, E.ANALYSIS_SYSTEM, JSON.stringify(brief), E.ANALYSIS_SCHEMA,
        K.fallbacks(state.coach.models || [], state.coach.model), setA);
      state.analysis = { at: Date.now(), lastId, n: agg.n, model: out.model, data: out.data, tokens: out.usage && out.usage.totalTokenCount };
    } catch (e) {
      state.analysis = Object.assign({}, state.analysis || {}, { errorAt: Date.now(), error: e.message });
    } finally {
      state.analyzing = null;
      S.setData('analysis', state.analysis);
      render();
    }
  }

  // ---------------------------------------------------------------- refresh
  async function refresh(force) {
    if (state.busy || !settings.account) return;
    state.busy = true; setStatus('Updating…'); render();
    loadHelper().then(render);
    try {
      // Names, badge and patch date are nice-to-haves: a failure there must not block history, lobbies or details.
      await loadAssets().catch(() => {});
      await Promise.all([loadProfile().catch(() => {}), loadHistory(force), loadPatch().catch(() => {})]);
      render();
      await loadLobbies();
      // A habit is being tracked: read the new games' details so their ✓/✗ shows up.
      if (state.focus.active) await ensureDetails();
      setStatus('');
    } catch (e) {
      setStatus(e.waitMs ? 'deadlock-api is rate-limiting. Try again in a minute.' : 'Couldn’t reach deadlock-api: ' + e.message);
    } finally {
      state.busy = false; render();
    }
  }

  // ---------------------------------------------------------------- events
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  $('#refresh').addEventListener('click', () => refresh(true));
  $('#who').addEventListener('click', () => ctx.go('#/about'));
  let rt;
  // Only a width change needs a redraw (charts). Phones fire resize whenever the address bar
  // slides in or out while scrolling; redrawing then closed open sections mid-scroll.
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastW) return;
    lastW = window.innerWidth;
    clearTimeout(rt); rt = setTimeout(render, 150);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
  // The helper is local and cheap, so poll it once a minute while the page is visible.
  setInterval(() => { if (!document.hidden && settings.account) loadHelper().then(() => { if (state.route.tab === 'play') render(); }); }, 60 * 1000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

  render();
  refresh(false);
})();
