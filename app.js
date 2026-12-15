/* ===== Hub de projets — app.js =====
   Aucune donnée personnelle dans ce fichier (repo public) :
   tout le contenu vient de Supabase, protégé par RLS (propriétaire uniquement). */

const SUPA_URL = 'https://jhkoamrjshnyucupnejm.supabase.co';
const SUPA_KEY = 'sb_publishable_RKw8L8_BVgNp3-0D49ITEQ_5mLMZ4PZ'; // clé publique, pas un secret

const CATS = {
  dev:     'Dev / Web',
  pro:     'Pro',
  immo:    'Immo / Admin',
  creatif: 'Créatif',
  perso:   'Perso',
};
const STATUS = { actif: 'Actif', bloque: 'Bloqué', pause: 'En pause', termine: 'Terminé' };
const SOON_DAYS = 14;

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);

let sb = null;
let DATA = { projects: [], ideas: [], journal: [], recap: null, platforms: [], settings: {}, veille: [], flags: [] };
let VEILLE_ITEMS = [];    // points de la veille affichée : { text, url }
let FILTER = 'all';
let VEILLE_DAY = null;    // jour de veille affiché (null = le plus récent)
let EDITING = null;       // id du projet en cours d'édition, ou null pour un nouveau
let PROMOTING = null;     // id de l'idée en cours de promotion
let PF_CAT = 'all';       // filtre du panneau Accès : 'all', '__fav' ou une catégorie
let PF_Q = '';            // recherche dans le panneau Accès
let PF_EDITING = null;    // id de l'accès en cours d'édition, ou null pour un nouveau
let BOOTED = false;

/* ---------- utilitaires ---------- */
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label || 'timeout')), ms))]);
}
function daysUntil(d) {
  if (!d) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(d + 'T00:00:00') - t) / 86400000);
}
function ago(ts) {
  if (!ts) return '';
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  const d = Math.floor(s / 86400);
  if (d === 1) return 'hier';
  if (d < 30) return `il y a ${d} j`;
  return new Date(ts).toLocaleDateString('fr-BE', { day: 'numeric', month: 'short' });
}
function fmtDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('fr-BE', { day: 'numeric', month: 'short' });
}
function lastActivity(p) {
  const a = p.last_activity_at ? new Date(p.last_activity_at).getTime() : 0;
  const c = p.last_commit_at ? new Date(p.last_commit_at).getTime() : 0;
  return Math.max(a, c) || null;
}
function isStale(p) {
  if (p.status !== 'actif') return false;
  const la = lastActivity(p);
  const days = Number(DATA.settings.stale_days ?? 14);
  return !la || (Date.now() - la) / 86400000 > days;
}
function slugify(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'projet';
}
function safeUrl(u) {
  try { const x = new URL(u); return (x.protocol === 'https:' || x.protocol === 'http:') ? x.href : null; }
  catch { return null; }
}

/* ---------- thème ---------- */
function applyTheme(t) {
  if (t === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
}
function initTheme() {
  let t = null;
  try { t = localStorage.getItem('hub-theme'); } catch {}
  applyTheme(t);
}
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try { localStorage.setItem('hub-theme', next); } catch {}
}

/* ---------- authentification ---------- */
async function init() {
  initTheme();
  if (!window.supabase) { showLogin('Impossible de charger Supabase (réseau ?).'); return; }
  sb = window.supabase.createClient(SUPA_URL, SUPA_KEY, {
    auth: { storageKey: 'hub-auth', persistSession: true, autoRefreshToken: true },
  });
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') { BOOTED = false; showLogin(); } });
  try {
    const { data } = await withTimeout(sb.auth.getSession(), 8000, 'session-timeout');
    if (data.session) await boot(); else showLogin();
  } catch (e) {
    showLogin('Supabase ne répond pas. Le projet est peut-être en pause.');
  }
}
function showLogin(msg = '') {
  show('#splash', false); show('#app', false); show('#denied', false); show('#login', true);
  $('#loginMsg').textContent = msg;
}
async function doLogin(ev) {
  ev.preventDefault();
  const btn = $('#loginBtn');
  if (btn.disabled) return;
  btn.disabled = true; $('#loginMsg').textContent = '';
  try {
    const { error } = await withTimeout(
      sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#pass').value }),
      10000, 'login-timeout');
    if (error) throw error;
    $('#pass').value = '';
    await boot();
  } catch (e) {
    $('#loginMsg').textContent = e.message === 'login-timeout'
      ? 'Délai dépassé. Le projet Supabase est peut-être en pause.'
      : 'Connexion impossible : vérifie ton email et ton mot de passe.';
  } finally { btn.disabled = false; }
}
async function logout() { await sb.auth.signOut(); }

async function boot() {
  show('#login', false); show('#splash', true);
  try {
    const { data: ok, error } = await withTimeout(sb.rpc('is_hub_owner'), 8000, 'owner-timeout');
    if (error) throw error;
    if (!ok) { show('#splash', false); show('#denied', true); return; }
    await loadAll();
    BOOTED = true;
    show('#splash', false); show('#app', true);
    render();
  } catch (e) {
    showLogin('Erreur de chargement : ' + (e.message || e));
  }
}

/* ---------- données ---------- */
async function loadAll() {
  const q = (p) => p.then(r => { if (r.error) throw r.error; return r.data; });
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const [projects, ideas, journal, recaps, platforms, settings, veille, flags] = await withTimeout(Promise.all([
    q(sb.from('hub_projects').select('*').order('sort').order('name')),
    q(sb.from('hub_ideas').select('*').eq('status', 'nouvelle').order('created_at', { ascending: false })),
    q(sb.from('hub_journal').select('*').order('created_at', { ascending: false }).limit(30)),
    q(sb.from('hub_recaps').select('*').order('week_start', { ascending: false }).limit(1)),
    q(sb.from('hub_platforms').select('*').order('sort')),
    q(sb.from('hub_settings').select('*')),
    q(sb.from('hub_veille').select('day, content, glossary').order('day', { ascending: false }).limit(14)),
    // infos classées : toutes celles à traiter + celles faites depuis 30 jours
    q(sb.from('hub_veille_flags').select('*').or(`done.eq.false,done_at.gt.${since}`).order('created_at', { ascending: false })),
  ]), 12000, 'load-timeout');
  DATA = {
    projects, ideas, journal, platforms, veille, flags,
    recap: recaps[0] || null,
    settings: Object.fromEntries(settings.map(s => [s.key, s.value])),
  };
}
async function refresh() { await loadAll(); render(); }

/* ---------- rendu ---------- */
function render() {
  renderKpis(); renderRecap(); renderVeille(); renderFlags(); renderNow(); renderFilters(); renderProjects();
  renderIdeas(); renderNoteSelect(); renderPlatforms(); renderJournal(); renderSync();
}

function renderKpis() {
  const P = DATA.projects;
  const active = P.filter(p => p.status === 'actif').length;
  const blocked = P.filter(p => p.status === 'bloque').length;
  const soon = P.filter(p => p.status !== 'termine' && (() => { const d = daysUntil(p.deadline); return d !== null && d <= SOON_DAYS; })()).length
    + P.filter(p => p.urgent && p.status !== 'termine' && !p.deadline).length;
  const limit = Number(DATA.settings.wip_limit ?? 3);
  $('#kpis').innerHTML = `
    <div class="kpi ${active > limit ? 'alert' : ''}"><b>${active}<small class="muted" style="font-size:14px"> / ${limit}</small></b><span>actifs</span></div>
    <div class="kpi ${blocked ? 'danger' : ''}"><b>${blocked}</b><span>bloqué${blocked > 1 ? 's' : ''}</span></div>
    <div class="kpi ${soon ? 'alert' : ''}"><b>${soon}</b><span>urgent / échéance</span></div>
    <div class="kpi"><b>${DATA.ideas.length}</b><span>idée${DATA.ideas.length > 1 ? 's' : ''} en attente</span></div>`;
  const warn = $('#wipWarn');
  if (active > limit) {
    warn.textContent = `${active} projets actifs pour une limite de ${limit}. Mets-en ${active - limit} en pause pour te concentrer.`;
    show('#wipWarn', true);
  } else show('#wipWarn', false);
}

function renderRecap() {
  const r = DATA.recap;
  if (r) {
    $('#recap').innerHTML = `<div class="label">Récap · semaine du ${esc(fmtDate(r.week_start))}</div><p>${esc(r.content)}</p>`;
  } else {
    const week = DATA.journal.filter(j => Date.now() - new Date(j.created_at) < 7 * 86400000).length;
    $('#recap').innerHTML = `<div class="label">Récap de la semaine</div><p>Le premier récap arrivera dimanche soir. ${week} entrée${week > 1 ? 's' : ''} au journal cette semaine.</p>`;
  }
}

/* ---------- veille IT + bulles d'explication ---------- */
function glossaryOf(v) {
  return (Array.isArray(v?.glossary) ? v.glossary : [])
    .filter(g => g && g.term && g.def)
    .map(g => ({ term: String(g.term).trim(), def: String(g.def).trim() }))
    .filter(g => g.term.length > 1);
}
// Surligne les termes du lexique dans un morceau de texte brut (déjà hors liens)
function highlightTerms(text, terms) {
  if (!terms.length) return esc(text);
  const sorted = [...terms].sort((a, b) => b.term.length - a.term.length); // le plus long d'abord
  const rx = new RegExp('(?<![\\p{L}\\p{N}])(' + sorted.map(t => t.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![\\p{L}\\p{N}])', 'giu');
  const idx = new Map(terms.map((t, i) => [t.term.toLowerCase(), i]));
  let out = '', last = 0, m;
  while ((m = rx.exec(text))) {
    const i = idx.get(m[1].toLowerCase());
    out += esc(text.slice(last, m.index)) + `<button type="button" class="term" data-term="${i}">${esc(m[1])}</button>`;
    last = m.index + m[1].length;
  }
  return out + esc(text.slice(last));
}
// Une ligne de texte → HTML : liens en « source », termes surlignés
function lineHtml(line, terms) {
  const urlRx = /https?:\/\/[^\s)<>"]+/g;
  let out = '', last = 0, m;
  while ((m = urlRx.exec(line))) {
    out += highlightTerms(line.slice(last, m.index), terms);
    const u = safeUrl(m[0].replace(/[.,;]+$/, ''));
    if (u) {
      const host = new URL(u).hostname.replace(/^www\./, '');
      out += `<a class="src" href="${esc(u)}" target="_blank" rel="noopener">${esc(host)}</a>`;
    } else out += esc(m[0]);
    last = m.index + m[0].length;
  }
  return out + highlightTerms(line.slice(last), terms);
}
// Texte de la veille → HTML : ligne « À traiter », titres de thème, points
// Texte d'un point sans la parenthèse finale des sources, et 1re URL
function itemParts(line) {
  const url = (line.match(/https?:\/\/[^\s)<>"]+/) || [null])[0];
  const text = line.replace(/^[-•*]\s+/, '').replace(/\s*\((?:[^()]*https?:\/\/[^()]*)\)\s*\.?\s*$/, '').trim();
  return { text, url: url ? safeUrl(url.replace(/[.,;]+$/, '')) : null };
}
function flagFor(day, text) {
  return DATA.flags.find(f => f.day === day && f.item === text) || null;
}
function veilleHtml(content, terms, day) {
  VEILLE_ITEMS = [];
  return content.split('\n').map(raw => {
    const line = raw.trim();
    if (!line) return '';
    if (/^À traiter\s*:/i.test(line)) return `<div class="todo">${lineHtml(line, terms)}</div>`;
    const isItem = /^[-•*]\s+/.test(line);
    const isTitle = !isItem && (/^#+\s/.test(line) || (line.length <= 60 && !/https?:\/\//.test(line) && !/[.!?]$/.test(line)));
    if (isTitle) return `<div class="vh">${esc(line.replace(/^#+\s*/, '').replace(/\s*:\s*$/, ''))}</div>`;
    const body = lineHtml(line.replace(/^[-•*]\s+/, ''), terms);
    if (!isItem) return `<p>${body}</p>`;
    const parts = itemParts(line);
    const i = VEILLE_ITEMS.push(parts) - 1;
    const f = day ? flagFor(day, parts.text) : null;
    const flagBtn = `<button type="button" class="flag-btn ${f ? 'on' : ''}" data-flag="${i}" title="${f ? esc('Classé : ' + f.category) : 'Classer cette info'}" aria-label="Classer cette info">⚑</button>`;
    return `<div class="it-row${f ? ' flagged' : ''}"><p class="it">${body}${f ? ` <span class="flag-tag">${esc(f.category)}</span>` : ''}</p>${flagBtn}</div>`;
  }).join('');
}
function currentVeille() {
  return DATA.veille.find(v => v.day === VEILLE_DAY) || DATA.veille[0] || null;
}
function renderVeille() {
  hideTip(); hideFlagMenu();
  const V = DATA.veille;
  if (!V.length) {
    $('#veilleDays').innerHTML = '';
    $('#veille').innerHTML = '<p class="muted">La première veille arrivera demain à 7h45.</p>';
    show('#lexBox', false);
    return;
  }
  const cur = currentVeille();
  $('#veilleDays').innerHTML = V.slice(0, 7).map(v =>
    `<button class="chip ${v.day === cur.day ? 'on' : ''}" data-vday="${esc(v.day)}">${esc(new Date(v.day + 'T00:00:00').toLocaleDateString('fr-BE', { weekday: 'short', day: 'numeric' }))}</button>`).join('');
  const terms = glossaryOf(cur);
  $('#veille').innerHTML = veilleHtml(cur.content || '', terms, cur.day);
  $('#veille').dataset.day = cur.day;
  // lexique cumulé sur les jours chargés (sans doublon, le plus récent gagne)
  const lex = new Map();
  V.forEach(v => glossaryOf(v).forEach(g => { if (!lex.has(g.term.toLowerCase())) lex.set(g.term.toLowerCase(), g); }));
  const all = [...lex.values()].sort((a, b) => a.term.localeCompare(b.term, 'fr', { sensitivity: 'base' }));
  $('#lexCount').textContent = all.length ? `${all.length} terme${all.length > 1 ? 's' : ''}` : '';
  $('#lexique').innerHTML = all.map(g => `<dt>${esc(g.term)}</dt><dd>${esc(g.def)}</dd>`).join('');
  show('#lexBox', all.length > 0);
}

/* ---------- infos de veille classées ---------- */
function flagCats() {
  const c = DATA.settings.veille_flag_cats;
  return Array.isArray(c) && c.length ? c.map(String) : ['À traiter'];
}
function renderFlags() {
  const F = DATA.flags;
  const todo = F.filter(f => !f.done);
  const done = F.filter(f => f.done).sort((a, b) => new Date(b.done_at) - new Date(a.done_at));
  show('#flagsBlock', F.length > 0);
  $('#flagCount').textContent = todo.length ? `${todo.length} en attente` : 'tout est traité';
  const cats = flagCats();
  const order = [...cats, ...new Set(todo.map(f => f.category).filter(c => !cats.includes(c)))];
  const row = (f) => {
    const u = safeUrl(f.url);
    return `<li class="${f.done ? 'done' : ''}">
      <label class="fl-check"><input type="checkbox" data-flag-done="${f.id}" ${f.done ? 'checked' : ''}><span>${esc(f.item)}</span></label>
      <div class="fl-meta">${esc(fmtDate(f.day))}${u ? ` · <a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace(/^www\./, ''))}</a>` : ''}
        <button class="link-btn" data-flag-del="${f.id}">retirer</button></div>
    </li>`;
  };
  let html = order.map(c => {
    const list = todo.filter(f => f.category === c);
    return list.length ? `<div class="group-title">${esc(c)} · ${list.length}</div><ul class="fl-list">${list.map(row).join('')}</ul>` : '';
  }).join('');
  if (!todo.length) html = '<p class="muted">Rien en attente.</p>';
  if (done.length) html += `<details class="done-group"><summary class="group-title">▸ Traitées (30 j) · ${done.length}</summary><ul class="fl-list">${done.map(row).join('')}</ul></details>`;
  $('#flags').innerHTML = html;
}

let MENU_FOR = null;
function openFlagMenu(btn) {
  if (MENU_FOR === btn) { hideFlagMenu(); return; }
  hideTip(); hideFlagMenu();
  const cur = currentVeille();
  const it = VEILLE_ITEMS[Number(btn.dataset.flag)];
  if (!cur || !it) return;
  const f = flagFor(cur.day, it.text);
  const menu = $('#flagMenu');
  menu.innerHTML = `<b>Classer dans…</b>` + flagCats().map(c =>
    `<button type="button" class="fm-opt ${f && f.category === c ? 'on' : ''}" data-flag-cat="${esc(c)}">${f && f.category === c ? '✓ ' : ''}${esc(c)}</button>`).join('')
    + (f ? `<button type="button" class="fm-opt fm-del" data-flag-cat="">Retirer le classement</button>` : '');
  menu.classList.remove('hidden');
  placePopover(menu, btn, 230);
  MENU_FOR = btn;
}
function hideFlagMenu() {
  const m = $('#flagMenu');
  if (m) m.classList.add('hidden');
  MENU_FOR = null;
}
async function setFlag(cat) {
  const cur = currentVeille();
  const it = MENU_FOR ? VEILLE_ITEMS[Number(MENU_FOR.dataset.flag)] : null;
  hideFlagMenu();
  if (!cur || !it) return;
  const existing = flagFor(cur.day, it.text);
  let error;
  if (!cat) {
    if (existing) ({ error } = await sb.from('hub_veille_flags').delete().eq('id', existing.id));
  } else {
    ({ error } = await sb.from('hub_veille_flags').upsert(
      { day: cur.day, item: it.text, url: it.url, category: cat, done: false, done_at: null },
      { onConflict: 'day,item' }));
  }
  if (error) { alert('Erreur : ' + error.message); return; }
  await refresh();
}
async function toggleFlagDone(id, done) {
  const { error } = await sb.from('hub_veille_flags')
    .update({ done, done_at: done ? new Date().toISOString() : null }).eq('id', id);
  if (error) { alert('Erreur : ' + error.message); return; }
  await refresh();
}
async function deleteFlag(id) {
  const { error } = await sb.from('hub_veille_flags').delete().eq('id', id);
  if (error) { alert('Erreur : ' + error.message); return; }
  await refresh();
}

// Place une bulle sous (ou au-dessus de) l'élément, sans sortir de l'écran
function placePopover(el, anchor, maxW) {
  const r = anchor.getBoundingClientRect();
  const w = Math.min(maxW, window.innerWidth - 24);
  el.style.width = w + 'px';
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
  const h = el.offsetHeight;
  const below = r.bottom + 8 + h < window.innerHeight;
  el.style.left = left + window.scrollX + 'px';
  el.style.top = (below ? r.bottom + 8 : r.top - h - 8) + window.scrollY + 'px';
  el.style.setProperty('--arrow-x', (r.left + r.width / 2 - left) + 'px');
  el.classList.toggle('above', !below);
}

let TIP_FOR = null;
function showTip(btn) {
  const cur = currentVeille();
  const g = glossaryOf(cur)[Number(btn.dataset.term)];
  if (!g) return;
  if (TIP_FOR === btn) { hideTip(); return; } // second appui : on ferme
  hideTip();
  const tip = $('#termTip');
  tip.querySelector('b').textContent = g.term;
  tip.querySelector('span').textContent = g.def;
  hideFlagMenu();
  tip.classList.remove('hidden');
  placePopover(tip, btn, 300);
  btn.classList.add('on');
  TIP_FOR = btn;
}
function hideTip() {
  const tip = $('#termTip');
  if (tip) tip.classList.add('hidden');
  if (TIP_FOR) TIP_FOR.classList.remove('on');
  TIP_FOR = null;
}

function nowItems() {
  const items = [];
  for (const p of DATA.projects) {
    if (p.status === 'termine' || p.status === 'pause') continue;
    const d = daysUntil(p.deadline);
    let tag, cls, rank, text = p.next_step;
    if (d !== null && d < 0) { tag = 'EN RETARD'; cls = 'bloque'; rank = 0; }
    else if (p.urgent) { tag = d !== null ? `J-${d}` : 'URGENT'; cls = 'urgent'; rank = 1; }
    else if (d !== null && d <= SOON_DAYS) { tag = `J-${d}`; cls = 'urgent'; rank = 2; }
    else if (p.status === 'bloque') { tag = 'BLOQUÉ'; cls = 'bloque'; rank = 3; text = p.blocker || p.next_step; }
    else if (isStale(p)) { tag = 'OUBLIÉ ?'; cls = 'stale'; rank = 4; }
    else { tag = 'À FAIRE'; cls = 'actif'; rank = 5; }
    items.push({ p, tag, cls, rank, text, d: d ?? 999 });
  }
  return items.sort((a, b) => a.rank - b.rank || a.d - b.d || a.p.sort - b.p.sort).slice(0, 7);
}
function renderNow() {
  const items = nowItems();
  $('#now').innerHTML = items.length ? items.map(i => `
    <li data-edit="${esc(i.p.id)}">
      <span class="tag pill ${i.cls}">${esc(i.tag)}</span>
      <span><span class="proj">${esc(i.p.name)}</span> · ${esc(i.text || 'Prochaine étape à définir')}</span>
    </li>`).join('') : '<li class="empty">Rien d\'urgent. Profites-en.</li>';
}

function renderFilters() {
  const counts = {};
  DATA.projects.forEach(p => { if (p.status !== 'termine') counts[p.category] = (counts[p.category] || 0) + 1; });
  const chips = [`<button class="chip ${FILTER === 'all' ? 'on' : ''}" data-filter="all">Tous</button>`]
    .concat(Object.entries(CATS).filter(([k]) => counts[k]).map(([k, v]) =>
      `<button class="chip ${FILTER === k ? 'on' : ''}" data-filter="${k}" data-cat="${k}"><span class="dot"></span>${esc(v)} <span class="muted">${counts[k]}</span></button>`));
  $('#filters').innerHTML = chips.join('');
}

function cardHtml(p) {
  const d = daysUntil(p.deadline);
  const pills = [`<span class="pill ${p.status}">${STATUS[p.status]}</span>`];
  if (p.urgent && p.status !== 'termine') pills.unshift('<span class="pill urgent">Urgent</span>');
  else if (isStale(p)) pills.unshift('<span class="pill stale">Oublié ?</span>');
  const meta = [];
  if (p.deadline) meta.push(d < 0 ? `⚠ échéance dépassée (${fmtDate(p.deadline)})` : `échéance ${fmtDate(p.deadline)} · J-${d}`);
  if (p.last_commit_at) meta.push(`commit ${ago(p.last_commit_at)}`);
  meta.push(`maj ${ago(p.updated_at)}${p.updated_by === 'claude' ? ' par Claude' : p.updated_by === 'auto' ? ' (auto)' : ''}`);
  const links = (Array.isArray(p.links) ? p.links : []).map(l => {
    const u = safeUrl(l.url); return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(l.label || new URL(u).hostname)}</a>` : '';
  }).join('');
  return `
    <article class="card ${p.status === 'termine' ? 'done' : ''}" data-cat="${esc(p.category)}" data-edit="${esc(p.id)}">
      <div class="row"><div><div class="t">${esc(p.name)}</div><div class="cat">${esc(CATS[p.category] || p.category)}</div></div><div class="pills">${pills.join('')}</div></div>
      ${p.next_step ? `<div class="next"><b>→</b> ${esc(p.next_step)}</div>` : ''}
      ${p.status === 'bloque' && p.blocker ? `<div class="blocker">⛔ ${esc(p.blocker)}</div>` : ''}
      ${links ? `<div class="links">${links}</div>` : ''}
      <div class="meta">${meta.map(esc).join('<span>·</span>')}</div>
    </article>`;
}
function renderProjects() {
  const P = DATA.projects.filter(p => FILTER === 'all' || p.category === FILTER);
  const groups = [
    ['Actifs', P.filter(p => p.status === 'actif').sort((a, b) => (b.urgent - a.urgent) || a.sort - b.sort)],
    ['Bloqués', P.filter(p => p.status === 'bloque')],
    ['En pause', P.filter(p => p.status === 'pause')],
  ];
  const done = P.filter(p => p.status === 'termine');
  let html = groups.filter(([, l]) => l.length).map(([t, l]) =>
    `<div class="group-title">${t} · ${l.length}</div><div class="cards">${l.map(cardHtml).join('')}</div>`).join('');
  if (done.length) html += `<details class="done-group"><summary class="group-title">▸ Terminés · ${done.length}</summary><div class="cards">${done.map(cardHtml).join('')}</div></details>`;
  $('#projects').innerHTML = html || '<p class="muted">Aucun projet dans cette catégorie.</p>';
}

function renderIdeas() {
  $('#ideaCount').textContent = DATA.ideas.length ? `${DATA.ideas.length}` : '';
  $('#ideas').innerHTML = DATA.ideas.map(i => `
    <li>
      <div class="it">${esc(i.title)}</div>
      ${i.note ? `<div class="in">${esc(i.note)}</div>` : ''}
      <div class="ia">
        <button class="link-btn" data-promote="${i.id}">→ en faire un projet</button>
        <button class="link-btn" data-drop="${i.id}">abandonner</button>
      </div>
    </li>`).join('') || '<li class="muted">Aucune idée en attente.</li>';
}

function renderNoteSelect() {
  const sel = $('#noteProject'); const cur = sel.value;
  sel.innerHTML = '<option value="">Général</option>' + DATA.projects
    .filter(p => p.status !== 'termine')
    .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  sel.value = cur;
}

/* ---------- accès (tuiles) ---------- */
// Seulement des liens : jamais de mot de passe ni d'identifiant dans cette table.
const PF_FAV = '__fav';
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function pfHue(s) { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function pfCategories() {
  return [...new Set(DATA.platforms.map(p => p.category || 'Autres'))];
}
function pfTile(p) {
  const u = safeUrl(p.url);
  if (!u) return '';
  const host = new URL(u).hostname.replace(/^www\./, '');
  const ico = (p.icon || '').trim() || (p.name || '?').trim().charAt(0).toUpperCase();
  const links = (Array.isArray(p.links) ? p.links : []).map(l => {
    const lu = safeUrl(l.url);
    return lu ? `<a class="tile-link" href="${esc(lu)}" target="_blank" rel="noopener noreferrer">${esc(l.label || new URL(lu).hostname)}</a>` : '';
  }).join('');
  return `<article class="tile${p.fav ? ' fav' : ''}" style="--pc:${pfHue(p.category)}">
    <a class="tile-main" href="${esc(u)}" target="_blank" rel="noopener noreferrer">
      <span class="tile-ico" aria-hidden="true">${esc(ico)}</span>
      <span class="tile-txt"><b>${esc(p.name)}</b><small>${esc(p.note || host)}</small></span>
    </a>
    <button type="button" class="tile-edit" data-pf-edit="${esc(p.id)}" title="Modifier" aria-label="Modifier ${esc(p.name)}">✎</button>
    ${links ? `<div class="tile-links">${links}</div>` : ''}
  </article>`;
}
function renderPlatforms() {
  const all = DATA.platforms;
  const cats = pfCategories();
  if (PF_CAT !== 'all' && PF_CAT !== PF_FAV && !cats.includes(PF_CAT)) PF_CAT = 'all';
  const favCount = all.filter(p => p.fav).length;
  $('#pfFilters').innerHTML =
    `<button class="chip ${PF_CAT === 'all' ? 'on' : ''}" data-pfcat="all">Tous <span class="muted">${all.length}</span></button>` +
    (favCount ? `<button class="chip ${PF_CAT === PF_FAV ? 'on' : ''}" data-pfcat="${PF_FAV}">★ Favoris <span class="muted">${favCount}</span></button>` : '') +
    cats.map(c => `<button class="chip ${PF_CAT === c ? 'on' : ''}" data-pfcat="${esc(c)}">${esc(c)} <span class="muted">${all.filter(p => (p.category || 'Autres') === c).length}</span></button>`).join('');

  const q = norm(PF_Q.trim());
  const match = (p) => {
    if (PF_CAT === PF_FAV && !p.fav) return false;
    if (PF_CAT !== 'all' && PF_CAT !== PF_FAV && (p.category || 'Autres') !== PF_CAT) return false;
    if (!q) return true;
    const hay = norm([p.name, p.category, p.note, ...(Array.isArray(p.links) ? p.links.map(l => l.label) : [])].join(' '));
    return hay.includes(q);
  };
  const list = all.filter(match);
  const grid = (items) => `<div class="tiles">${items.map(pfTile).join('')}</div>`;
  let html;
  if (!list.length) {
    html = `<p class="muted pf-empty">${all.length ? 'Aucun accès ne correspond.' : 'Aucun accès pour l\'instant. Utilise « ＋ Accès » pour en ajouter un.'}</p>`;
  } else if (PF_CAT === 'all' && !q) {
    // vue d'ensemble : favoris en tête, puis un groupe par catégorie
    const favs = list.filter(p => p.fav);
    html = (favs.length ? `<div class="group-title">★ Favoris</div>${grid(favs)}` : '') +
      cats.map(c => {
        const items = list.filter(p => !p.fav && (p.category || 'Autres') === c);
        return items.length ? `<div class="group-title">${esc(c)}</div>${grid(items)}` : '';
      }).join('');
  } else {
    html = grid(list);
  }
  $('#platforms').innerHTML = html;
}

function openPfEditor(id) {
  PF_EDITING = id ? Number(id) : null;
  const p = id ? DATA.platforms.find(x => x.id === Number(id)) : { category: (PF_CAT !== 'all' && PF_CAT !== PF_FAV) ? PF_CAT : '', links: [] };
  if (!p) return;
  const f = $('#pfForm');
  $('#pfTitle').textContent = id ? 'Modifier l\'accès' : 'Nouvel accès';
  f.icon.value = p.icon || '';
  f.name.value = p.name || '';
  f.url.value = p.url || '';
  f.category.value = p.category || '';
  f.links.value = (Array.isArray(p.links) ? p.links : []).map(l => `${l.label} | ${l.url}`).join('\n');
  f.note.value = p.note || '';
  f.fav.checked = !!p.fav;
  $('#pfCats').innerHTML = pfCategories().map(c => `<option value="${esc(c)}">`).join('');
  $('#pfDelete').classList.toggle('hidden', !id);
  $('#pfMsg').textContent = '';
  $('#pfEditor').showModal();
  lockScroll();
  f.scrollTop = 0;
}
function closePf() { $('#pfEditor').close(); PF_EDITING = null; }

async function savePf(ev) {
  ev.preventDefault();
  const f = $('#pfForm');
  const msg = (t) => { $('#pfMsg').textContent = t; };
  const url = safeUrl(f.url.value.trim());
  if (!url) { msg('Lien principal invalide (il doit commencer par https://).'); return; }
  let links;
  try { links = parseLinks(f.links.value); } catch (e) { msg(e.message); return; }
  const row = {
    name: f.name.value.trim(),
    url,
    category: f.category.value.trim() || 'Autres',
    icon: f.icon.value.trim() || null,
    note: f.note.value.trim() || null,
    links,
    fav: f.fav.checked,
  };
  if (!row.name) { msg('Le nom est obligatoire.'); return; }
  try {
    if (PF_EDITING) {
      const { error } = await sb.from('hub_platforms').update(row).eq('id', PF_EDITING);
      if (error) throw error;
    } else {
      row.sort = Math.max(0, ...DATA.platforms.map(p => p.sort || 0)) + 10;
      const { error } = await sb.from('hub_platforms').insert(row);
      if (error) throw error;
    }
    closePf();
    await refresh();
  } catch (e) {
    msg('Erreur : ' + (e.message || e));
  }
}
async function deletePf() {
  if (!PF_EDITING) return;
  const p = DATA.platforms.find(x => x.id === PF_EDITING);
  if (!confirm(`Supprimer l'accès « ${p ? p.name : ''} » ?`)) return;
  const { error } = await sb.from('hub_platforms').delete().eq('id', PF_EDITING);
  if (error) { $('#pfMsg').textContent = 'Erreur : ' + error.message; return; }
  closePf();
  await refresh();
}

function renderJournal() {
  const names = Object.fromEntries(DATA.projects.map(p => [p.id, p.name]));
  const src = { claude: 'Claude', max: 'toi', auto: 'auto' };
  $('#journal').innerHTML = DATA.journal.map(j => `
    <li>
      <div class="jh">${esc(ago(j.created_at))} · ${esc(src[j.source] || j.source)}${j.project_id ? ` · <span class="jp">${esc(names[j.project_id] || j.project_id)}</span>` : ''}</div>
      <div>${esc(j.content)}</div>
      ${j.next_step ? `<div class="muted">→ ${esc(j.next_step)}</div>` : ''}
    </li>`).join('') || '<li class="muted">Journal vide.</li>';
}

function renderSync() {
  const ts = [...DATA.projects.map(p => p.updated_at), ...DATA.journal.map(j => j.created_at)].filter(Boolean).sort().pop();
  $('#syncInfo').textContent = ts ? `MAJ ${ago(ts)}` : '';
}

/* ---------- édition ---------- */
// Verrou du défilement de la page pendant l'édition (fiable sur mobile, y compris iOS)
let SCROLL_Y = 0;
function lockScroll() {
  SCROLL_Y = window.scrollY;
  Object.assign(document.body.style, { position: 'fixed', top: `-${SCROLL_Y}px`, left: '0', right: '0', overflow: 'hidden' });
}
function unlockScroll() {
  Object.assign(document.body.style, { position: '', top: '', left: '', right: '', overflow: '' });
  window.scrollTo(0, SCROLL_Y);
}
function openEditor(id, preset) {
  EDITING = id;
  const p = id ? DATA.projects.find(x => x.id === id) : { category: 'dev', status: 'actif', links: [], ...preset };
  const f = $('#editForm');
  $('#editTitle').textContent = id ? 'Modifier le projet' : 'Nouveau projet';
  f.name.value = p.name || '';
  f.category.value = p.category || 'dev';
  f.status.value = p.status || 'actif';
  f.deadline.value = p.deadline || '';
  f.urgent.checked = !!p.urgent;
  f.next_step.value = p.next_step || '';
  f.blocker.value = p.blocker || '';
  f.summary.value = p.summary || '';
  f.links.value = (p.links || []).map(l => `${l.label} | ${l.url}`).join('\n');
  f.repo.value = p.repo || '';
  $('#editMsg').textContent = '';
  $('#editor').showModal();
  lockScroll();
  $('#editForm').scrollTop = 0;
}
function closeEditor() { $('#editor').close(); EDITING = null; PROMOTING = null; }

function parseLinks(txt) {
  const out = [];
  for (const line of txt.split('\n').map(s => s.trim()).filter(Boolean)) {
    const parts = line.split('|').map(s => s.trim());
    const url = safeUrl(parts.length > 1 ? parts.slice(1).join('|') : parts[0]);
    if (!url) throw new Error(`Lien invalide : « ${line} »`);
    out.push({ label: parts.length > 1 ? parts[0] : new URL(url).hostname, url });
  }
  return out;
}

async function saveEditor(ev) {
  ev.preventDefault();
  const f = $('#editForm');
  let links;
  try { links = parseLinks(f.links.value); } catch (e) { $('#editMsg').textContent = e.message; return; }
  const row = {
    name: f.name.value.trim(),
    category: f.category.value,
    status: f.status.value,
    deadline: f.deadline.value || null,
    urgent: f.urgent.checked,
    next_step: f.next_step.value.trim() || null,
    blocker: f.blocker.value.trim() || null,
    summary: f.summary.value.trim() || null,
    links,
    repo: f.repo.value.trim() || null,
    updated_by: 'max',
    last_activity_at: new Date().toISOString(),
  };
  const before = EDITING ? DATA.projects.find(p => p.id === EDITING) : null;
  try {
    let id = EDITING;
    if (EDITING) {
      const { error } = await sb.from('hub_projects').update(row).eq('id', EDITING);
      if (error) throw error;
    } else {
      id = slugify(row.name);
      if (DATA.projects.some(p => p.id === id)) id += '-' + Date.now().toString(36).slice(-4);
      const { error } = await sb.from('hub_projects').insert({ id, ...row });
      if (error) throw error;
      if (PROMOTING) await sb.from('hub_ideas').update({ status: 'promue' }).eq('id', PROMOTING);
    }
    // une ligne de journal seulement si quelque chose d'important a changé
    const changes = [];
    if (!before) changes.push('Projet créé');
    else {
      if (before.status !== row.status) changes.push(`Statut : ${STATUS[before.status]} → ${STATUS[row.status]}`);
      if ((before.next_step || null) !== row.next_step && row.next_step) changes.push('Prochaine étape mise à jour');
      if ((before.blocker || null) !== row.blocker && row.blocker) changes.push(`Blocage : ${row.blocker}`);
    }
    if (changes.length) {
      await sb.from('hub_journal').insert({ project_id: id, source: 'max', content: changes.join(' · '), next_step: row.next_step });
    }
    closeEditor();
    await refresh();
  } catch (e) {
    $('#editMsg').textContent = 'Erreur : ' + (e.message || e);
  }
}

/* ---------- idées et notes ---------- */
async function addIdea(ev) {
  ev.preventDefault();
  const title = $('#ideaInput').value.trim();
  if (!title) return;
  const { error } = await sb.from('hub_ideas').insert({ title });
  if (error) { alertInline('#ideaInput', error.message); return; }
  $('#ideaInput').value = '';
  await refresh();
}
async function dropIdea(id) {
  await sb.from('hub_ideas').update({ status: 'abandonnee' }).eq('id', id);
  await refresh();
}
function promoteIdea(id) {
  const i = DATA.ideas.find(x => String(x.id) === String(id));
  if (!i) return;
  PROMOTING = i.id;
  openEditor(null, { name: i.title, summary: i.note || '', category: i.category || 'perso', status: 'actif' });
}
async function addNote(ev) {
  ev.preventDefault();
  const content = $('#noteText').value.trim();
  if (!content) return;
  const project_id = $('#noteProject').value || null;
  const { error } = await sb.from('hub_journal').insert({ project_id, source: 'max', content });
  if (error) { alertInline('#noteText', error.message); return; }
  if (project_id) await sb.from('hub_projects').update({ last_activity_at: new Date().toISOString() }).eq('id', project_id);
  $('#noteText').value = '';
  $('#journalBox').open = true;
  await refresh();
}
function alertInline(sel, msg) {
  const el = $(sel); el.setCustomValidity(msg); el.reportValidity(); setTimeout(() => el.setCustomValidity(''), 3000);
}

/* ---------- événements ---------- */
document.addEventListener('click', (e) => {
  const t = e.target.closest('.term');
  if (t) { showTip(t); return; }
  if (!e.target.closest('#termTip')) hideTip();
  const fb = e.target.closest('[data-flag]');
  if (fb) { openFlagMenu(fb); return; }
  const fc = e.target.closest('[data-flag-cat]');
  if (fc) { setFlag(fc.dataset.flagCat); return; }
  if (!e.target.closest('#flagMenu')) hideFlagMenu();
  const fdel = e.target.closest('[data-flag-del]');
  if (fdel) { deleteFlag(fdel.dataset.flagDel); return; }
  const vd = e.target.closest('[data-vday]');
  if (vd) { VEILLE_DAY = vd.dataset.vday; renderVeille(); return; }
  const pfc = e.target.closest('[data-pfcat]');
  if (pfc) { PF_CAT = pfc.dataset.pfcat; renderPlatforms(); return; }
  const pfe = e.target.closest('[data-pf-edit]');
  if (pfe) { openPfEditor(pfe.dataset.pfEdit); return; }
  const a = e.target.closest('[data-action]');
  if (a) {
    const act = a.dataset.action;
    if (act === 'logout') logout();
    else if (act === 'theme') toggleTheme();
    else if (act === 'new-project') { PROMOTING = null; openEditor(null); }
    else if (act === 'close-editor') closeEditor();
    else if (act === 'new-platform') openPfEditor(null);
    else if (act === 'close-pf') closePf();
    else if (act === 'delete-platform') deletePf();
    return;
  }
  if (e.target.closest('a')) return; // liens des cartes : ne pas ouvrir l'éditeur
  const f = e.target.closest('[data-filter]');
  if (f) { FILTER = f.dataset.filter; renderFilters(); renderProjects(); return; }
  const pr = e.target.closest('[data-promote]');
  if (pr) { promoteIdea(pr.dataset.promote); return; }
  const dr = e.target.closest('[data-drop]');
  if (dr) { dropIdea(dr.dataset.drop); return; }
  const ed = e.target.closest('[data-edit]');
  if (ed) openEditor(ed.dataset.edit);
});
$('#loginForm').addEventListener('submit', doLogin);
$('#editForm').addEventListener('submit', saveEditor);
$('#editor').addEventListener('close', () => { EDITING = null; PROMOTING = null; unlockScroll(); });
$('#pfForm').addEventListener('submit', savePf);
$('#pfEditor').addEventListener('close', () => { PF_EDITING = null; unlockScroll(); });
$('#pfSearch').addEventListener('input', (e) => { PF_Q = e.target.value; renderPlatforms(); });
$('#ideaForm').addEventListener('submit', addIdea);
$('#noteForm').addEventListener('submit', addNote);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { hideTip(); hideFlagMenu(); } });
window.addEventListener('resize', () => { hideTip(); hideFlagMenu(); });
document.addEventListener('change', (e) => {
  const c = e.target.closest('[data-flag-done]');
  if (c) toggleFlagDone(c.dataset.flagDone, c.checked);
});

// retour sur l'onglet : rafraîchir les données (le hub peut avoir été mis à jour par Claude)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && BOOTED) refresh().catch(() => {});
});

init();
