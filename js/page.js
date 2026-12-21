/* Turns a session into HTML. No numbers are worked out here. */
export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
export const mm = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
const F = { n0: x => Math.round(x).toLocaleString('en-US'), n1: x => x.toFixed(1), time: mm };
const pct = x => Math.round(100 * x) + '%';

/* Three rows on one scale: you, your rank, high rank. SVG widths, because the CSP blocks inline styles. */
function bars(p) {
  const rows = [['You', p.me.mean, 'you'], ['Your rank', p.peer.mean, 'peer'], ['High rank', p.high.mean, 'high']], max = Math.max(...rows.map(r => r[1]));
  return `<figure class="bars"><figcaption>${esc(p.label)}${p.buildName ? ` <span>· ${esc(p.buildName)}</span>` : ''}</figcaption>
    ${rows.map(([n, v, c]) => `<div class="b ${c}"><span>${n}</span><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect width="${(100 * v / max).toFixed(1)}" height="10"/></svg><b>${F[p.fmt](v)}</b></div>`).join('')}</figure>`;
}
const EVID = { wins: ['Wins games', 'Players at your rank and above who do this more also win more.'], above: ['Wins games above your rank', 'Players a few ranks up who do this more also win more. At your rank it isn’t clear yet.'], habit: ['What better players do', 'Better players do this more, but Climb can’t show it wins games by itself.'] };

function goal(p) {
  const hits = p.recent.filter(r => r.hit).length, g = p.unit ? Math.round(p.goal) + p.unit : F[p.fmt](p.goal);
  const line = p.fixing ? `You did it in ${hits} of your last ${p.recent.length}. Keep going.` : `${hits} of your last ${p.recent.length}`;
  return `<div class="goal"><span class="k">Goal</span><b>${p.more ? g + ' or more' : 'by ' + g}</b><span class="marks" role="img" aria-label="${esc(line)}">${p.recent.map(r => `<i class="${r.hit ? 'y' : ''}"></i>`).join('')}</span><span>${line}</span></div>`;
}
const rate = p => `<div class="rate" role="group" aria-label="Rate this advice"><span>Good coaching?</span>${[['useful', 'Useful'], ['obvious', 'Obvious'], ['wrong', 'Wrong']].map(([v, t]) => `<button type="button" data-mark="${v}" data-id="${p.id}" aria-pressed="${p.mark === v}">${t}</button>`).join('')}</div>`;

function point(p, lead, clip) {
  const [t, why] = EVID[p.evidence.level === 'wins' && !p.evidence.atYourRank ? 'above' : p.evidence.level], H = lead ? 'h1' : 'h2';
  return `<section class="pt ${lead ? 'lead' : ''}"><${H}>${esc(p.title)}</${H}><div class="say"><p class="did">${esc(p.did)}</p><p>${esc(p.why)}</p>
      <h3>Next game</h3><ul>${p.next.map(x => `<li>${esc(x)}</li>`).join('')}</ul>${goal(p)}</div>
    <div class="show">${bars(p)}<p class="ev ${p.evidence.level}"><b>${t}.</b> ${why}</p></div>${p.clip ? clip : ''}${rate(p)}</section>`;
}

const DOING = { empty: g => `Hardly anyone near you, and you ran ${g.walked.toLocaleString('en-US')} m. That time was free.`, fight: () => 'Enemies were close for most of it. Watch what you did instead.', mixed: () => 'Enemies were close for a good part of it. Watch what you did instead.' };
/* One game as a strip: a tick per cast, and the stretch without one. */
export function clipHtml(pb, state) {
  if (state.loading) return `<div class="clip"><h3>Watch this back</h3><p class="quiet">Reading your last ${state.total || 'few'} replays for ${pb.main.name} casts. ${state.done ? state.done + ' done.' : 'This takes a minute or two the first time.'}</p></div>`;
  const c = state.best;
  if (!c) return `<div class="clip"><h3>Watch this back</h3><p class="quiet">${state.checked ? 'No clear moment in your last few replays.' : 'No replays available for your last few games.'}</p></div>`;
  const W = 1000, x = t => (W * t / c.dur).toFixed(1), marks = [];
  for (let t = 600; t < c.dur - 60; t += 600) marks.push(`<text x="${x(t)}" y="58">${mm(t)}</text>`);
  return `<div class="clip"><h3>Watch this back: ${mm(c.worst.from)} to ${mm(c.worst.to)}</h3>
    <p>${Math.round(c.worst.s)} seconds alive without a ${pb.main.name}. ${c.what ? DOING[c.what.kind](c.what) : ''}</p>
    <svg class="strip" viewBox="0 0 ${W} 62" role="img" aria-label="${c.casts.length} ${pb.main.name} casts across the game, with a gap from ${mm(c.worst.from)} to ${mm(c.worst.to)}">
      <rect class="gap" x="${x(c.worst.from)}" y="2" width="${(W * c.worst.s / c.dur).toFixed(1)}" height="38"/>${c.casts.map(t => `<rect class="cast" x="${x(t)}" y="8" width="2.4" height="26"/>`).join('')}<line x1="0" x2="${W}" y1="40" y2="40"/>${marks.join('')}</svg>
    <p class="quiet">Each tick is a ${pb.main.name}. By 20:00 you had ${c.by20}; high-rank players average ${Math.round(pb.main.by20.mean)}. Match <button type="button" class="copy" data-copy="${c.id}">${c.id}</button></p></div>`;
}

export function sessionHtml(s, pb, clip) {
  const rec = `${s.wins} wins in your last ${s.games} on ${esc(s.name)}`;
  if (!s.ready) return `<div class="empty"><h1>${s.games ? `${s.need} more ${esc(s.name)} game${s.need === 1 ? '' : 's'}.` : `No recent ${esc(s.name)} games.`}</h1><p>A session needs a few games to see what you repeat.</p></div>`;
  const fine = s.fine.length ? `<section class="fine"><h2>Leave these alone</h2><p>${s.fine.map(f => esc(f.text)).join('. ')}. At or above your rank already.</p></section>` : '';
  const head = `<p class="rec">${rec}</p>`;
  const hid = s.hidden.length ? `<p class="quiet hid">${s.hidden.length} hidden because you marked ${s.hidden.length === 1 ? 'it' : 'them'} obvious or wrong. <button type="button" class="copy" data-unhide>Show again</button></p>` : '';
  return head + (s.points.length ? s.points.map((p, i) => point(p, i === 0, clip)).join('') : `<div class="empty"><h1>Nothing to fix here right now.</h1><p>You’re level with high-rank play on everything this playbook checks.</p></div>`) + fine + hid;
}

export function compareHtml(two, high) {
  const idle = two.map(t => t.idle).filter(x => x != null);
  const both = idle.length === 2 && idle.every(x => x > high + 0.1);
  return `<section class="cmp"><h1>${both ? 'Same habit on both heroes.' : 'Side by side'}</h1>${both ? '<p class="did">Your main ability sits unused in the middle of the game, whoever you play.</p>' : ''}
    <div class="two">${two.map(t => `<div><h2><a href="#/${t.hero}">${esc(t.name)}</a></h2><p>${t.wins} of ${t.games} won</p>
      <p class="big">${t.idle == null ? '–' : pct(t.idle)}</p><p class="quiet">${t.idle == null ? 'No replays read yet. Open this hero first.' : `of 9:00–20:00 in gaps over 30 seconds between casts. High rank: ${pct(high)}. From ${t.replays} replay${t.replays === 1 ? '' : 's'}.`}</p>
      <h3>Work on</h3><p>${t.lead ? esc(t.lead.title) : 'Nothing right now.'}</p><h3>Leave alone</h3><p>${t.fine.length ? t.fine.map(f => esc(f.text)).join('. ') + '.' : '–'}</p></div>`).join('')}</div></section>`;
}

export const welcomeHtml = () => `<section class="hello"><h1>Your coach has seen your games.</h1><p>Find yourself, pick a hero, and get one thing to work on next game.</p>
  <form id="find"><label for="q">Steam name or profile link</label><div><input id="q" autocomplete="off" required><button>Find me</button></div></form><div id="found" aria-live="polite"></div></section>`;
export const foundHtml = rows => rows.length ? `<ul>${rows.map(r => `<li><button type="button" data-acct="${Number(r.account_id)}"><b>${esc(r.personaname || 'Unknown')}</b> <span>${Number(r.matches_played_last_30d) || 0} games in 30 days</span></button></li>`).join('')}</ul>` : '<p class="quiet">Nobody found with that name.</p>';
