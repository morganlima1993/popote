'use strict';
/* Popote – planning des repas partagé, liste de courses Leclerc, invitations Google Agenda. */

// ---------- Utilitaires ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
};
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const mondayOf = (date) => { const d = new Date(date); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return ymd(d); };
const weekDays = (monday) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));
const DAY_NAMES = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const fmtDate = (s, opts = { day: 'numeric', month: 'short' }) => parseYmd(s).toLocaleDateString('fr-FR', opts);
const euro = (n) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const hashStr = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
// Recherche tolérante : accents, pluriels, petits mots et ordre des mots ignorés
const norm = (s) => String(s ?? '').toLowerCase().replace(/œ/g, 'oe').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const STOP = new Set(['de', 'du', 'des', 'd', 'l', 'la', 'le', 'les', 'a', 'au', 'aux', 'et', 'en', 'un', 'une', 'avec']);
const words = (q) => norm(q).split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w));
const findUrl = (t) => (String(t || '').match(/https?:\/\/[^\s<>"]+/i) || [''])[0].replace(/[).,;!]+$/, '');
const shuffle = (a, rnd = Math.random) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const seeded = (seed) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- État ----------
const DEFAULT_SETTINGS = {
  members: [
    { n: 'Adulte – portion normale', c: 1, lunch: true },
    { n: 'Adulte – double portion', c: 2, lunch: true },
    { n: 'Enfant 5 ans', c: 0.6, lunch: false },
    { n: 'Enfant 2 ans', c: 0.4, lunch: false },
  ],
  dinnerTime: '19:30',
  lunchTime: '11:00',
  hfPrice: 100,
  hfMeals: 5,
  autoDinners: 5,
  weekendLunch: true,
};
const emptyState = () => ({ v: 0, plan: {}, checked: {}, favs: {}, ai: {}, extras: {}, validated: {}, settings: null, prices: {}, repere: {}, receipts: [], stock: { at: null, items: {} }, pres: {} });

// Appliquer une opération (même code côté Apps Script)
function applyOp(s, op) {
  s.plan = s.plan || {}; s.checked = s.checked || {}; s.favs = s.favs || {}; s.ai = s.ai || {}; s.extras = s.extras || {}; s.validated = s.validated || {};
  switch (op.t) {
    case 'slot': {
      const d = s.plan[op.date] || (s.plan[op.date] = {});
      if (op.id) d[op.slot] = op.id; else delete d[op.slot];
      if (!Object.keys(d).length) delete s.plan[op.date];
      break;
    }
    case 'check': {
      const w = s.checked[op.week] || (s.checked[op.week] = {});
      if (op.v) w[op.key] = 1; else delete w[op.key];
      break;
    }
    case 'fav': if (op.v) s.favs[op.id] = 1; else delete s.favs[op.id]; break;
    case 'aidel': delete s.ai[op.id]; break;
    case 'pres': // présents d'un repas : multiplicateur par personne (0 = absent) + g = invités ; null = habitudes
      s.pres = s.pres || {};
      if (op.v) s.pres[op.key] = op.v; else delete s.pres[op.key];
      break;
    case 'settings': s.settings = op.v; break;
    case 'extra': (s.extras[op.week] || (s.extras[op.week] = [])).push(op.item); break;
    case 'extradel': s.extras[op.week] = (s.extras[op.week] || []).filter((x) => x.id !== op.id); break;
    case 'stock': {
      s.stock = s.stock || { at: null, items: {} }; s.stock.items = s.stock.items || {};
      if (op.q > 0) s.stock.items[op.key] = { ...(s.stock.items[op.key] || {}), ...(op.info || {}), q: op.q }; else delete s.stock.items[op.key];
      s.stock.at = op.at; break;
    }
    case 'stockreset': s.stock = { at: op.at, items: {} }; break;
  }
}

let cfg = LS.get('popote_cfg', { url: '', code: '' });
let state = Object.assign(emptyState(), LS.get('popote_state', {}));
let queue = LS.get('popote_queue', []);
const ui = { tab: 'plan', week: mondayOf(new Date()), showLunch: LS.get('popote_lunch', false), filter: 'all', q: '', seed: Date.now() % 100000, listWeek: null };

const settings = () => Object.assign({}, DEFAULT_SETTINGS, state.settings || {});
const saveLocal = () => { LS.set('popote_state', state); LS.set('popote_queue', queue); };

// ---------- Recettes & quantités ----------
function allRecipes() { return RECIPES.concat(Object.values(state.ai || {})); }
function getRecipe(id) { return RECIPES.find((r) => r.id === id) || (state.ai || {})[id] || null; }

// Liste normalisée des ingrédients d'une recette
function ingredients(r) {
  return (r.i || []).map((x) => {
    if (Array.isArray(x)) {
      const c = CATALOG[x[0]]; if (!c) return null;
      return { key: x[0], q: x[1] || 0, ...c };
    }
    const c = x.k && CATALOG[x.k];
    if (c) return { key: x.k, q: x.q || 0, ...c };
    const pl = x.r === 'pl';
    return { key: 'x:' + x.n.toLowerCase().trim(), n: x.n, q: x.q || 0, u: x.u || 'pc', r: x.r || 'au', pk: x.pk || 0, pp: x.pp || 0, pl: pl ? 1 : 0 };
  }).filter(Boolean);
}
const matches = (r, ws) => { const hay = norm(r.t + ' ' + ingredients(r).map((g) => g.n).join(' ')); return ws.every((w) => hay.includes(w)); };
// titres d'abord, puis ingrédients
function searchRecipes(rs, q) {
  const ws = words(q); if (!ws.length) return rs;
  const inTitle = (r) => { const t = norm(r.t); return ws.every((w) => t.includes(w)); };
  const hit = rs.filter((r) => matches(r, ws));
  return [...hit.filter(inTitle), ...hit.filter((r) => !inTitle(r))];
}

// ---------- Qui mange quand ----------
// m.days = { l: [7 × 0/1], d: [7 × 0/1] } (lundi en premier) ; sans ce champ : ancien réglage « midi »
const dayIdx = (date) => (parseYmd(date).getDay() + 6) % 7;
const memberDays = (m) => m.days || { l: [0, 1, 2, 3, 4, 5, 6].map((i) => (i >= 5 || m.lunch ? 1 : 0)), d: [1, 1, 1, 1, 1, 1, 1] };
const presOf = (slot, date) => (date && state.pres?.[`${date}|${slot}`]) || null;
// multiplicateur de portion d'une personne à un repas (0 = absente)
function memberMult(m, i, slot, date) {
  const o = presOf(slot, date);
  if (o && o[i] != null) return Number(o[i]);
  return date ? Number(memberDays(m)[slot][dayIdx(date)]) : 1;
}
const isWeekend = (date) => date && [0, 6].includes(parseYmd(date).getDay());
// Invités d'un repas : g = adultes (1 portion), k = enfants (½ portion)
const KID_PORTION = 0.5;
const guestsOf = (slot, date) => { const o = presOf(slot, date) || {}; return { g: Number(o.g || 0), k: Number(o.k || 0) }; };
function guestText(slot, date) {
  const { g, k } = guestsOf(slot, date);
  return [g && `${g} adulte${g > 1 ? 's' : ''}`, k && `${k} enfant${k > 1 ? 's' : ''}`].filter(Boolean).join(' et ');
}
function factorFor(slot, date) {
  const { g, k } = guestsOf(slot, date);
  const t = settings().members.reduce((a, m, i) => a + Number(m.c || 0) * memberMult(m, i, slot, date), 0) + g + k * KID_PORTION;
  return Math.round(t * 100) / 100;
}
const absentNames = (slot, date) => settings().members.filter((m, i) => !memberMult(m, i, slot, date)).map((m) => m.n);
const fmtPort = (f) => (f ? `${f.toLocaleString('fr-FR')} portion${f >= 2 ? 's' : ''}` : 'personne');
const monthOf = (date) => (date ? parseYmd(date) : new Date()).getMonth() + 1;

// Saison : produit frais hors saison -> équivalent surgelé si disponible
function seasonal(g, month) {
  if (!g.s || g.s.includes(month)) return g;
  if (g.fz && CATALOG[g.fz[0]]) { const f = CATALOG[g.fz[0]]; return { ...f, key: g.fz[0], q: g.q * g.fz[1], swappedFrom: g.n }; }
  return { ...g, offSeason: 1 };
}
function ingredientsFor(r, date) { const m = monthOf(date); return ingredients(r).map((g) => seasonal(g, m)); }
function seasonInfo(r, month = monthOf()) {
  let fresh = 0, off = 0, swapped = 0;
  for (const g of ingredients(r)) { if (!g.s) continue; if (g.s.includes(month)) fresh++; else if (g.fz) swapped++; else off++; }
  return { fresh, off, swapped, badge: fresh > 0 && off === 0 };
}
// ---------- Stock (inventaire) ----------
const PERISHABLE = ['fl', 'vi', 'ch', 'cr', 'bo'];
const stockItems = () => state.stock?.items || {};
const stockAt = () => state.stock?.at || null;
// l'inventaire s'applique à la semaine où il a été fait et à la suivante
function stockAppliesTo(monday) {
  const at = stockAt(); if (!at || !Object.keys(stockItems()).length) return false;
  const m0 = mondayOf(new Date(at));
  return monday === m0 || monday === addDays(m0, 7);
}
function stockScore(r) {
  const it = stockItems(); let sc = 0;
  for (const g of ingredients(r)) if (!g.pl && it[g.key]) sc += PERISHABLE.includes(g.r) ? 2 : 1;
  return sc;
}
const isRep = (key) => !!(CATALOG[key]?.rep || state.repere?.[key]);
const repTag = (key) => (isRep(key) ? ' <span class="reptag">Repère</span>' : '');

function fmtQty(q, u, unitName) {
  if (u === 'g') return q >= 1000 ? `${(Math.round(q / 50) * 50 / 1000).toLocaleString('fr-FR')} kg` : `${Math.max(10, Math.round(q / 10) * 10)} g`;
  if (u === 'ml') return q >= 1000 ? `${(Math.round(q / 50) * 50 / 1000).toLocaleString('fr-FR')} L` : `${Math.max(10, Math.round(q / 10) * 10)} ml`;
  const n = Math.round(q * 2) / 2;
  const txt = n < 0.5 ? '¼' : (Number.isInteger(n) ? String(n) : `${Math.floor(n) || ''}½`);
  return unitName ? `${txt} ${unitName}${n > 1 ? 's' : ''}` : txt;
}

function recipeIngredientLines(r, factor, date) {
  return ingredientsFor(r, date).map((g) => ({ key: g.key, name: g.n, qty: g.pl ? '' : fmtQty(g.q * factor, g.u, g.unitName),
    note: g.swappedFrom ? `❄️ surgelé (${g.swappedFrom.toLowerCase()} hors saison)` : g.offSeason ? 'hors saison' : '' }));
}

// ---------- Synchronisation ----------
let flushing = false, flushTimer = null, dragging = false, pendingRender = false;

function setSync(s) {
  const el = $('#sync'); el.className = 'sync ' + s;
  el.title = { ok: 'Synchronisé', busy: 'Synchronisation…', off: 'Hors ligne / non synchronisé', '': 'Mode local' }[s] || '';
}

async function api(action, data = {}) {
  if (!cfg.url) throw new Error('Synchronisation non configurée (voir Réglages)');
  const r = await fetch(cfg.url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ code: cfg.code, action, ...data }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j;
}

function adoptServer(srv) {
  const before = JSON.stringify(state);
  state = Object.assign(emptyState(), srv || {});
  for (const op of queue) applyOp(state, op);
  saveLocal();
  if (JSON.stringify(state) !== before) render(); // ne pas effacer une saisie en cours si rien n'a changé
}

function commit(op) {
  applyOp(state, op); queue.push(op); saveLocal(); render();
  clearTimeout(flushTimer); flushTimer = setTimeout(flush, 400);
}

async function flush() {
  if (!cfg.url) { setSync(''); return; }
  if (flushing) return;
  flushing = true; setSync('busy');
  try {
    if (queue.length) {
      const ops = queue.slice();
      const j = await api('ops', { ops });
      queue = queue.slice(ops.length);
      adoptServer(j.state);
    } else {
      const j = await api('get');
      adoptServer(j.state);
    }
    setSync('ok');
  } catch (e) {
    console.warn(e); setSync('off');
  } finally { flushing = false; }
}

// ---------- Rendu ----------
function render() {
  if (dragging) { pendingRender = true; return; }
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const v = $('#view');
  const y = window.scrollY;
  v.innerHTML = { plan: viewPlan, recipes: viewRecipes, list: viewList, stock: viewStock, settings: viewSettings }[ui.tab]();
  window.scrollTo(0, y);
}

const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? pad(m % 60) : ''}` : `${m} min`);
function recipeCard(r, extra = '') {
  const cat = CATS[r.c] || {};
  return `<div class="rc" data-drag="${esc(r.id)}" data-open="${esc(r.id)}" ${extra}>
    <div class="em">${esc(r.e || '🍽️')}</div>
    ${r.ai ? '<span class="ai">✨</span>' : ''}<span class="cat">${cat.e || ''}</span>
    <div class="tt">${esc(r.t)}</div>
    <div class="meta">⏱ ${fmtMin(r.m)}${stockAt() && stockScore(r) >= 2 ? ' · 🧺' : ''}${r.ant ? ' · 🌴' : ''}${seasonInfo(r).badge ? ' · 🌱' : ''}${state.favs[r.id] ? ' · ⭐' : ''}</div>
  </div>`;
}

function weekPlanned(monday) {
  const out = [];
  for (const d of weekDays(monday)) for (const slot of ['l', 'd']) {
    const id = state.plan[d]?.[slot]; const r = id && getRecipe(id);
    if (r) out.push({ date: d, slot, r });
  }
  return out;
}
function weekHash(monday) {
  const s = settings();
  return hashStr(JSON.stringify([weekPlanned(monday).map((x) => { const o = presOf(x.slot, x.date); return o ? [x.date, x.slot, x.r.id, o] : [x.date, x.slot, x.r.id]; }), s.members, s.dinnerTime, s.lunchTime]));
}

function balance(monday) {
  const items = weekPlanned(monday);
  const count = { volaille: 0, boeuf: 0, porc: 0, poisson: 0, vege: 0 };
  items.forEach((x) => { count[x.r.c] = (count[x.r.c] || 0) + 1; });
  const pills = [
    `<span class="pill ${count.poisson >= 2 ? 'good' : 'bad'}">🐟 Poisson ${count.poisson}/2</span>`,
    `<span class="pill ${count.vege >= 1 ? 'good' : 'bad'}">🥦 Végé ${count.vege}/1+</span>`,
    `<span class="pill ${count.boeuf <= 2 ? 'good' : 'bad'}">🐄 Bœuf ${count.boeuf} (max 2)</span>`,
    `<span class="pill">🐔 Volaille ${count.volaille}</span>`,
    `<span class="pill ${count.porc <= 2 ? '' : 'bad'}">🐷 Porc ${count.porc}</span>`,
  ];
  return { count, html: pills.join('') };
}

function recentIds(monday, weeks = 3) {
  const ids = new Set();
  for (let w = 1; w <= weeks; w++) weekPlanned(addDays(monday, -7 * w)).forEach((x) => ids.add(x.r.id));
  return ids;
}

function suggestions(monday, n = 10) {
  const inWeek = new Set(weekPlanned(monday).map((x) => x.r.id));
  const recent = recentIds(monday);
  const rnd = seeded(ui.seed + parseYmd(monday).getTime() / 864e5);
  const month = monthOf(monday);
  const useStock = stockAppliesTo(monday);
  const score = (r) => (recent.has(r.id) ? 2 : 0) + (seasonInfo(r, month).off ? 1 : 0) - (state.favs[r.id] ? 0.5 : 0) - (useStock ? stockScore(r) * 0.8 : 0);
  const pool = shuffle(allRecipes().filter((r) => !inWeek.has(r.id)), rnd).sort((a, b) => score(a) - score(b));
  // garantir de la variété : au moins 2 poissons et 2 végé dans les idées
  const pick = [];
  const take = (c, k) => pool.filter((r) => r.c === c && !pick.includes(r)).slice(0, k).forEach((r) => pick.push(r));
  if (useStock) pool.filter((r) => stockScore(r) >= 2).slice(0, 4).forEach((r) => pick.push(r));
  take('poisson', 2); take('vege', 2); take('volaille', 2);
  pool.filter((r) => r.ant && !pick.includes(r)).slice(0, 2).forEach((r) => pick.push(r));
  pool.forEach((r) => { if (pick.length < n && !pick.includes(r)) pick.push(r); });
  return useStock ? pick.sort((a, b) => stockScore(b) - stockScore(a)) : shuffle(pick, rnd);
}

function viewPlan() {
  const days = weekDays(ui.week);
  const today = ymd(new Date());
  const s = settings();
  const val = state.validated?.[ui.week];
  const planned = weekPlanned(ui.week);
  let status = '';
  if (val && val.h === weekHash(ui.week)) status = `<div class="status ok">✅ Semaine validée le ${new Date(val.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, les invitations sont envoyées.</div>`;
  else if (val) status = `<div class="status warn">✏️ Le planning a changé depuis la validation. Revalide pour mettre à jour les agendas.</div>`;

  const slotHtml = (d, slot) => {
    const id = state.plan[d]?.[slot]; const r = id && getRecipe(id);
    const lbl = slot === 'd' ? `Dîner<br>${s.dinnerTime}` : `Midi<br>${s.lunchTime}`;
    const f = factorFor(slot, d);
    const who = `<button class="who ${presOf(slot, d) ? 'custom' : ''} ${f ? '' : 'none'}" data-pres="${d}|${slot}" aria-label="Qui mange ? ${fmtPort(f)}">👥 ${f ? f.toLocaleString('fr-FR') : '0'}</button>`;
    if (!r) return `<div class="slot ${slot === 'l' ? 'lunch' : ''}" data-drop="${d}|${slot}" data-pick="${d}|${slot}"><div class="lbl">${lbl}</div><div class="grow">${f ? '+ Glisser une recette ici' : 'Personne ne mange ici'}</div>${who}</div>`;
    return `<div class="slot filled ${slot === 'l' ? 'lunch' : ''}" data-drop="${d}|${slot}">
      <div class="lbl">${lbl}</div>
      <div class="rc" style="border:0;background:none;padding:0;flex:1;display:flex;gap:8px;align-items:center" data-drag="${esc(r.id)}" data-from="${d}|${slot}" data-open="${esc(r.id)}" data-slot="${d}|${slot}">
        <div class="em">${esc(r.e)}</div><div><div class="tt">${esc(r.t)}</div><div class="meta">⏱ ${fmtMin(r.m)} · ${(CATS[r.c] || {}).e || ''}${r.ant ? ' 🌴' : ''}${r.m > 30 && !isWeekend(d) ? ' · ⚠️ long pour un soir' : ''}</div></div>
      </div>${who}</div>`;
  };

  const ideas = suggestions(ui.week).map((r) => `<div class="idea">${recipeCard(r)}</div>`).join('');
  const bal = balance(ui.week);
  const list = buildList(ui.week);
  const dinners = planned.filter((x) => x.slot === 'd').length;
  const eaten = planned.filter((x) => factorFor(x.slot, x.date) > 0).length;
  const hfCost = (s.hfPrice / s.hfMeals) * eaten;

  return `${cfg.url ? '' : onboardingCard()}
  <div class="weeknav">
    <button data-act="prevweek" aria-label="Semaine précédente">‹</button>
    <div class="label">Semaine du ${fmtDate(ui.week, { day: 'numeric', month: 'long' })}<small>${dinners} dîner(s) · ${planned.length - dinners} midi(s)</small></div>
    <button data-act="nextweek" aria-label="Semaine suivante">›</button>
  </div>
  ${status}
  <h3>Idées${stockAppliesTo(ui.week) ? ' · 🧺 priorité à ton stock' : ''} · glisse-les dans un jour 👇</h3>
  ${!stockAppliesTo(ui.week) && !planned.length ? `<button class="btn small secondary" data-tab="stock" style="margin-bottom:6px">🧺 Faire l’inventaire d’abord (frigo, placard)</button>` : ''}
  <div class="ideas">${ideas}</div>
  <div class="row"><button class="btn small ghost" data-act="reshuffle">🔀 Autres idées</button>
    <button class="btn small ghost" data-act="autofill">🪄 Remplir ${s.autoDinners} dîners${s.weekendLunch ? ' + midis du week-end' : ''}</button>
    <button class="btn small ghost" data-act="togglelunch">${ui.showLunch ? '🙈 Masquer' : '🥗 Afficher'} les midis en semaine</button></div>
  <div class="balance">${bal.html}</div>
  <div class="days">
    ${days.map((d, i) => `<div class="day ${d === today ? 'today' : ''}">
      <div class="dh">${DAY_NAMES[i]} <span>${fmtDate(d)}</span></div>
      ${(ui.showLunch && i < 5) || i >= 5 ? slotHtml(d, 'l') : ''}
      ${slotHtml(d, 'd')}
    </div>`).join('')}
  </div>
  ${planned.length ? `<div class="card" style="margin-top:10px">
    <div class="total"><span>Courses estimées</span><span>≈ ${euro(list.total)}</span></div>
    <div class="muted">HelloFresh pour ${eaten} repas ≈ ${euro(hfCost)} · économie ≈ <b>${euro(Math.max(0, hfCost - list.total))}</b></div>
  </div>` : ''}
  <div class="actions">
    <button class="btn secondary" data-act="golist">🛒 Liste de courses</button>
    <button class="btn ghost" data-act="clearweek">🗑 Vider la semaine</button>
    <button class="btn orange full" data-act="validate" ${planned.length ? '' : 'disabled'}>✅ Valider & envoyer les invitations</button>
  </div>
  <p class="muted">Astuce : sur téléphone, <b>appuie 1/4 de seconde</b> sur une recette puis glisse-la. Tu peux aussi toucher un créneau vide pour choisir. Pour retirer un repas, glisse-le sur la corbeille. Touche <b>👥</b> pour dire qui mange à ce repas.</p>`;
}

function viewRecipes() {
  const q = ui.q.trim();
  let rs = allRecipes();
  if (ui.filter === 'fav') rs = rs.filter((r) => state.favs[r.id]);
  else if (ui.filter === 'ai') rs = rs.filter((r) => r.ai);
  else if (ui.filter === 'ant') rs = rs.filter((r) => r.ant);
  else if (ui.filter === 'long') rs = rs.filter((r) => r.m > 30);
  else if (ui.filter === 'season') rs = rs.filter((r) => seasonInfo(r).badge);
  else if (ui.filter !== 'all') rs = rs.filter((r) => r.c === ui.filter);
  if (q) rs = searchRecipes(rs, q);
  const chips = [['all', 'Toutes'], ['fav', '⭐ Favoris'], ['season', '🌱 De saison'], ['ant', '🌴 Antillais'], ['long', '🕰 Week-end'], ['ai', '✨ IA & importées'], ...Object.entries(CATS).map(([k, c]) => [k, c.e + ' ' + c.n])]
    .map(([k, l]) => `<button class="chip ${ui.filter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`).join('');
  return `
  <input class="search" id="search" placeholder="🔍 Nom d’un plat ou ingrédient (ex : salade de gésiers)" value="${esc(ui.q)}">
  ${q.length >= 3 ? askAI(q) : `<div class="card aibox" style="margin-top:10px">
    <b>✨ Nouvelles idées avec l’IA</b>
    <div class="muted" style="margin:4px 0 8px">Décris une envie : de saison, un ingrédient à finir, un plat préféré des enfants…</div>
    <div class="chips">${[['soir', '⚡ Soir rapide'], ['frigo', '🧺 Avec mon stock'], ['midi_ant', '🌴 Midi antillais'], ['weekend', '🕰 Week-end mijoté'], ['weekend_ant', '🌴 Week-end antillais']]
      .map(([k, l]) => `<button class="chip ${ui.aiMode === k ? 'on' : ''}" data-aimode="${k}">${l}</button>`).join('')}</div>
    <textarea id="aiPrompt" placeholder="ex : plats réconfortants avec du potiron, ou recettes avec des lentilles">${esc(ui.aiPrompt || '')}</textarea>
    <div class="row" style="margin-top:8px"><button class="btn orange grow" data-act="generate" id="genBtn">✨ Proposer 3 recettes</button></div>
  </div>
  <div class="card" style="margin-top:10px">
    <b>📥 Importer une recette</b>
    <div class="muted" style="margin:4px 0 8px">Lien d’un site de cuisine, texte copié, photo d’une fiche HelloFresh (recto + verso) ou PDF : Popote la convertit avec les produits Leclerc et vos portions.</div>
    <textarea id="importText" placeholder="Colle ici un lien (https://…) ou le texte d’une recette">${esc(ui.importText || '')}</textarea>
    <div class="row" style="margin:6px 0 10px"><button class="btn grow" data-act="importtext">Importer</button><button class="btn secondary" data-act="pasteimport">📋 Coller</button></div>
    <label class="btn secondary block" style="text-align:center">📷 Choisir photo(s) ou PDF<input type="file" accept="image/*,application/pdf" multiple id="importInput" hidden></label>
  </div>`}
  <div class="chips">${chips}</div>
  <div class="grid">${rs.map((r) => recipeCard(r)).join('') || '<p class="muted">Aucune recette.</p>'}</div>`;
}

const askAI = (q, slotKey = '') => `<button class="btn orange block" style="margin:8px 0" data-act="findai" data-q="${esc(q)}" data-slot="${esc(slotKey)}">✨ Demander la recette « ${esc(q)} » à l’IA</button>`;

// ---------- Liste de courses ----------
function buildList(monday) {
  const agg = new Map(); const pantry = new Map();
  for (const { date, slot, r } of weekPlanned(monday)) {
    const f = factorFor(slot, date);
    if (!f) continue; // personne ne mange : rien à acheter
    for (const g of ingredientsFor(r, date)) {
      if (g.pl || g.r === 'pl') { pantry.set(g.key, { key: g.key, n: g.n, r: 'pl' }); continue; }
      const cur = agg.get(g.key) || { ...g, q: 0, recipes: new Set() };
      cur.q += g.q * f; cur.recipes.add(r.t); agg.set(g.key, cur);
    }
  }
  let total = 0;
  const items = [];
  const useStock = stockAppliesTo(monday); const st = stockItems();
  for (const p of [...pantry.values()]) if (useStock && st[p.key]) { pantry.delete(p.key); items.push({ key: p.key, n: p.n, r: 'stock', qty: '', cost: 0 }); }
  for (const g0 of agg.values()) {
    let g = g0;
    if (useStock && st[g.key]) {
      const have = st[g.key].q || 0;
      if (have >= g.q * 0.9) { items.push({ key: g.key, n: g.n, r: 'stock', qty: `${fmtQty(g.q, g.u, g.unitName)} <span class="muted">(stock ${fmtQty(have, g.u, g.unitName)})</span>`, cost: 0, recipes: [...g.recipes] }); continue; }
      g = { ...g, q: g.q - have, partial: have };
    }
    let qty, cost = 0;
    const learned = state.prices?.[g.key]?.ppu;
    if (g.v || !g.pk) {
      qty = fmtQty(g.q, g.u, g.unitName);
      cost = learned ? g.q * learned : g.pk ? (g.q / g.pk) * g.pp : 0;
    } else {
      const packs = Math.max(1, Math.ceil(g.q / g.pk - 0.08));
      if (g.u === 'pc' && g.pk === 1 && !g.pn) qty = String(packs);
      else qty = g.pn ? `${packs} ${g.pn}` : `${packs} × ${fmtQty(g.pk, g.u)}`;
      cost = learned ? packs * g.pk * learned : packs * g.pp;
      if (g.pk > 1) qty += `<br><span class="muted">${fmtQty(g.q, g.u, g.unitName)} utilisés</span>`;
    }
    total += cost;
    if (g.partial) qty += `<br><span class="muted">déjà ${fmtQty(g.partial, g.u, g.unitName)} en stock</span>`;
    items.push({ key: g.key, n: g.n, r: g.r || 'au', qty, cost, learned: !!learned, swapped: g.swappedFrom, recipes: [...g.recipes] });
  }
  for (const p of pantry.values()) items.push({ key: p.key, n: p.n, r: 'pl', qty: '', cost: 0, recipes: [] });
  for (const x of state.extras?.[monday] || []) items.push({ key: 'e:' + x.id, n: x.n, r: 'au', qty: '', cost: 0, extra: x.id });
  return { items, total };
}

function viewList() {
  const w = ui.week;
  const { items, total } = buildList(w);
  const checked = state.checked?.[w] || {};
  const n = items.filter((i) => i.r !== 'pl' && i.r !== 'stock').length;
  const done = items.filter((i) => i.r !== 'pl' && i.r !== 'stock' && checked[i.key]).length;
  const groups = [...RAYONS, ['stock', `🧺 Déjà à la maison (inventaire du ${stockAt() ? new Date(stockAt()).toLocaleDateString('fr-FR') : ''})`]].map(([k, label]) => {
    const its = items.filter((i) => i.r === k).sort((a, b) => a.n.localeCompare(b.n));
    if (!its.length) return '';
    return `<h3>${label}</h3><div class="card">${its.map((i) => `
      <label class="li ${checked[i.key] ? 'done' : ''}">
        <input type="checkbox" data-check="${esc(i.key)}" ${checked[i.key] ? 'checked' : ''}>
        <span class="name">${esc(i.n)}${repTag(i.key)}${i.swapped ? ' <span class="muted">❄️ hors saison</span>' : ''}${i.recipes?.length ? `<br><span class="muted">${esc(i.recipes.join(' · '))}</span>` : ''}</span>
        <span class="q">${i.qty}</span>
        ${i.extra ? `<button class="del" data-delextra="${esc(i.extra)}" aria-label="Supprimer">×</button>` : ''}
      </label>`).join('')}</div>`;
  }).join('');
  return `
  <div class="weeknav">
    <button data-act="prevweek">‹</button>
    <div class="label">Courses · semaine du ${fmtDate(w, { day: 'numeric', month: 'long' })}<small>${done}/${n} articles · E.Leclerc Raon-l’Étape</small></div>
    <button data-act="nextweek">›</button>
  </div>
  ${n ? `<div class="card"><div class="total"><span>Total estimé</span><span>≈ ${euro(total)}</span></div>
    <div class="muted">Prix indicatifs Marque Repère${Object.keys(state.prices || {}).length ? `, dont <b>${Object.keys(state.prices).length} prix réels</b> appris de tes tickets` : ''}. Arrondi au conditionnement supérieur.</div></div>` : '<p class="muted">Aucun repas planifié cette semaine. Ajoute des recettes dans le planning.</p>'}
  <div class="card" style="margin-top:10px"><b>📷 Ticket de caisse</b>
    <div class="muted" style="margin:4px 0 8px">Photographie ton ticket Leclerc : Popote apprend les vrais prix et repère les produits Marque Repère.</div>
    <label class="btn secondary block" style="text-align:center">📷 Scanner un ticket (photo, capture ou PDF)<input type="file" accept="image/*,application/pdf" id="receiptInput" hidden></label>
    ${(state.receipts || []).length ? `<div class="muted" style="margin-top:6px">Derniers tickets : ${state.receipts.slice(-3).reverse().map((x) => `${esc(x.date || '')} ${euro(x.total || 0)}`).join(' · ')}</div>` : ''}
  </div>
  <div class="row" style="margin:10px 0"><input class="search grow" id="extraInput" placeholder="Ajouter un article (couches, fruits, goûters…)"><button class="btn small" data-act="addextra">Ajouter</button></div>
  ${groups}
  <div class="actions"><button class="btn secondary" data-act="sharelist">📤 Partager / copier la liste</button><button class="btn ghost" data-act="uncheckall">↺ Tout décocher</button></div>`;
}

function listText(monday) {
  const { items, total } = buildList(monday);
  const checked = state.checked?.[monday] || {};
  let out = `🛒 Courses Leclerc, semaine du ${fmtDate(monday, { day: 'numeric', month: 'long' })} (≈ ${euro(total)})\n`;
  for (const [k, label] of RAYONS) {
    const its = items.filter((i) => i.r === k && !checked[i.key] && i.r !== 'stock');
    if (!its.length) continue;
    out += `\n${label}\n` + its.map((i) => `• ${i.n}${i.qty ? ' : ' + i.qty.replace(/<[^>]+>/g, '') : ''}`).join('\n') + '\n';
  }
  return out;
}

// ---------- Vue Stock ----------
function stepFor(c) { return c.u === 'g' || c.u === 'ml' ? (c.v || !c.pk || c.pk > 1000 ? 100 : c.pk) : 1; }
function viewStock() {
  const it = stockItems();
  const keys = Object.keys(it);
  const info = (k) => CATALOG[k] || { n: it[k].n || k, u: it[k].u || 'pc', r: it[k].r || 'au' };
  const groups = RAYONS.map(([r, label]) => {
    const ks = keys.filter((k) => (info(k).r || 'au') === r).sort((a, b) => info(a).n.localeCompare(info(b).n));
    if (!ks.length) return '';
    return `<h3>${label}</h3><div class="card">${ks.map((k) => { const c = info(k); const q = it[k].q;
      return `<div class="li"><span class="name">${esc(c.n)}${repTag(k)}</span>
        ${c.pl ? '<span class="q">✔ en stock</span>' : `<button class="btn small ghost" data-stockstep="${esc(k)}" data-dir="-1">−</button>
        <span class="q" style="min-width:64px">${fmtQty(q, c.u, c.unitName)}</span>
        <button class="btn small ghost" data-stockstep="${esc(k)}" data-dir="1">+</button>`}
        <button class="del" data-stockdel="${esc(k)}" aria-label="Retirer">×</button></div>`; }).join('')}</div>`;
  }).join('');
  const options = Object.entries(CATALOG).filter(([k]) => !it[k]).map(([k, c]) => `<option value="${esc(c.n)}"></option>`).join('');
  return `
  <h2>🧺 Inventaire</h2>
  <div class="muted" style="margin:0 4px 8px">${stockAt() ? `Mis à jour le ${new Date(stockAt()).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${keys.length} produit(s). Il sert pour la semaine en cours et la suivante.` : 'Fais le tour du frigo et des placards avant de planifier : Popote propose d’abord les recettes qui les utilisent et les retire de la liste de courses.'}</div>
  <div class="actions">
    <label class="btn orange full" style="text-align:center">📷 Photo du frigo / placard / congélateur<input type="file" accept="image/*" multiple id="stockPhoto" hidden></label>
    <input class="search full" id="stockAdd" list="catalogList" placeholder="➕ Ajouter un produit (tape son nom)">
    <datalist id="catalogList">${options}</datalist>
  </div>
  ${groups || '<p class="muted">Stock vide.</p>'}
  <div class="actions">
    <button class="btn" data-act="stockplan">➡️ Planifier avec ce stock</button>
    <button class="btn ghost" data-act="stockreset">🗑 Vider l’inventaire</button>
    <button class="btn secondary full" data-act="stockai">✨ L’IA invente 3 recettes avec mon stock</button>
  </div>`;
}

async function stockPhoto(files) {
  if (!cfg.url) { toast('Configure d’abord la synchronisation ⚙️'); return; }
  busy('Inventaire en cours… (≈ 30 à 60 s)');
  try {
    const parts = []; for (const f of [...files].slice(0, 4)) parts.push(await fileToPart(f));
    const j = await api('inventory', { parts, catalog: catalogText(), at: new Date().toISOString() });
    adoptServer(j.state); closeSheet();
    toast(`🧺 ${j.added} produit(s) ajouté(s). Vérifie les quantités`, 4000);
  } catch (e) { closeSheet(); toast('❌ ' + e.message, 6000); }
}

// ---------- Configuration ----------
function parseSetup(text) {
  const t = String(text || '').trim();
  const m = t.match(/#setup=([A-Za-z0-9+/=_-]+)/) || t.match(/^([A-Za-z0-9+/=]{40,})$/);
  if (!m) return null;
  try { const c = JSON.parse(decodeURIComponent(escape(atob(m[1])))); return c.url && c.code ? c : null; } catch { return null; }
}
async function applySetup(text) {
  const c = parseSetup(text);
  if (!c) { toast('Lien d’installation non reconnu', 4000); return; }
  cfg = c; LS.set('popote_cfg', cfg); toast('✅ Popote configurée !'); render(); await flush();
}
function onboardingCard() {
  return `<div class="card" style="border-color:var(--orange);margin-bottom:10px">
    <b>👋 Dernière étape : connecter Popote</b>
    <div class="muted" style="margin:4px 0 8px">Copie le <b>lien d’installation</b> (reçu par message), puis touche le bouton. Sur iPhone, l’app de l’écran d’accueil ne voit pas ce que Safari a mémorisé : il faut le faire une fois ici.</div>
    <button class="btn orange block" data-act="pastesetup">📋 Coller le lien d’installation</button>
    <input class="search" id="setupInput" placeholder="…ou colle-le ici" style="margin-top:8px">
  </div>`;
}

// ---------- Réglages ----------
function viewSettings() {
  const s = settings();
  const setupLink = cfg.url ? `${location.origin}${location.pathname}#setup=${btoa(unescape(encodeURIComponent(JSON.stringify(cfg))))}` : '';
  return `
  <h2>🔗 Synchronisation & agendas</h2>
  <div class="card">
    <label class="field"><span>URL du script Google (Apps Script)</span><input id="cfgUrl" value="${esc(cfg.url)}" placeholder="https://script.google.com/macros/s/…/exec"></label>
    <label class="field"><span>Code du foyer</span><input id="cfgCode" value="${esc(cfg.code)}" placeholder="donné par la fonction setup()"></label>
    <div class="row"><button class="btn grow" data-act="savecfg">Enregistrer & tester</button><button class="btn secondary" data-act="pastesetup">📋 Coller un lien</button></div>
    ${setupLink ? `<p class="muted" style="margin-top:12px">📲 <b>Pour le 2ᵉ téléphone</b> : envoie ce lien. Il configure tout automatiquement.</p>
      <button class="btn secondary block" data-act="sharesetup" data-link="${esc(setupLink)}">Partager le lien d’installation</button>` : ''}
  </div>

  <h2>🔑 Intelligence artificielle</h2>
  <div class="card">
    <div class="muted">Nécessaire pour : créer des recettes ✨, importer des fiches HelloFresh 📥, scanner les tickets 🧾. Clé à créer sur console.anthropic.com (rubrique API Keys). Elle est enregistrée dans ton script Google, jamais sur le téléphone.</div>
    <label class="field"><span>Clé API Anthropic (sk-ant-…)</span><input id="aiKey" type="password" autocomplete="off" placeholder="${ui.aiOk ? '✅ clé déjà enregistrée' : 'sk-ant-…'}"></label>
    <button class="btn block" data-act="savekey">Enregistrer la clé</button>
  </div>

  <h2>👨‍👩‍👧‍👦 Foyer & portions</h2>
  <div class="card" id="members">
    ${s.members.map((m, i) => `<div class="member">
      <input data-m="${i}" data-f="n" value="${esc(m.n)}">
      <input data-m="${i}" data-f="c" type="number" step="0.1" min="0" value="${m.c}" title="Portion (1 = adulte)">
      <div class="wk">${[['l', 'Midi'], ['d', 'Dîner']].map(([sl, lb]) => `<span>${lb}</span>${memberDays(m)[sl].map((v, k) => `<button class="${v ? 'on' : ''}" data-wk="${i}|${sl}|${k}" aria-pressed="${!!v}" aria-label="${esc(m.n)}, ${DAY_NAMES[k]} ${lb.toLowerCase()}">${'LMMJVSD'[k]}</button>`).join('')}`).join('')}</div>
    </div>`).join('')}
    <p class="muted">Portion : 1 = un adulte normal. Touche un jour pour dire si la personne mange à la maison (vert) ou non (gris), chaque semaine. Pour une exception, touche 👥 sur le repas dans le planning.</p>
    <div class="row"><button class="btn small ghost" data-act="addmember">+ Personne</button><button class="btn small ghost" data-act="delmember">− Dernière</button></div>
  </div>

  <h2>⏰ Horaires & préférences</h2>
  <div class="card">
    <label class="field"><span>Heure du dîner (agenda)</span><input id="setDinner" type="time" value="${s.dinnerTime}"></label>
    <label class="field"><span>Heure du midi (agenda)</span><input id="setLunch" type="time" value="${s.lunchTime}"></label>
    <label class="field"><span>Nombre de dîners remplis par 🪄</span><input id="setAuto" type="number" min="1" max="7" value="${s.autoDinners}"></label>
    <label class="field" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="setWeLunch" ${s.weekendLunch ? 'checked' : ''} style="width:auto"> <span style="margin:0">🪄 remplit aussi les midis du samedi et du dimanche (plats mijotés / antillais, toute la famille)</span></label>
    <label class="field"><span>Prix HelloFresh de référence (€ / semaine)</span><input id="setHfPrice" type="number" value="${s.hfPrice}"></label>
    <label class="field"><span>… pour combien de repas</span><input id="setHfMeals" type="number" value="${s.hfMeals}"></label>
    <button class="btn block" data-act="savesettings">Enregistrer les réglages du foyer</button>
  </div>

  <h2>📲 Installer l’app</h2>
  <div class="card muted">
    <b>iPhone</b> : ouvrir dans Safari → bouton Partager → « Sur l’écran d’accueil ».<br>
    <b>Android</b> : ouvrir dans Chrome → menu ⋮ → « Installer l’application ».
  </div>
  <p class="muted" style="text-align:center;margin-top:20px">Popote ${esc(ui.version || '')} · ${RECIPES.length} recettes de base + ${Object.keys(state.ai || {}).length} recettes IA</p>`;
}

// ---------- Feuilles (modales) ----------
function openSheet(html) { $('#sheetBody').innerHTML = `<button class="close" data-act="close">✕</button>` + html; $('#sheet').classList.remove('hidden'); }
function closeSheet() { $('#sheet').classList.add('hidden'); $('#sheetBody').innerHTML = ''; }

function openRecipe(id, slotKey) {
  const r = getRecipe(id); if (!r) return;
  const [sdate, slot] = slotKey ? slotKey.split('|') : [null, 'd'];
  const f = sdate ? factorFor(slot, sdate) : factorFor('d', null);
  const lines = recipeIngredientLines(r, f, sdate);
  const cat = CATS[r.c] || {};
  openSheet(`
    <div class="hero">${esc(r.e)}</div>
    <h1>${esc(r.t)}</h1>
    <div class="muted">⏱ ${fmtMin(r.m)} · ${cat.e || ''} ${cat.n || ''}${r.ant ? ' · 🌴 Antillais' : ''}${r.imp ? ' · 📥 Importée' : r.ai ? ' · ✨ IA' : ''}${seasonInfo(r).badge ? ' · 🌱 de saison' : ''} · pour <b>${fmtPort(f)}</b>${sdate ? ` (${slot === 'l' ? 'midi' : 'dîner'})` : ''}</div>
    ${/^https?:\/\//i.test(r.src || '') ? `<div class="muted"><a href="${esc(r.src)}" target="_blank" rel="noopener noreferrer">🔗 Voir la recette d’origine</a></div>` : ''}
    ${slotKey ? `<button class="btn small secondary" data-pres="${esc(slotKey)}" style="margin-top:8px">👥 Qui mange à ce repas ?</button>` : ''}
    ${r.tip ? `<div class="tip">💡 ${esc(r.tip)}</div>` : ''}
    <h3>Ingrédients</h3>
    <ul class="ing">${lines.map((l) => `<li><span>${esc(l.name)}${repTag(l.key)}${l.note ? `<br><span class="muted">${esc(l.note)}</span>` : ''}</span><b>${esc(l.qty)}</b></li>`).join('')}</ul>
    <h3>Préparation</h3>
    <ol>${(r.s || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <div class="actions">
      <button class="btn secondary" data-act="fav" data-id="${esc(r.id)}">${state.favs[r.id] ? '★ Favori' : '☆ Ajouter aux favoris'}</button>
      ${slotKey ? `<button class="btn ghost" data-act="unslot" data-slot="${esc(slotKey)}">Retirer du planning</button>`
                : `<button class="btn" data-act="addto" data-id="${esc(r.id)}">📅 Planifier</button>`}
      ${r.ai ? `<button class="btn ghost full" data-act="delai" data-id="${esc(r.id)}">Supprimer cette recette</button>` : ''}
    </div>`);
}

// Présents à un repas précis (exception aux habitudes de la semaine)
const SIZES = [[0, 'Absent'], [0.5, 'Demi-portion'], [1, 'Portion habituelle'], [1.5, '1,5 × sa portion'], [2, '2 × sa portion']];
function openPresence(key) {
  const [date, slot] = key.split('|');
  const guests = guestsOf(slot, date);
  const guestRow = (f, label, sub) => `<div class="li"><span class="name">${label}<br><span class="muted">${sub}</span></span>
        <button class="btn small ghost" data-presg="-1" data-field="${f}" data-key="${esc(key)}" aria-label="${label} : un de moins">−</button><b>${guests[f]}</b><button class="btn small ghost" data-presg="1" data-field="${f}" data-key="${esc(key)}" aria-label="${label} : un de plus">+</button></div>`;
  openSheet(`<h1>👥 Qui mange ?</h1>
    <div class="muted">${slot === 'l' ? 'Midi' : 'Dîner'} du ${fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long' })} · <b>${fmtPort(factorFor(slot, date))}</b></div>
    <div class="card" style="margin-top:10px">
    ${settings().members.map((m, i) => { const v = memberMult(m, i, slot, date);
      return `<label class="li"><span class="name">${esc(m.n)}</span><select data-presm="${i}" data-key="${esc(key)}">${SIZES.map(([x, l]) => `<option value="${x}" ${x === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`; }).join('')}
    </div>
    <h3>De passage</h3>
    <div class="card">
      ${guestRow('g', 'Adultes invités', '1 portion chacun')}
      ${guestRow('k', 'Enfants invités', '½ portion chacun')}
      ${guests.g || guests.k ? `<button class="btn secondary block" style="margin-top:10px" data-act="guestcopy" data-key="${esc(key)}">📋 Reporter sur d’autres repas</button>` : ''}
    </div>
    <p class="muted">Valable pour ce repas seulement. Les quantités et la liste de courses suivent. Les habitudes de chaque semaine se règlent dans ⚙️ Réglages.</p>
    <div class="actions"><button class="btn" data-act="close">OK</button>${presOf(slot, date) ? `<button class="btn ghost" data-act="presreset" data-key="${esc(key)}">↺ Comme d’habitude</button>` : ''}</div>`);
}
// Reporter les invités d'un repas sur d'autres repas (les absences de la famille ne bougent pas)
function openGuestCopy(key) {
  const [date, slot] = key.split('|');
  const meals = Array.from({ length: 7 }, (_, i) => addDays(date, i)).flatMap((d) => [[d, 'l'], [d, 'd']]).filter(([d, sl]) => `${d}|${sl}` !== key);
  openSheet(`<h1>📋 Reporter les invités</h1>
    <div class="muted"><b>${guestText(slot, date)}</b> · coche les repas où ils sont là</div>
    <button class="btn small ghost" data-act="guestall" style="margin-top:8px">☑️ Tout cocher / décocher</button>
    <div class="card" style="margin-top:8px" id="guestMeals">
    ${meals.map(([d, sl]) => { const cur = guestText(sl, d); const r = getRecipe(state.plan[d]?.[sl]);
      return `<label class="li"><input type="checkbox" value="${d}|${sl}"><span class="name">${sl === 'l' ? '☀️ Midi' : '🌙 Dîner'} · ${fmtDate(d, { weekday: 'long', day: 'numeric', month: 'short' })}<br><span class="muted">${esc([r?.t, cur && `déjà ${cur}`].filter(Boolean).join(' · ') || 'rien de prévu')}</span></span></label>`; }).join('')}
    </div>
    <div class="actions"><button class="btn full" data-act="guestapply" data-key="${esc(key)}">Ajouter aux repas cochés</button>
      <button class="btn ghost full" data-act="guestremove" data-key="${esc(key)}">Retirer les invités des repas cochés</button></div>`);
}
function applyGuests(key, remove) {
  const targets = [...document.querySelectorAll('#guestMeals input:checked')].map((x) => x.value);
  if (!targets.length) { toast('Coche au moins un repas'); return; }
  const [date, slot] = key.split('|');
  const { g, k } = remove ? { g: 0, k: 0 } : guestsOf(slot, date);
  for (const t of targets) {
    const [d, sl] = t.split('|'); const v = { ...(presOf(sl, d) || {}) };
    delete v.g; delete v.k; if (g) v.g = g; if (k) v.k = k;
    commit({ t: 'pres', key: t, v: Object.keys(v).length ? v : null });
  }
  closeSheet(); toast(`${remove ? 'Invités retirés de' : 'Invités ajoutés à'} ${targets.length} repas ✔`);
}
function setPresence(key, field, value) {
  const [date, slot] = key.split('|');
  const v = { ...(presOf(slot, date) || {}) };
  if (field === 'g' || field === 'k') { if (value > 0) v[field] = value; else delete v[field]; }
  else { const m = settings().members[field]; if (memberDays(m)[slot][dayIdx(date)] === value) delete v[field]; else v[field] = value; }
  commit({ t: 'pres', key, v: Object.keys(v).length ? v : null });
  openPresence(key);
}

function openDayPicker(id) {
  const days = weekDays(ui.week);
  const s = settings();
  openSheet(`<h1>Planifier</h1><div class="muted">Semaine du ${fmtDate(ui.week, { day: 'numeric', month: 'long' })}</div>
    ${days.map((d, i) => `
      <button class="pick" data-place="${d}|d" data-id="${esc(id)}"><span class="em">🌙</span><span class="grow">${DAY_NAMES[i]} ${fmtDate(d)} · dîner ${s.dinnerTime}</span><span class="muted">${esc(getRecipe(state.plan[d]?.d)?.t || '')}</span></button>
      ${i < 5 ? `<button class="pick" data-place="${d}|l" data-id="${esc(id)}"><span class="em">☀️</span><span class="grow">${DAY_NAMES[i]} ${fmtDate(d)} · midi ${s.lunchTime}</span><span class="muted">${esc(getRecipe(state.plan[d]?.l)?.t || '')}</span></button>` : ''}`).join('')}`);
}

function openRecipePicker(slotKey) {
  const [d, slot] = slotKey.split('|');
  const we = isWeekend(d);
  const rank = (r) => slot === 'l' && we ? (r.long || r.ant ? 0 : 1) : slot === 'l' ? (r.ant && !r.long ? 0 : r.long ? 2 : 1) : (r.long ? 2 : 0);
  const sugg = suggestions(ui.week, 80).sort((a, b) => rank(a) - rank(b));
  openSheet(`<h1>${slot === 'd' ? 'Dîner' : 'Midi'} du ${fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h1>
    <input class="search" id="pickSearch" placeholder="🔍 Rechercher" style="margin:8px 0">
    <div id="pickList" data-slotkey="${esc(slotKey)}">${pickButtons(sugg, slotKey)}</div>`);
  openRecipePicker.base = sugg;
}
function pickButtons(rs, slotKey) {
  return rs.map((r) => `<button class="pick" data-place="${esc(slotKey)}" data-id="${esc(r.id)}"><span class="em">${esc(r.e)}</span><span class="grow">${esc(r.t)}<br><span class="muted">⏱ ${fmtMin(r.m)} · ${(CATS[r.c] || {}).e || ''}${r.ant ? ' 🌴' : ''}</span></span></button>`).join('');
}

// ---------- Actions ----------
function placeRecipe(slotKey, id) {
  const [date, slot] = slotKey.split('|');
  commit({ t: 'slot', date, slot, id });
}

function autofill() {
  const s = settings();
  const days = weekDays(ui.week);
  const filled = days.filter((d) => state.plan[d]?.d).length;
  let need = Math.max(0, s.autoDinners - filled);
  const bal = balance(ui.week).count;
  const cats = [];
  for (let i = bal.poisson; i < 2; i++) cats.push('poisson');
  for (let i = bal.vege; i < 1; i++) cats.push('vege');
  if (bal.boeuf < 1) cats.push('boeuf');
  if (bal.porc < 1) cats.push('porc');
  while (cats.length < need) cats.push(Math.random() < 0.6 ? 'volaille' : (Math.random() < 0.5 ? 'vege' : 'boeuf'));
  const chosenCats = shuffle(cats.slice(0, need));
  const used = new Set(weekPlanned(ui.week).map((x) => x.r.id));
  const recent = recentIds(ui.week);
  const emptyDays = days.filter((d) => !state.plan[d]?.d && factorFor('d', d) > 0);
  for (const c of chosenCats) {
    const day = emptyDays.shift(); if (!day) break;
    const pool = allRecipes().filter((r) => r.c === c && !used.has(r.id) && r.m <= 30 && seasonInfo(r, monthOf(day)).off === 0);
    const fresh = pool.filter((r) => !recent.has(r.id));
    const cand = (fresh.length ? fresh : pool);
    const useStock = stockAppliesTo(ui.week);
    const ranked = useStock ? cand.slice().sort((a, b) => stockScore(b) - stockScore(a)).slice(0, Math.max(3, cand.filter((r) => stockScore(r) >= 2).length)) : cand;
    const weighted = ranked.flatMap((r) => state.favs[r.id] ? [r, r] : [r]);
    const r = weighted[Math.floor(Math.random() * weighted.length)];
    if (!r) continue;
    used.add(r.id);
    commit({ t: 'slot', date: day, slot: 'd', id: r.id });
  }
  if (s.weekendLunch) {
    days.slice(5).forEach((day, i) => {
      if (state.plan[day]?.l || !factorFor('l', day)) return;
      const pool = allRecipes().filter((r) => r.long && !used.has(r.id) && (i === 0 ? r.ant : true));
      const fresh = pool.filter((r) => !recent.has(r.id));
      const cand = fresh.length ? fresh : pool;
      const r = cand[Math.floor(Math.random() * cand.length)];
      if (r) { used.add(r.id); commit({ t: 'slot', date: day, slot: 'l', id: r.id }); }
    });
  }
  toast('🪄 Semaine proposée. Ajuste par glisser-déposer');
}

function eventDescription(r, slot, date) {
  const f = factorFor(slot, date);
  const lines = recipeIngredientLines(r, f, date);
  return `${r.e} ${r.t}\n⏱ ${r.m} min · ${f.toLocaleString('fr-FR')} portions\n${presOf(slot, date) && absentNames(slot, date).length ? `Absent(s) : ${absentNames(slot, date).join(', ')}\n` : ''}${guestText(slot, date) ? `Invités : ${guestText(slot, date)}\n` : ''}${r.src ? `Source : ${r.src}\n` : ''}\n` +
    `INGRÉDIENTS\n${lines.map((l) => `• ${l.name}${l.qty ? ' : ' + l.qty : ''}${l.note ? ' (' + l.note + ')' : ''}`).join('\n')}\n\n` +
    `PRÉPARATION\n${(r.s || []).map((x, i) => `${i + 1}. ${x}`).join('\n')}` +
    (r.tip ? `\n\n💡 ${r.tip}` : '') + `\n\n🍲 Popote : ${location.origin}${location.pathname}`;
}

async function validateWeek() {
  if (!cfg.url) { toast('Configure d’abord la synchronisation dans Réglages ⚙️'); return; }
  const s = settings();
  const planned = weekPlanned(ui.week).filter((x) => factorFor(x.slot, x.date) > 0);
  if (!confirm(`Envoyer ${planned.length} invitation(s) Google Agenda pour la semaine du ${fmtDate(ui.week, { day: 'numeric', month: 'long' })} ?`)) return;
  const items = planned.map(({ date, slot, r }) => ({
    key: `${date}|${slot}`,
    title: `${r.e} ${slot === 'd' ? 'Dîner' : 'Midi'} : ${r.t}`,
    start: `${date}T${slot === 'd' ? s.dinnerTime : s.lunchTime}`,
    minutes: Math.min(240, Math.max(30, r.m)),
    description: eventDescription(r, slot, date),
  }));
  const btn = $('[data-act="validate"]'); if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Envoi…'; }
  try {
    await flush();
    const j = await api('validate', { week: ui.week, items, hash: weekHash(ui.week) });
    adoptServer(j.state);
    toast(`📨 Agendas à jour : ${j.created} créé(s), ${j.updated} modifié(s), ${j.deleted} supprimé(s)`, 4000);
  } catch (e) { toast('❌ ' + e.message, 5000); render(); }
}

function catalogText() {
  return Object.entries(CATALOG).map(([k, c]) => `${k}=${c.n}${c.pl ? ' (placard)' : ` [${c.u}, ${c.r}, pk ${c.pk}, ${c.pp}€${isRep(k) ? ', Marque Repère' : ''}${c.s ? ', saison ' + c.s.join('/') : ''}]`}`).join('\n');
}

// Image -> JPEG réduit (base64) ; PDF tel quel
async function fileToPart(file) {
  const b64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  if (file.type === 'application/pdf') return { kind: 'pdf', media: 'application/pdf', data: await b64(file) };
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  return { kind: 'image', media: 'image/jpeg', data: await b64(blob) };
}

function busy(msg) { openSheet(`<div style="text-align:center;padding:30px 0"><div class="spinner" style="width:28px;height:28px"></div><p>${esc(msg)}</p></div>`); }

async function findRecipe(title, slotKey) {
  if (!cfg.url) { toast('Configure d’abord la synchronisation ⚙️'); return; }
  busy(`Recherche de « ${title} »… (≈ 30 s)`);
  try {
    const j = await api('find', { title, catalog: catalogText() });
    adoptServer(j.state);
    if (slotKey) placeRecipe(slotKey, j.ids[0]);
    openRecipe(j.ids[0], slotKey || undefined);
    toast(slotKey ? '✨ Recette ajoutée au planning' : '✨ Recette ajoutée à vos recettes');
  } catch (e) { closeSheet(); toast('❌ ' + e.message, 6000); }
}

// Un lien seul (ou un court message contenant un lien) → lecture de la page ; sinon texte de recette
function importTyped(text) {
  const t = String(text || '').trim(); if (!t) return;
  const url = findUrl(t);
  if (url && t.length - url.length < 200) importRecipe([], '', url); else importRecipe([], t);
}

async function importRecipe(files, text, url) {
  if (!cfg.url) { toast('Configure d’abord la synchronisation ⚙️'); return; }
  busy('Lecture de la recette… (≈ 30 à 60 s)');
  try {
    const parts = [];
    for (const f of files || []) parts.push(await fileToPart(f));
    const j = await api('import', { parts, text: text || '', url: url || '', catalog: catalogText() });
    adoptServer(j.state); closeSheet();
    ui.tab = 'recipes'; ui.filter = 'ai'; ui.q = ''; ui.importText = ''; render();
    if (j.ids?.length === 1) openRecipe(j.ids[0]);
    toast(`📥 ${j.added} recette(s) importée(s)`);
  } catch (e) { closeSheet(); toast('❌ ' + e.message, 6000); }
}

async function scanReceipt(file) {
  if (!cfg.url) { toast('Configure d’abord la synchronisation ⚙️'); return; }
  busy('Lecture du ticket… (≈ 30 à 60 s)');
  try {
    const part = await fileToPart(file);
    const j = await api('receipt', { parts: [part], catalog: catalogText() });
    adoptServer(j.state);
    openSheet(`<h1>🧾 Ticket du ${esc(j.date || '?')}</h1>
      <div class="muted">Total ${euro(j.total || 0)} · ${j.lines.length} lignes · <b>${j.matched}</b> prix appris</div>
      <ul class="ing">${j.lines.map((l) => `<li><span>${esc(l.label)}${l.k && CATALOG[l.k] ? `<br><span class="muted">→ ${esc(CATALOG[l.k].n)}${l.repere ? ' · Repère' : ''}</span>` : ''}</span><b>${euro(l.total || 0)}</b></li>`).join('')}</ul>`);
  } catch (e) { closeSheet(); toast('❌ ' + e.message, 6000); }
}

async function generateAI() {
  if (!cfg.url) { toast('Configure d’abord la synchronisation dans Réglages ⚙️'); return; }
  const prompt = $('#aiPrompt')?.value.trim() || '';
  const btn = $('#genBtn'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> L’IA cuisine… (≈ 30 s)';
  try {
    const catalog = catalogText();
    const stock = Object.entries(stockItems()).map(([k, v]) => `${(CATALOG[k] || v).n} : ${CATALOG[k]?.pl ? 'oui' : fmtQty(v.q, (CATALOG[k] || v).u, (CATALOG[k] || {}).unitName)}`).join('\n');
    const j = await api('generate', { prompt, stock, mode: ui.aiMode || 'soir', month: new Date().getMonth() + 1, count: 3, avoid: allRecipes().map((r) => r.t), catalog });
    adoptServer(j.state);
    ui.filter = 'ai'; render();
    toast(`✨ ${j.added} nouvelle(s) recette(s) ajoutée(s)`);
  } catch (e) { toast('❌ ' + e.message, 6000); btn.disabled = false; btn.textContent = '✨ Proposer 3 recettes'; }
}

async function shareText(text, title) {
  if (navigator.share) { try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('📋 Copié !'); } catch { prompt('Copie ce texte :', text); }
}

function readMembersForm() {
  const s = settings();
  const members = s.members.map((m) => ({ ...m }));
  document.querySelectorAll('#members [data-m]').forEach((el) => {
    const m = members[+el.dataset.m]; const f = el.dataset.f;
    m[f] = f === 'c' ? Number(el.value) : el.value;
  });
  return members;
}
// Tout le formulaire d'un coup, pour ne rien perdre quand on touche un jour
function readSettingsForm() {
  return { ...settings(), members: readMembersForm(), dinnerTime: $('#setDinner').value || '19:30', lunchTime: $('#setLunch').value || '11:00',
    autoDinners: Math.min(7, Math.max(1, +$('#setAuto').value || 5)), weekendLunch: $('#setWeLunch').checked, hfPrice: +$('#setHfPrice').value || 100, hfMeals: +$('#setHfMeals').value || 5 };
}

document.addEventListener('click', async (e) => {
  if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
  const t = e.target;
  const tab = t.closest('[data-tab]');
  if (tab) { ui.tab = tab.dataset.tab; closeSheet(); render(); window.scrollTo(0, 0); return; }

  const place = t.closest('[data-place]');
  if (place) { placeRecipe(place.dataset.place, place.dataset.id); closeSheet(); toast('Ajouté au planning ✔'); return; }

  const wk = t.closest('[data-wk]');
  if (wk) {
    const [i, sl, k] = wk.dataset.wk.split('|'); const v = readSettingsForm(); const m = v.members[+i];
    const days = { l: [...memberDays(m).l], d: [...memberDays(m).d] }; days[sl][+k] = days[sl][+k] ? 0 : 1; m.days = days;
    commit({ t: 'settings', v }); return;
  }
  const pres = t.closest('[data-pres]');
  if (pres) { openPresence(pres.dataset.pres); return; }
  const pg = t.closest('[data-presg]');
  if (pg) { const [date, slot] = pg.dataset.key.split('|'); const f = pg.dataset.field; setPresence(pg.dataset.key, f, Math.max(0, guestsOf(slot, date)[f] + Number(pg.dataset.presg))); return; }

  const sstep = t.closest('[data-stockstep]');
  if (sstep) { const k = sstep.dataset.stockstep; const c = CATALOG[k] || { u: stockItems()[k]?.u || 'pc' }; const cur = stockItems()[k]?.q || 0;
    commit({ t: 'stock', key: k, q: Math.max(0, cur + stepFor(c) * Number(sstep.dataset.dir)), at: new Date().toISOString() }); return; }
  const sdel = t.closest('[data-stockdel]');
  if (sdel) { commit({ t: 'stock', key: sdel.dataset.stockdel, q: 0, at: new Date().toISOString() }); return; }
  const aim = t.closest('[data-aimode]');
  if (aim) { ui.aiPrompt = $('#aiPrompt')?.value || ''; ui.aiMode = aim.dataset.aimode; render(); return; }
  const filter = t.closest('[data-filter]');
  if (filter) { ui.filter = filter.dataset.filter; render(); return; }

  const delx = t.closest('[data-delextra]');
  if (delx) { e.preventDefault(); commit({ t: 'extradel', week: ui.week, id: delx.dataset.delextra }); return; }

  const act = t.closest('[data-act]')?.dataset.act;
  const el = t.closest('[data-act]');
  if (act) {
    switch (act) {
      case 'close': closeSheet(); return;
      case 'sync': flush(); return;
      case 'prevweek': ui.week = addDays(ui.week, -7); render(); return;
      case 'nextweek': ui.week = addDays(ui.week, 7); render(); return;
      case 'reshuffle': ui.seed = Math.floor(Math.random() * 1e5); render(); return;
      case 'autofill': autofill(); return;
      case 'togglelunch': ui.showLunch = !ui.showLunch; LS.set('popote_lunch', ui.showLunch); render(); return;
      case 'golist': ui.tab = 'list'; render(); window.scrollTo(0, 0); return;
      case 'clearweek':
        if (confirm('Vider tous les repas de cette semaine ?')) weekPlanned(ui.week).forEach((x) => commit({ t: 'slot', date: x.date, slot: x.slot, id: null }));
        return;
      case 'validate': validateWeek(); return;
      case 'generate': ui.aiPrompt = $('#aiPrompt')?.value || ''; generateAI(); return;
      case 'fav': { const id = el.dataset.id; commit({ t: 'fav', id, v: !state.favs[id] }); openRecipe(id); return; }
      case 'addto': openDayPicker(el.dataset.id); return;
      case 'unslot': { const [date, slot] = el.dataset.slot.split('|'); commit({ t: 'slot', date, slot, id: null }); closeSheet(); return; }
      case 'delai':
        if (confirm('Supprimer cette recette ?')) { commit({ t: 'aidel', id: el.dataset.id }); closeSheet(); }
        return;
      case 'addextra': {
        const inp = $('#extraInput'); const n = inp.value.trim(); if (!n) return;
        commit({ t: 'extra', week: ui.week, item: { id: Math.random().toString(36).slice(2, 9), n } }); return;
      }
      case 'sharelist': shareText(listText(ui.week), 'Liste de courses'); return;
      case 'uncheckall': Object.keys(state.checked?.[ui.week] || {}).forEach((key) => commit({ t: 'check', week: ui.week, key, v: false })); return;
      case 'savecfg': {
        cfg = { url: $('#cfgUrl').value.trim(), code: $('#cfgCode').value.trim() }; LS.set('popote_cfg', cfg);
        try { const j = await api('ping'); ui.aiOk = j.ai; toast(`✅ Connecté (agenda de ${j.owner})${j.ai ? ' · IA active' : ' · IA non configurée'}`, 4000); await flush(); }
        catch (err) { toast('❌ ' + err.message, 5000); }
        render(); return;
      }
      case 'sharesetup': shareText(el.dataset.link, 'Installer Popote'); return;
      case 'pastesetup': {
        const typed = $('#setupInput')?.value;
        if (typed) { applySetup(typed); return; }
        try { applySetup(await navigator.clipboard.readText()); } catch { toast('Colle le lien dans le champ en dessous', 4000); }
        return;
      }
      case 'savekey': {
        const key = $('#aiKey').value.trim(); if (!key) return;
        try { await api('setkey', { key }); ui.aiOk = true; toast('✅ Clé IA enregistrée dans ton script Google'); render(); } catch (err) { toast('❌ ' + err.message, 5000); }
        return;
      }
      case 'stockreset': if (confirm('Vider tout l’inventaire ?')) commit({ t: 'stockreset', at: new Date().toISOString() }); return;
      case 'stockplan': ui.tab = 'plan'; if (stockAt()) ui.week = mondayOf(new Date(stockAt())); render(); window.scrollTo(0, 0); return;
      case 'stockai': ui.tab = 'recipes'; ui.aiMode = 'frigo'; render(); window.scrollTo(0, 0); return;
      case 'importtext': ui.importText = $('#importText').value; importTyped(ui.importText); return;
      case 'pasteimport':
        try { ui.importText = await navigator.clipboard.readText(); $('#importText').value = ui.importText; } catch { toast('Colle le lien dans le champ', 4000); }
        return;
      case 'importshared': closeSheet(); importTyped(ui.importText); return;
      case 'findai': findRecipe(el.dataset.q, el.dataset.slot); return;
      case 'guestcopy': openGuestCopy(el.dataset.key); return;
      case 'guestall': { const b = [...document.querySelectorAll('#guestMeals input')]; const on = b.some((x) => !x.checked); b.forEach((x) => { x.checked = on; }); return; }
      case 'guestapply': applyGuests(el.dataset.key, false); return;
      case 'guestremove': applyGuests(el.dataset.key, true); return;
      case 'presreset': commit({ t: 'pres', key: el.dataset.key, v: null }); openPresence(el.dataset.key); return;
      case 'addmember': { const v = readSettingsForm(); v.members.push({ n: 'Nouvelle personne', c: 1, lunch: false }); commit({ t: 'settings', v }); return; }
      case 'delmember': { const v = readSettingsForm(); v.members.pop(); commit({ t: 'settings', v }); return; }
      case 'savesettings': {
        commit({ t: 'settings', v: readSettingsForm() });
        toast('Réglages enregistrés ✔'); return;
      }
    }
    return;
  }

  const pick = t.closest('[data-pick]');
  if (pick && !t.closest('[data-open]')) { openRecipePicker(pick.dataset.pick); return; }
  const open = t.closest('[data-open]');
  if (open) { openRecipe(open.dataset.open, open.dataset.slot); return; }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'receiptInput' && e.target.files[0]) { scanReceipt(e.target.files[0]); e.target.value = ''; return; }
  if (e.target.id === 'stockPhoto' && e.target.files.length) { stockPhoto(e.target.files); e.target.value = ''; return; }
  if (e.target.id === 'stockAdd') {
    const name = e.target.value.trim(); const k = Object.keys(CATALOG).find((x) => CATALOG[x].n === name);
    if (k) { const c = CATALOG[k]; commit({ t: 'stock', key: k, q: c.pl ? 1 : (c.u === 'pc' ? 1 : stepFor(c)), at: new Date().toISOString() }); }
    else if (name) { commit({ t: 'stock', key: 'x:' + name.toLowerCase(), q: 1, info: { n: name, u: 'pc', r: 'au' }, at: new Date().toISOString() }); }
    return;
  }
  if (e.target.id === 'importInput' && e.target.files.length) { importRecipe([...e.target.files]); e.target.value = ''; return; }
  if (e.target.dataset.presm) { setPresence(e.target.dataset.key, Number(e.target.dataset.presm), Number(e.target.value)); return; }
  const c = e.target.closest('[data-check]');
  if (c) commit({ t: 'check', week: ui.week, key: c.dataset.check, v: c.checked });
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') { ui.q = e.target.value; const pos = e.target.selectionStart; render(); const s = $('#search'); s.focus(); s.setSelectionRange(pos, pos); }
  if (e.target.id === 'pickSearch') {
    const q = e.target.value.trim(); const list = $('#pickList'); const slotKey = list.dataset.slotkey;
    list.innerHTML = pickButtons(q ? searchRecipes(allRecipes(), q) : openRecipePicker.base, slotKey) + (q.length >= 3 ? askAI(q, slotKey) : '');
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'extraInput') $('[data-act="addextra"]').click(); });
document.addEventListener('paste', (e) => { if (e.target.id === 'setupInput') setTimeout(() => applySetup(e.target.value), 50); });

// ---------- Glisser-déposer (souris + tactile) ----------
let drag = null, suppressClick = false;

function startDrag() {
  const d = drag; d.active = true; dragging = true;
  document.body.classList.add('dragging');
  navigator.vibrate?.(15);
  const card = d.src.classList.contains('rc') ? d.src : d.src.closest('.rc') || d.src;
  d.ghost = card.cloneNode(true); d.ghost.classList.add('dragghost'); d.ghost.removeAttribute('style');
  d.ghost.style.background = '#fff';
  document.body.appendChild(d.ghost);
  card.classList.add('lifting'); d.card = card;
  if (d.from) { d.trash = document.createElement('div'); d.trash.className = 'trash'; d.trash.dataset.drop = 'trash'; d.trash.textContent = '🗑 Retirer'; document.body.appendChild(d.trash); }
  moveDrag(d.x, d.y);
}
function moveDrag(x, y) {
  const d = drag; d.x = x; d.y = y;
  if (!d.active) return;
  d.ghost.style.left = x + 'px'; d.ghost.style.top = y + 'px';
  const target = document.elementFromPoint(x, y)?.closest('[data-drop]');
  if (d.over !== target) { d.over?.classList.remove('over'); target?.classList.add('over'); d.over = target; }
  // défilement automatique près des bords
  const edge = 70;
  if (y < edge) window.scrollBy(0, -12); else if (y > innerHeight - edge - 60) window.scrollBy(0, 12);
}
function endDrag(drop) {
  const d = drag; drag = null; clearTimeout(d.timer);
  if (!d.active) return;
  d.ghost.remove(); d.trash?.remove(); d.card?.classList.remove('lifting'); d.over?.classList.remove('over');
  document.body.classList.remove('dragging');
  dragging = false;
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
  const target = drop && d.over;
  if (target) {
    const to = target.dataset.drop;
    if (to === 'trash') { const [date, slot] = d.from.split('|'); commit({ t: 'slot', date, slot, id: null }); }
    else if (to !== d.from) {
      const [date, slot] = to.split('|');
      const existing = state.plan[date]?.[slot];
      commit({ t: 'slot', date, slot, id: d.id });
      if (d.from) { const [fd, fs] = d.from.split('|'); commit({ t: 'slot', date: fd, slot: fs, id: existing || null }); }
    }
  }
  if (pendingRender) { pendingRender = false; }
  render();
}

document.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  const src = e.target.closest('[data-drag]'); if (!src || ui.tab !== 'plan') return;
  drag = { src, id: src.dataset.drag, from: src.dataset.from || null, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, touch: e.pointerType !== 'mouse', active: false };
  if (drag.touch) drag.timer = setTimeout(() => drag && !drag.active && startDrag(), 260);
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dist = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy);
  if (!drag.active) {
    if (drag.touch) { if (dist > 10) { clearTimeout(drag.timer); drag = null; } return; }
    if (dist > 6) { drag.x = e.clientX; drag.y = e.clientY; startDrag(); }
    return;
  }
  moveDrag(e.clientX, e.clientY);
});
document.addEventListener('pointerup', () => drag && endDrag(true));
document.addEventListener('pointercancel', () => drag && endDrag(false));
// empêcher le défilement pendant un glisser tactile
document.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-drag]')) e.preventDefault(); });

// ---------- Mises à jour de l'app ----------
function setupUpdates() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.version) { ui.version = e.data.version; if (ui.tab === 'settings') render(); } });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    navigator.serviceWorker.controller?.postMessage('version');
    const offer = (w) => {
      const b = $('#update'); b.classList.remove('hidden');
      b.onclick = () => { b.textContent = 'Mise à jour…'; w.postMessage('skipWaiting'); };
    };
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
    // vérifier les nouvelles versions à chaque retour dans l'app et toutes les heures
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    setInterval(() => reg.update().catch(() => {}), 3600e3);
  }).catch(() => {});
}

// ---------- Démarrage ----------
(function init() {
  // Lien d'installation : #setup=base64(json)
  const m = location.hash.match(/#setup=(.+)$/);
  if (m) {
    try { cfg = JSON.parse(decodeURIComponent(escape(atob(m[1])))); LS.set('popote_cfg', cfg); toast('✅ Popote configurée !'); } catch { toast('Lien d’installation invalide'); }
    history.replaceState(null, '', location.pathname);
  }
  // Lien partagé depuis une autre app (Android : Partager → Popote)
  const sp = new URLSearchParams(location.search);
  const shared = ['s_title', 's_text', 's_url'].map((k) => sp.get(k)).filter(Boolean).join('\n');
  if (shared) {
    history.replaceState(null, '', location.pathname);
    ui.tab = 'recipes'; ui.importText = findUrl(shared) || shared;
    openSheet(`<h1>📥 Importer cette recette ?</h1><p class="muted" style="word-break:break-word">${esc(ui.importText.slice(0, 300))}</p><button class="btn block" data-act="importshared">Importer dans Popote</button>`);
  }
  render();
  setSync(cfg.url ? 'busy' : '');
  flush();
  setInterval(() => { if (!document.hidden && !dragging) flush(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flush(); });
  setupUpdates();
})();
