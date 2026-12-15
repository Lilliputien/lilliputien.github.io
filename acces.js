/* ===== Hub — page « Accès » (acces.js) =====
   Aucune donnée personnelle dans ce fichier (repo public) :
   les accès viennent de Supabase (table hub_platforms), protégés par RLS (propriétaire uniquement).
   La session est partagée avec la page principale (même storageKey « hub-auth »).
   Liens uniquement : jamais de mot de passe, d'identifiant ni de numéro de contrat. */

const SUPA_URL = 'https://jhkoamrjshnyucupnejm.supabase.co';
const SUPA_KEY = 'sb_publishable_RKw8L8_BVgNp3-0D49ITEQ_5mLMZ4PZ'; // clé publique, pas un secret

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);

let sb = null;
let DATA = { platforms: [] };
let BOOTED = false;
let PF_CAT = 'all';       // filtre : 'all', '__fav' ou une catégorie
let PF_Q = '';            // recherche
let PF_EDITING = null;    // id de l'accès en cours d'édition, ou null pour un nouveau

/* ---------- utilitaires (copie réduite de app.js) ---------- */
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label || 'timeout')), ms))]);
}
function safeUrl(u) {
  try { const x = new URL(u); return (x.protocol === 'https:' || x.protocol === 'http:') ? x.href : null; }
  catch { return null; }
}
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
    renderPlatforms();
  } catch (e) {
    showLogin('Erreur de chargement : ' + (e.message || e));
  }
}

/* ---------- données ---------- */
async function loadAll() {
  const { data, error } = await withTimeout(
    sb.from('hub_platforms').select('*').order('sort').order('name'), 12000, 'load-timeout');
  if (error) throw error;
  DATA.platforms = data || [];
}
async function refresh() { await loadAll(); renderPlatforms(); }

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
  const info = (p.info || '').trim();
  return `<article class="tile${p.fav ? ' fav' : ''}${info ? ' has-info' : ''}" data-pf-id="${esc(p.id)}" style="--pc:${pfHue(p.category)}">
    <a class="tile-main" href="${esc(u)}" target="_blank" rel="noopener noreferrer">
      <span class="tile-ico" aria-hidden="true">${esc(ico)}</span>
      <span class="tile-txt"><b>${esc(p.name)}</b><small>${esc(p.note || host)}</small></span>
    </a>
    ${info ? `<button type="button" class="tile-info" data-pf-info="${esc(p.id)}" aria-label="À quoi sert ${esc(p.name)} ?">ⓘ</button>` : ''}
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
  f.info.value = p.info || '';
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
    info: f.info.value.trim() || null,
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


/* ---------- infobulle « à quoi ça sert » ---------- */
let TIP_EL = null, TIP_FOR = null, TIP_TIMER = null;
const CAN_HOVER = window.matchMedia('(hover:hover)').matches;
function tipEl() {
  if (!TIP_EL) {
    TIP_EL = document.createElement('div');
    TIP_EL.id = 'pfTip'; TIP_EL.className = 'pf-tip'; TIP_EL.setAttribute('role', 'tooltip');
    document.body.appendChild(TIP_EL);
  }
  return TIP_EL;
}
function showTip(tile) {
  const p = DATA.platforms.find(x => x.id === Number(tile.dataset.pfId));
  const info = p && (p.info || '').trim();
  if (!info) return;
  const el = tipEl();
  el.innerHTML = `<b>${esc(p.name)}</b><span>${esc(info)}</span>`;
  el.style.visibility = 'hidden'; el.classList.add('on');
  const r = tile.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight, m = 8;
  let left = Math.min(Math.max(m, r.left), window.innerWidth - w - m);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - m) top = Math.max(m, r.top - h - 6);
  el.style.left = left + 'px'; el.style.top = top + 'px'; el.style.visibility = '';
  TIP_FOR = tile;
  tile.setAttribute('aria-describedby', 'pfTip');
}
function hideTip() {
  clearTimeout(TIP_TIMER);
  if (TIP_EL) TIP_EL.classList.remove('on');
  if (TIP_FOR) TIP_FOR.removeAttribute('aria-describedby');
  TIP_FOR = null;
}
document.addEventListener('mouseover', (e) => {
  if (!CAN_HOVER) return;
  const t = e.target.closest && e.target.closest('.tile.has-info');
  if (!t || t === TIP_FOR) return;
  hideTip();
  TIP_TIMER = setTimeout(() => showTip(t), 250);
});
document.addEventListener('mouseout', (e) => {
  if (!CAN_HOVER) return;
  const t = e.target.closest && e.target.closest('.tile');
  if (t && !t.contains(e.relatedTarget)) hideTip();
});
document.addEventListener('focusin', (e) => {
  const t = e.target.closest && e.target.closest('.tile.has-info');
  if (t && e.target.classList.contains('tile-main') && e.target.matches(':focus-visible')) { hideTip(); showTip(t); }
});
document.addEventListener('focusout', (e) => { if (e.target.closest && e.target.closest('.tile')) hideTip(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
window.addEventListener('scroll', hideTip, { passive: true });
window.addEventListener('resize', hideTip);

/* ---------- événements ---------- */
document.addEventListener('click', (e) => {
  const pfc = e.target.closest('[data-pfcat]');
  if (pfc) { PF_CAT = pfc.dataset.pfcat; renderPlatforms(); return; }
  const pfe = e.target.closest('[data-pf-edit]');
  if (pfe) { hideTip(); openPfEditor(pfe.dataset.pfEdit); return; }
  const pfi = e.target.closest('[data-pf-info]');
  if (pfi) {
    const tile = pfi.closest('.tile');
    if (TIP_FOR === tile) hideTip(); else { hideTip(); showTip(tile); }
    return;
  }
  if (TIP_FOR && !e.target.closest('#pfTip')) hideTip();
  const a = e.target.closest('[data-action]');
  if (a) {
    const act = a.dataset.action;
    if (act === 'logout') logout();
    else if (act === 'theme') toggleTheme();
    else if (act === 'new-platform') openPfEditor(null);
    else if (act === 'close-pf') closePf();
    else if (act === 'delete-platform') deletePf();
  }
});
$('#loginForm').addEventListener('submit', doLogin);
$('#pfForm').addEventListener('submit', savePf);
$('#pfEditor').addEventListener('close', () => { PF_EDITING = null; unlockScroll(); });
$('#pfSearch').addEventListener('input', (e) => { PF_Q = e.target.value; renderPlatforms(); });

// retour sur l'onglet : rafraîchir (les accès ont pu être modifiés ailleurs), sauf pendant l'édition
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && BOOTED && !$('#pfEditor').open) refresh().catch(() => {});
});

init();
