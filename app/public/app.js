/* Trainingskarten — Karten zu Einheiten zusammenstellen */

/* ---------------------------------------------------------------- Konstanten */

/*
 * Abschnitte, Schwerpunkte, Material und Abkürzungen kommen aus dem
 * Sportprofil des Servers (GET /api/profil, Datei profil.json). Bis es
 * geladen ist, sind die Listen leer; init() lädt es vor dem ersten Zeichnen.
 */
let PROFIL = { name: 'Trainingskarten', symbol: '🏋️', vorlagen: { einzahl: 'Vorlage', mehrzahl: 'Vorlagen' } }
let CATEGORIES = []      // [{ key, label }] in Trainingsreihenfolge
let CATEGORY_LABEL = {}
let FOCUS = {}           // key → label
let EQUIPMENT = {}       // key → label
let GLOSSARY = []        // [[kurz, lang]]

function applyProfil(p) {
  PROFIL = p
  CATEGORIES = p.abschnitte.map(({ key, label }) => ({ key, label }))
  CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]))
  FOCUS = Object.fromEntries(p.schwerpunkte.map((e) => [e.key, e.label]))
  EQUIPMENT = Object.fromEntries(p.material.map((e) => [e.key, e.label]))
  GLOSSARY = p.abkuerzungen.map((a) => [a.kurz, a.lang])
  document.title = p.name

  // Die Farben je Abschnitt liefert der Server als /profil.css — ein
  // eingefügtes <style> ließe die Content-Security-Policy nicht zu.

  // Gespeicherte Einstellungen, die dieses Profil nicht kennt, verwerfen
  if (state.focus && !FOCUS[state.focus]) state.focus = null
  if (state.libraryCategory && !CATEGORY_LABEL[state.libraryCategory]) state.libraryCategory = null
  state.builder.slots = emptySlots()
}

/* Logbuch: Beschriftungen für die Einträge, die der Server liefert. */
const LOG_OBJEKT = { karte: 'Karte', training: 'Training', zugang: 'Zugang' }
const LOG_AKTION = {
  angelegt: ['＋', 'angelegt'],
  geaendert: ['✏️', 'geändert'],
  geloescht: ['🗑', 'gelöscht'],
  archiviert: ['📦', 'archiviert'],
  wiederhergestellt: ['↩', 'wiederhergestellt'],
  durchgefuehrt: ['✅', 'durchgeführt'],
}
const LOG_FILTER = [['', 'Alles'], ['karte', 'Karten'], ['training', 'Trainings'], ['zugang', 'Zugang']]

const DRAFT_KEY = 'tk.draft'
const FOCUS_KEY = 'tk.focus'
const LIB_CAT_KEY = 'tk.libcat'
const VIEW_KEY = 'tk.view'
const THEME_KEY = 'tk.theme'
// Frühere Fassungen speicherten unter „kgt.“ — einmalig übernehmen.
const ALTER_PRAEFIX = 'kgt.'

const THEMES = { dark: 'Dunkel', light: 'Hell', auto: 'Wie das Gerät' }

/* ---------------------------------------------------------------- Zustand */

const emptySlots = () =>
  Object.fromEntries(CATEGORIES.map((c) => [c.key, { cardId: null, locked: false, skipped: [] }]))

const state = {
  ready: false,
  authed: false,
  view: 'trainings',   // Startseite; ein zuletzt genutzter Reiter überschreibt das
  cards: [],
  trainings: [],
  usage: {},
  images: [],
  focus: null,
  libraryCategory: null,
  libraryQuery: '',
  trainingQuery: '',
  builder: { trainingId: null, name: '', slots: emptySlots() },
  sheet: null,
  run: null,
  photoIndex: 0,
  theme: 'dark',
  log: { objekt: null, eintraege: [], weitere: false, gesamt: 0, tage: 60, laden: false, fehler: null },
  message: null,
  lockout: null,   // { bis: Zeitstempel, quelle: 'app' | 'server' }
}

/**
 * Setzt das Thema am <html>-Element; das Stylesheet hängt daran.
 * Wird ganz früh aufgerufen, damit möglichst nichts umspringt.
 */
function applyTheme() {
  document.documentElement.dataset.theme = state.theme
  const hell = state.theme === 'light'
    || (state.theme === 'auto' && matchMedia('(prefers-color-scheme: light)').matches)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', hell ? '#f4f6f9' : '#12141a')
}

const cardById = (id) => state.cards.find((c) => c.id === id) || null
const imageUrl = (name) => `/api/images/${encodeURIComponent(name)}`

/* ---------------------------------------------------------------- Hilfsmittel */

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

function relativeDate(iso) {
  if (!iso) return null
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
  if (days <= 0) return 'heute'
  if (days === 1) return 'gestern'
  if (days < 7) return `vor ${days} Tagen`
  if (days < 14) return 'vor 1 Woche'
  if (days < 60) return `vor ${Math.floor(days / 7)} Wochen`
  return `vor ${Math.floor(days / 30)} Monaten`
}

function clock(seconds) {
  const m = Math.floor(Math.abs(seconds) / 60)
  const s = Math.abs(seconds) % 60
  return `${seconds < 0 ? '-' : ''}${m}:${String(s).padStart(2, '0')}`
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const isJson = (res.headers.get('content-type') || '').includes('json')
  const data = isJson ? await res.json() : await res.text()
  // 401 heißt überall „Sitzung abgelaufen“ — nur beim Anmelden selbst heißt es
  // „Passwort falsch“, dann muss die Meldung des Servers durchkommen.
  if (res.status === 401 && path !== '/login') {
    state.authed = false
    render()
    throw new Error('Sitzung abgelaufen — bitte neu anmelden.')
  }
  // Der Webserver antwortet bei einer fail2ban-Sperre mit 403 und einer
  // HTML-Seite. Ohne Sonderbehandlung stünde in der App nur „Fehler 403".
  if (res.status === 403) {
    setzeSperre('server', 30 * 60)
    throw Object.assign(new Error('Zugang vorübergehend gesperrt.'), { gesperrt: true })
  }
  if (res.status === 429 || (data && data.gesperrt)) {
    setzeSperre('app', Number(data && data.retryAfter) || 15 * 60)
    throw Object.assign(new Error((data && data.error) || 'Zu viele Fehlversuche.'), { gesperrt: true })
  }
  // Der Antwortkörper hängt am Fehler: Bei 409 stehen dort z. B. die Trainings,
  // in denen eine zu löschende Karte noch steckt.
  if (!res.ok) {
    throw Object.assign(new Error((data && data.error) || `Fehler ${res.status}`),
      { daten: data, status: res.status })
  }
  return data
}

/* ---------------------------------------------------------------- Anmeldesperre */

let sperrTakt = null

function setzeSperre(quelle, sekunden) {
  state.lockout = { bis: Date.now() + sekunden * 1000, quelle }
  state.authed = false
  state.message = null
  if (!sperrTakt) {
    // Sekündlich neu zeichnen, damit die Restzeit läuft und das Feld
    // von selbst wieder erscheint.
    sperrTakt = setInterval(() => {
      if (!state.lockout) return
      if (state.lockout.bis <= Date.now()) {
        state.lockout = null
        clearInterval(sperrTakt)
        sperrTakt = null
      }
      render()
    }, 1000)
  }
}

const sperreAktiv = () => state.lockout && state.lockout.bis > Date.now()

/**
 * Fragt beim Server nach, ob die Sperre noch besteht. Nur so lässt sich eine
 * abgelaufene von einer laufenden unterscheiden — /api/me ist nicht gesperrt
 * und würde immer antworten.
 */
async function pruefeSperre({ danachAnmelden = false } = {}) {
  try {
    const stand = await api('/login-status')
    if (stand.gesperrt) {
      setzeSperre('app', stand.retryAfter || 60)
      render()
      return true
    }
    state.lockout = null
    state.message = null
    if (danachAnmelden) {
      const me = await api('/me')
      state.authed = !!me.authenticated
      if (state.authed) await loadData()
    }
    render()
    return false
  } catch {
    // 403 oder 429 haben die Sperre bereits gesetzt
    render()
    return true
  }
}

function restzeit() {
  const s = Math.max(0, Math.ceil((state.lockout.bis - Date.now()) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function toast(text) {
  state.message = text
  render()
  setTimeout(() => {
    if (state.message === text) {
      state.message = null
      render()
    }
  }, 2600)
}

/* ---------------------------------------------------------------- Entwurf sichern */

/*
 * Gespeichert werden nur Einstellungen (Schwerpunkt, Kategorie-Filter) —
 * ausdrücklich NICHT die Zusammenstellung selbst. Der Reiter „Zusammenstellen“
 * soll immer leer beginnen, damit man frisch würfelt oder selbst wählt.
 * Innerhalb einer Sitzung bleibt die Zusammenstellung natürlich erhalten,
 * auch beim Wechsel zwischen den Reitern.
 */
function savePrefs() {
  try {
    localStorage.setItem(FOCUS_KEY, state.focus || '')
    localStorage.setItem(VIEW_KEY, state.view)
    localStorage.setItem(THEME_KEY, state.theme)
  } catch { /* privater Modus o. ä. — nicht schlimm */ }
}

function loadPrefs() {
  try {
    localStorage.removeItem(DRAFT_KEY) // Altlast früherer Fassungen aufräumen
    localStorage.removeItem(ALTER_PRAEFIX + 'draft')
    for (const schluessel of [FOCUS_KEY, LIB_CAT_KEY, VIEW_KEY, THEME_KEY]) {
      const alt = ALTER_PRAEFIX + schluessel.slice(schluessel.indexOf('.') + 1)
      const wert = localStorage.getItem(alt)
      if (wert !== null && localStorage.getItem(schluessel) === null) localStorage.setItem(schluessel, wert)
      localStorage.removeItem(alt)
    }
    state.focus = localStorage.getItem(FOCUS_KEY) || null
    state.libraryCategory = localStorage.getItem(LIB_CAT_KEY) || null
    const reiter = localStorage.getItem(VIEW_KEY)
    if (['trainings', 'library', 'builder', 'info'].includes(reiter)) state.view = reiter
    const thema = localStorage.getItem(THEME_KEY)
    if (THEMES[thema]) state.theme = thema
  } catch { /* Einstellungen sind entbehrlich */ }
}

/* ---------------------------------------------------------------- Auswahl-Logik */

function poolFor(category, focus) {
  const all = state.cards.filter((c) => c.category === category && !c.archived)
  if (!focus) return all
  const matching = all.filter((c) => (c.focus || []).includes(focus))
  return matching.length ? matching : all
}

/** Zieht aus einem Kartenstapel, bevorzugt die, die am längsten nicht dran war. */
function pickFrom(pool, exceptId) {
  if (!pool.length) return null
  const candidates = pool.length > 1 ? pool.filter((c) => c.id !== exceptId) : pool
  const sorted = [...candidates].sort((a, b) => (state.usage[a.id] || '').localeCompare(state.usage[b.id] || ''))
  const window = sorted.slice(0, Math.max(3, Math.ceil(sorted.length / 2)))
  return window[Math.floor(Math.random() * window.length)]
}

function pickCard(category, exceptId) {
  return pickFrom(poolFor(category, state.focus), exceptId)
}

/** Für die Suche: Groß-/Kleinschreibung und Randleerzeichen egal. */
const normQuery = (value) => String(value ?? '').trim().toLocaleLowerCase('de')

const hasFocus = (card, focus) => !!card && (card.focus || []).includes(focus)

/**
 * Setzt einen Schwerpunkt sofort im Training um: Slots, deren Karte nicht zum
 * Schwerpunkt passt, bekommen eine passende. Gesperrte Slots bleiben unberührt,
 * ebenso Kategorien, für die es zu diesem Schwerpunkt gar keine Karte gibt
 * (z. B. ein Schwerpunkt ohne passende Cooldown-Karte — da wäre ein Tausch reine Willkür).
 */
function applyFocus(focus) {
  let changed = 0
  for (const cat of CATEGORIES) {
    const slot = state.builder.slots[cat.key]
    if (slot.locked && slot.cardId) continue

    const matching = state.cards.filter((c) => c.category === cat.key && !c.archived && hasFocus(c, focus))
    if (!matching.length) continue
    if (hasFocus(cardById(slot.cardId), focus)) continue

    const pick = pickFrom(matching, slot.cardId)
    if (!pick) continue
    state.builder.slots[cat.key] = { cardId: pick.id, locked: false, skipped: [] }
    changed += 1
  }
  return changed
}

function rollSlots() {
  for (const cat of CATEGORIES) {
    const slot = state.builder.slots[cat.key]
    if (slot.locked && slot.cardId) continue
    const pick = pickCard(cat.key, slot.cardId)
    state.builder.slots[cat.key] = { cardId: pick ? pick.id : null, locked: false, skipped: [] }
  }
  savePrefs()
}

function activeItems(card, skipped) {
  return (card.items || []).filter((_, idx) => !skipped.includes(idx))
}

function builderSummary() {
  let minutes = 0
  const gear = new Set()
  let filled = 0
  for (const cat of CATEGORIES) {
    const slot = state.builder.slots[cat.key]
    const card = slot.cardId ? cardById(slot.cardId) : null
    if (!card) continue
    filled += 1
    minutes += card.duration || 0
    for (const item of card.equipment || []) gear.add(item)
  }
  return { minutes, gear: [...gear], filled }
}

function builderSlotList() {
  return CATEGORIES
    .map((cat) => ({ category: cat.key, ...state.builder.slots[cat.key] }))
    .filter((slot) => slot.cardId && cardById(slot.cardId))
}

/* ---------------------------------------------------------------- Ansichten */

function viewLogin() {
  if (sperreAktiv()) return viewGesperrt()
  return `
    <div class="login">
      <div class="logo">${esc(PROFIL.symbol)}</div>
      <h1>${esc(PROFIL.name)}</h1>
      <p>Bitte Trainer-Passwort eingeben.</p>
      <form id="login-form">
        ${state.message ? `<div class="error">${esc(state.message)}</div>` : ''}
        <input class="input" type="password" name="password" placeholder="Passwort" autocomplete="current-password" required autofocus>
        <button type="submit">Anmelden</button>
      </form>
    </div>`
}

/** Während der Sperre wird das Passwortfeld gar nicht erst angeboten. */
function viewGesperrt() {
  const vomServer = state.lockout.quelle === 'server'
  return `
    <div class="login">
      <div class="logo">🔒</div>
      <h1>Zugang vorübergehend gesperrt</h1>
      <div class="sperre">
        <p>
          Das Passwort wurde <strong>zu oft falsch</strong> eingegeben.
          Zum Schutz vor dem Durchprobieren ist die Anmeldung von dieser
          Internetverbindung aus für kurze Zeit ausgesetzt.
        </p>
        <p class="uhr">${restzeit()}</p>
        <p class="klein">
          ${vomServer
            ? 'Die Sperre wurde vom Webserver gesetzt und hebt sich nach spätestens 30 Minuten von selbst auf.'
            : 'Danach kannst du es erneut versuchen. Weitere Versuche jetzt verlängern die Sperre nicht, können sie aber verschärfen.'}
        </p>
      </div>
      <button data-act="sperre-pruefen">Erneut versuchen</button>
      <p class="klein">
        Warst du das nicht oder brauchst du früher wieder Zugang?
        Wende dich an den Betreiber der Seite.
      </p>
    </div>`
}

function focusBar() {
  const chip = (key, label) =>
    `<button class="chip" data-act="focus" data-focus="${esc(key)}" aria-pressed="${(state.focus || '') === key}">${esc(label)}</button>`
  return `<div class="rowlabel">Schwerpunkt — setzt passende Karten ein</div>
  <div class="chiprow labelled">
    ${chip('', 'Alle Karten')}
    ${Object.entries(FOCUS).map(([key, label]) => chip(key, label)).join('')}
  </div>`
}

/** Planung: Häkchen heißt „gehört zum Training“, abgewählte Übungen bleiben sichtbar. */
function itemList(card, skipped, act) {
  return `<ul class="items">${(card.items || []).map((item, idx) => {
    const on = !skipped.includes(idx)
    return `<li><button data-act="${act}" data-idx="${idx}" data-on="${on}">
      <span class="box">✓</span><span>${esc(item)}</span>
    </button></li>`
  }).join('')}</ul>`
}

/** Trainingsmodus: Häkchen heißt „erledigt“, abgewählte Übungen sind gar nicht erst dabei. */
function runItemList(card, slot) {
  const rows = (card.items || []).map((item, idx) => {
    if (slot.skipped.includes(idx)) return ''
    return `<li><button data-act="run-toggle" data-idx="${idx}" data-done="${slot.done.includes(idx)}">
      <span class="box">✓</span><span>${esc(item)}</span>
    </button></li>`
  }).join('')
  return `<ul class="items">${rows}</ul>`
}

function viewBuilder() {
  const { minutes, gear, filled } = builderSummary()
  // Ein geladenes Training wird bearbeitet — dann kein Würfeln, dafür Abbrechen.
  const bearbeitet = !!state.builder.trainingId

  const slots = CATEGORIES.map((cat, index) => {
    const slot = state.builder.slots[cat.key]
    const card = slot.cardId ? cardById(slot.cardId) : null
    const last = card ? relativeDate(state.usage[card.id]) : null

    const body = card
      ? `<div class="slot-body">
           <button class="slot-title" data-act="pick" data-cat="${cat.key}">${esc(card.title)}</button>
           <div class="slot-meta">
             ${card.archived ? '<span class="tag">📦 archiviert</span>' : ''}
             ${hasFocus(card, state.focus) ? `<span class="tag focus-tag">★ ${esc(FOCUS[state.focus])}</span>` : ''}
             ${card.origin ? `<span class="tag">${esc(card.origin)}</span>` : ''}
             <span class="tag">${card.duration} Min</span>
             ${(card.equipment || []).map((e) => `<span class="tag">${esc(EQUIPMENT[e] || e)}</span>`).join('')}
             ${last ? `<span class="tag">zuletzt ${esc(last)}</span>` : ''}
           </div>
           ${itemList(card, slot.skipped, 'toggle-item')}
           ${card.notes ? `<div class="slot-note">${esc(card.notes)}</div>` : ''}
         </div>`
      : `<button class="slot-empty" data-act="pick" data-cat="${cat.key}">+ Karte wählen</button>`

    return `<article class="slot" data-locked="${slot.locked}" data-cat="${cat.key}">
      <div class="slot-head">
        <span class="slot-num">${index + 1}</span>
        <span class="slot-cat">${esc(cat.label)}</span>
        ${card && card.images.length ? `<button class="icon-btn" data-act="photo" data-card="${card.id}" title="Originalkarte ansehen (${card.images.length})">\u{1F4F7}${card.images.length > 1 ? `<sup>${card.images.length}</sup>` : ''}</button>` : ''}
        ${card ? `<button class="icon-btn" data-act="lock" data-cat="${cat.key}" aria-pressed="${slot.locked}"
                    title="${slot.locked ? 'Beim Würfeln festhalten — aktiv' : 'Beim Würfeln festhalten'}">${slot.locked ? '🔒' : '🔓'}</button>
                  <button class="icon-btn" data-act="clear" data-cat="${cat.key}" title="Karte entfernen">✕</button>` : ''}
      </div>
      ${body}
    </article>`
  }).join('')

  return `
    <div class="app">
      <header class="topbar">
        <div class="topbar-row">
          <h1>${state.builder.name ? esc(state.builder.name) : 'Training'}</h1>
          <button class="icon-btn" data-act="rename" title="Training benennen">✏️</button>
          <button class="icon-btn" data-act="menu" title="Menü">☰</button>
        </div>
        <div class="summary">
          <span>⏱ <strong>${minutes}</strong> Min</span>
          <span>🧩 <strong>${filled}</strong>/5 Karten</span>
          ${bearbeitet ? '<span>✏️ wird bearbeitet</span>' : ''}
          ${gear.length ? `<span>🎒 ${gear.map((g) => esc(EQUIPMENT[g] || g)).join(', ')}</span>` : ''}
        </div>
        ${bearbeitet
          // Archivieren gibt es erst hier — im Trainingsblatt stöbert man nur,
          // hier hat man das Training bewusst zum Bearbeiten geladen.
          ? `<button class="mini-btn" data-act="archive-training" data-id="${state.builder.trainingId}"
                     title="Dieses Training aus der Liste nehmen; löschen geht im Archiv">📦 Training archivieren</button>`
          : ''}
      </header>
      ${navBar()}
      ${focusBar()}
      <div class="slots">${slots}</div>
    </div>
    <div class="actionbar">
      ${bearbeitet
        ? '<button data-act="cancel-edit">Abbrechen</button>'
        : '<button data-act="roll">🎲 Würfeln</button>'}
      <button data-act="save" ${filled ? '' : 'disabled'}>Speichern</button>
      <button class="primary" data-act="start" ${filled ? '' : 'disabled'}>Starten</button>
    </div>`
}

function navBar() {
  const tab = (view, label) =>
    `<button data-act="nav" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ''}>${label}</button>`
  return `<nav class="nav">
    ${tab('trainings', 'Trainings')}
    ${tab('library', 'Karten')}
    ${tab('builder', 'Zusammenstellen')}
    ${tab('info', 'Info')}
  </nav>`
}

/** Kategorie-Leiste über der Kartenübersicht, mit Anzahl je Kategorie. */
function libraryBar() {
  const zaehle = (key) => state.cards.filter((c) => !c.archived && (!key || c.category === key)).length
  const chip = (key, label) =>
    `<button class="chip" data-act="lib-cat" data-cat="${esc(key)}" aria-pressed="${(state.libraryCategory || '') === key}">`
    + `${esc(label)} · ${zaehle(key)}</button>`
  return `<div class="rowlabel">Kategorie</div>
  <div class="chiprow labelled">
    ${chip('', 'Alle')}
    ${CATEGORIES.map((c) => chip(c.key, c.label)).join('')}
  </div>`
}

function libraryListHtml() {
  const gewaehlt = state.libraryCategory
  const q = normQuery(state.libraryQuery)
  const passt = (c) => !q || [
    c.title, c.origin, (c.items || []).join(' '),
    (c.focus || []).map((f) => FOCUS[f] || f).join(' '),
    (c.equipment || []).map((e) => EQUIPMENT[e] || e).join(' '),
  ].join(' ').toLocaleLowerCase('de').includes(q)

  const sichtbar = CATEGORIES.filter((cat) => !gewaehlt || cat.key === gewaehlt)
  let treffer = 0

  const groups = sichtbar.map((cat) => {
    const cards = state.cards.filter((c) => c.category === cat.key && !c.archived && passt(c))
    if (!cards.length) return ''
    treffer += cards.length
    return `<h2 class="group-title" data-cat="${cat.key}">${esc(cat.label)} · ${cards.length}</h2>
      <div class="list">${cards.map((card) => {
        const last = relativeDate(state.usage[card.id])
        return `<button class="row" data-cat="${cat.key}" data-act="edit-card" data-id="${card.id}">
          <h3>${esc(card.title)}</h3>
          <div class="sub">
            ${card.origin ? `<span class="tag">${esc(card.origin)}</span>` : ''}
            <span class="tag">${card.duration} Min</span>
            ${(card.focus || []).map((f) => `<span class="tag">${esc(FOCUS[f] || f)}</span>`).join('')}
            ${last ? `<span class="tag">zuletzt ${esc(last)}</span>` : ''}
            ${card.images.length ? `<span class="tag">\u{1F4F7} ${card.images.length === 1 ? 'Originalkarte' : card.images.length + ' Aufnahmen'}</span>` : ''}
          </div>
          <div class="preview">${esc((card.items || []).join(' · '))}</div>
        </button>`
      }).join('')}</div>`
  }).join('')

  if (!groups) {
    return q
      ? `<p class="empty-hint">Keine Karte gefunden für „${esc(state.libraryQuery)}“.</p>`
      : '<p class="empty-hint">In dieser Kategorie gibt es noch keine Karte.</p>'
  }
  return (q ? `<p class="treffer">${treffer} Treffer für „${esc(state.libraryQuery)}“</p>` : '') + groups
}

function viewLibrary() {
  const gesamt = state.cards.filter((c) => !c.archived).length
  const gewaehlt = state.libraryCategory
  return `<div class="app">
    <header class="topbar">
      <div class="topbar-row">
        <h1>Karten</h1>
        <button class="icon-btn" data-act="menu" title="Menü">☰</button>
      </div>
      <div class="summary">
        <span>${gewaehlt
          ? `<strong>${state.cards.filter((c) => !c.archived && c.category === gewaehlt).length}</strong> Karten · ${esc(CATEGORY_LABEL[gewaehlt])}`
          : `<strong>${gesamt}</strong> Karten in 5 Kategorien`}</span>
      </div>
    </header>
    ${navBar()}
    ${libraryBar()}
    <input class="input search" id="lib-search" type="search" placeholder="Karten durchsuchen …"
           value="${esc(state.libraryQuery)}" autocomplete="off">
    <div id="lib-list">${libraryListHtml()}</div>
  </div>
  <div class="actionbar">
    <button class="primary" data-act="new-card">+ Neue Karte</button>
  </div>`
}

function trainingsListHtml() {
  const q = normQuery(state.trainingQuery)
  const karten = (t) => (t.slots || []).map((s) => cardById(s.cardId)).filter(Boolean)
  // Gesucht wird auch in den Übungstexten der enthaltenen Karten — sonst fände
  // man z. B. „Guillotine“ nicht, weil das Wort in keinem Kartentitel steht.
  const passt = (t) => !q || [
    t.name,
    ...karten(t).map((c) => `${c.title} ${(c.items || []).join(' ')}`),
  ].join(' ').toLocaleLowerCase('de').includes(q)

  const gruppe = (list, title) => {
    if (!list.length) return ''
    return `<h2 class="group-title">${esc(title)}</h2>
      <div class="list">${list.map((t) => {
        const cards = karten(t)
        const minutes = cards.reduce((sum, c) => sum + (c.duration || 0), 0)
        const done = relativeDate(t.doneAt)
        return `<div class="row-wrap">
          <button class="row" data-act="open-training" data-id="${t.id}">
            <h3>${esc(t.name)}</h3>
            <div class="sub">
              <span class="tag">${karteN(cards.length)}</span>
              <span class="tag">${minutes} Min</span>
              ${done ? `<span class="tag">trainiert ${esc(done)}</span>` : ''}
            </div>
            <div class="preview">${esc(cards.map((c) => c.title).join(' · '))}</div>
          </button>
          <button class="fav-btn" data-act="fav" data-id="${t.id}" aria-pressed="${!!t.favorite}"
                  title="${t.favorite ? 'Aus den Favoriten entfernen' : 'Als Favorit merken'}">${t.favorite ? '\u2605' : '\u2606'}</button>
        </div>`
      }).join('')}</div>`
  }

  const aktiv = state.trainings.filter((t) => !t.archived && passt(t))
  const favs = aktiv.filter((t) => t.favorite)
  const own = aktiv.filter((t) => !t.favorite && !t.isPreset)
  const presets = aktiv.filter((t) => !t.favorite && t.isPreset)
  const treffer = favs.length + own.length + presets.length

  if (!treffer) {
    return q
      ? `<p class="empty-hint">Kein Training gefunden für „${esc(state.trainingQuery)}“.</p>`
      : '<p class="empty-hint">Noch nichts gespeichert — stell ein Training zusammen und tippe auf „Speichern“.</p>'
  }
  return (q ? `<p class="treffer">${treffer} Treffer für „${esc(state.trainingQuery)}“</p>` : '')
    + gruppe(favs, '\u2605 Favoriten')
    + (gruppe(own, 'Eigene Trainings')
       || (q || favs.length ? '' : '<p class="empty-hint">Noch nichts Eigenes gespeichert.</p>'))
    + gruppe(presets, esc(PROFIL.vorlagen.mehrzahl))
}

function viewTrainings() {
  return `<div class="app">
    <header class="topbar">
      <div class="topbar-row">
        <h1>Trainings</h1>
        <button class="icon-btn" data-act="menu" title="Menü">☰</button>
      </div>
      <div class="summary"><span>Antippen lädt das Training zum Bearbeiten</span></div>
    </header>
    ${navBar()}
    <input class="input search" id="tr-search" type="search" placeholder="Trainings & enthaltene Karten durchsuchen …"
           value="${esc(state.trainingQuery)}" autocomplete="off">
    <div id="tr-list">${trainingsListHtml()}</div>
  </div>`
}

function viewInfo() {
  return `<div class="app">
    <header class="topbar">
      <div class="topbar-row">
        <h1>Info</h1>
        <button class="icon-btn" data-act="menu" title="Menü">☰</button>
      </div>
      <div class="summary"><span>${GLOSSARY.length ? 'Abkürzungen und Aufbau eines Trainings' : 'Aufbau eines Trainings'}</span></div>
    </header>
    ${navBar()}

    ${GLOSSARY.length ? `<h2 class="group-title gap-top-lg">Abkürzungen</h2>
    <div class="list">
      ${GLOSSARY.map(([kurz, lang]) =>
        `<div class="row static"><h3>${esc(kurz)}</h3><div class="sub">${esc(lang)}</div></div>`).join('')}
    </div>` : ''}

    <h2 class="group-title gap-top-xl">Aufbau eines Trainings</h2>
    <div class="list">
      ${CATEGORIES.map((cat, i) =>
        `<div class="row static" data-cat="${cat.key}"><h3>${i + 1}. ${esc(cat.label)}</h3>
         <div class="sub">${state.cards.filter((c) => c.category === cat.key && !c.archived).length} Karten</div></div>`).join('')}
    </div>
  </div>`
}

/* ---------------------------------------------------------------- Trainingsmodus */

function viewRun() {
  const run = state.run
  const slot = run.slots[run.index]
  const card = cardById(slot.cardId)
  const planned = (card.duration || 0) * 60
  const remaining = planned - run.elapsed
  const total = (card.items || []).length - slot.skipped.length

  return `<div class="run" data-cat="${slot.category}">
    <div class="run-head">
      <div class="run-progress">${run.slots.map((_, i) =>
        `<i data-state="${i < run.index ? 'done' : i === run.index ? 'current' : 'todo'}"></i>`).join('')}</div>
      <div class="topbar-row">
        <div class="grow">
          <div class="run-cat">${run.index + 1}/${run.slots.length} · ${esc(CATEGORY_LABEL[slot.category])}</div>
          <h1 class="run-title">${esc(card.title)}</h1>
        </div>
        ${card.images.length ? `<button class="icon-btn" data-act="photo" data-card="${card.id}" title="Originalkarte ansehen">\u{1F4F7}</button>` : ''}
        <button class="icon-btn" data-act="run-exit" title="Trainingsmodus verlassen">✕</button>
      </div>
      <div class="timer ${remaining < 0 ? 'over' : ''}">
        <button class="clock" data-act="run-timer" title="${run.running ? 'Pause' : 'Weiter'}">${clock(remaining)}</button>
        <span class="plan">${run.running ? 'läuft' : 'pausiert'} · geplant ${card.duration} Min · ${slot.done.length}/${total} erledigt</span>
      </div>
    </div>
    <div class="run-body">
      ${runItemList(card, slot)}
      ${card.notes ? `<div class="slot-note">${esc(card.notes)}</div>` : ''}
    </div>
  </div>
  <div class="actionbar">
    <button data-act="run-prev" ${run.index === 0 ? 'disabled' : ''}>← Zurück</button>
    ${run.index === run.slots.length - 1
      ? '<button class="primary" data-act="run-finish">Training abschließen</button>'
      : '<button class="primary" data-act="run-next">Weiter →</button>'}
  </div>`
}

/* ---------------------------------------------------------------- Overlays */

function chipPicker(name, options, selected) {
  return `<div class="chiprow flush">
    ${Object.entries(options).map(([key, label]) =>
      `<button type="button" class="chip" data-act="toggle-chip" data-name="${name}" data-key="${esc(key)}"
        aria-pressed="${selected.includes(key)}">${esc(label)}</button>`).join('')}
  </div>`
}

function sheetPicker() {
  const category = state.sheet.category
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>${esc(CATEGORY_LABEL[category])}</h2>
      <button class="icon-btn" data-act="new-card" data-cat="${category}" title="Neue Karte">＋</button>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <input class="input" id="picker-search" placeholder="Karte suchen …" autocomplete="off">
        <div id="picker-list" class="list gap-top"></div>
      </div>
    </div>
  </div>`
}

function renderPickerList() {
  const box = document.getElementById('picker-list')
  if (!box) return
  const category = state.sheet.category
  const query = (document.getElementById('picker-search')?.value || '').trim().toLowerCase()

  let cards = state.cards.filter((c) => c.category === category && !c.archived)
  if (query) {
    cards = cards.filter((c) =>
      `${c.title} ${c.origin} ${(c.items || []).join(' ')}`.toLowerCase().includes(query))
  }
  // Karten des gewählten Schwerpunkts nach oben, aber nichts ausblenden.
  if (state.focus) {
    cards = [...cards].sort((a, b) =>
      Number((b.focus || []).includes(state.focus)) - Number((a.focus || []).includes(state.focus)))
  }

  box.innerHTML = cards.length
    ? cards.map((card) => {
        const last = relativeDate(state.usage[card.id])
        const isFocus = state.focus && (card.focus || []).includes(state.focus)
        return `<button class="row" data-cat="${category}" data-act="choose-card" data-id="${card.id}">
          <h3>${esc(card.title)}${isFocus ? ' ★' : ''}</h3>
          <div class="sub">
            ${card.origin ? `<span class="tag">${esc(card.origin)}</span>` : ''}
            <span class="tag">${card.duration} Min</span>
            ${(card.equipment || []).map((e) => `<span class="tag">${esc(EQUIPMENT[e] || e)}</span>`).join('')}
            ${last ? `<span class="tag">zuletzt ${esc(last)}</span>` : ''}
          </div>
          <div class="preview">${esc((card.items || []).join(' · '))}</div>
        </button>`
      }).join('')
    : '<p class="empty-hint">Keine Karte gefunden.</p>'
}

function sheetEditor() {
  const card = state.sheet.id ? cardById(state.sheet.id) : null
  // state.sheet.draft hält die Eingaben fest, wenn zwischendurch das Foto
  // angesehen wurde — sonst wäre alles Getippte weg.
  const draft = state.sheet.draft || card || {
    category: state.sheet.category || 'technik',
    title: '', origin: '', duration: 20, items: [''], focus: [], equipment: [], notes: '', images: [],
  }

  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>${card ? 'Karte bearbeiten' : 'Neue Karte'}</h2>
    </div>
    <div class="sheet-body">
      <form class="sheet-inner" id="card-form">
        <div id="card-error"></div>

        <div class="field">
          <label for="f-category">Kategorie</label>
          <select class="input" id="f-category" name="category">
            ${CATEGORIES.map((c) =>
              `<option value="${c.key}" ${draft.category === c.key ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
          </select>
        </div>

        <div class="field">
          <label for="f-title">Titel</label>
          <input class="input" id="f-title" name="title" value="${esc(draft.title)}" placeholder="z. B. Zirkel & Shrimpen" required>
        </div>

        <div class="field">
          <label for="f-duration">Dauer in Minuten</label>
          <input class="input" id="f-duration" name="duration" type="number" min="1" max="240" value="${draft.duration}">
        </div>

        ${(draft.images || []).length ? `
        <div class="field">
          <label>Originalkarte</label>
          ${draft.images.map((img) =>
            `<button type="button" class="photo-link" data-act="photo" data-single="${esc(img)}">\u{1F4F7} ${esc(img)}</button>`).join('')}
        </div>` : ''}

        <div class="field">
          <label>Übungen</label>
          <div id="item-fields">
            ${(draft.items.length ? draft.items : ['']).map((item) => itemField(item)).join('')}
          </div>
          <button type="button" class="linkbtn" data-act="add-item">+ Übung hinzufügen</button>
        </div>

        <div class="field">
          <label>Schwerpunkt</label>
          ${chipPicker('focus', FOCUS, draft.focus || [])}
        </div>

        <div class="field">
          <label>Material</label>
          ${chipPicker('equipment', EQUIPMENT, draft.equipment || [])}
        </div>

        <div class="field">
          <label for="f-notes">Hinweis (optional)</label>
          <textarea class="input" id="f-notes" name="notes" placeholder="z. B. Achtung: Überdehnen möglich">${esc(draft.notes)}</textarea>
        </div>

        <div class="field">
          <label for="f-origin">Herkunft (optional)</label>
          <input class="input" id="f-origin" name="origin" value="${esc(draft.origin)}" placeholder="z. B. Buch, Kurs oder Kombination">
        </div>
      </form>
    </div>
    <div class="sheet-foot">
      ${card ? '<button class="danger" data-act="archive-card" title="Aus der Auswahl nehmen; endgültig löschen geht im Archiv">📦 Archivieren</button>' : ''}
      <button class="primary" data-act="save-card">Speichern</button>
    </div>
  </div>`
}

function itemField(value = '') {
  return `<div class="item-edit">
    <textarea class="input" rows="2" data-item placeholder="Übung beschreiben">${esc(value)}</textarea>
    <button type="button" class="icon-btn" data-act="remove-item" title="Übung entfernen">✕</button>
  </div>`
}

function sheetRename() {
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>Training benennen</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div class="field">
          <label for="f-rename">Name</label>
          <input class="input" id="f-rename" value="${esc(state.builder.name)}"
                 placeholder="z. B. Dienstag, Schwerpunkt Ausdauer" autocomplete="off">
        </div>
        ${state.builder.trainingId
          ? '<p class="empty-hint hint-inline">Der neue Name wird mit „Speichern“ übernommen.</p>'
          : ''}
      </div>
    </div>
    <div class="sheet-foot">
      <button class="primary" data-act="confirm-rename">Übernehmen</button>
    </div>
  </div>`
}

function sheetSave() {
  const bestehend = state.builder.trainingId
    ? state.trainings.find((t) => t.id === state.builder.trainingId)
    : null
  const vorschlag = state.builder.name || `Training ${new Date().toLocaleDateString('de-DE')}`

  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>${bestehend ? 'Training speichern' : 'Neues Training speichern'}</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div id="save-error"></div>
        <div class="field">
          <label for="f-name">Name</label>
          <input class="input" id="f-name" value="${esc(vorschlag)}" autocomplete="off">
        </div>
        ${bestehend
          ? `<p class="empty-hint hint-inline">„${esc(bestehend.name)}“ wird mit „Aktualisieren“ überschrieben.
             „Als Kopie“ legt stattdessen ein zusätzliches Training an und lässt das Original unberührt.</p>`
          : ''}
      </div>
    </div>
    <div class="sheet-foot">
      ${bestehend ? '<button data-act="confirm-save" data-mode="copy">Als Kopie</button>' : ''}
      <button class="primary" data-act="confirm-save" data-mode="${bestehend ? 'update' : 'new'}">
        ${bestehend ? 'Aktualisieren' : 'Speichern'}
      </button>
    </div>
  </div>`
}

function sheetTraining() {
  const training = state.trainings.find((t) => t.id === state.sheet.id)
  if (!training) return ''
  const cards = (training.slots || []).map((s) => ({ slot: s, card: cardById(s.cardId) })).filter((x) => x.card)

  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>${esc(training.name)}</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div class="summary gap-bottom">
          <span>⏱ <strong>${cards.reduce((s, x) => s + (x.card.duration || 0), 0)}</strong> Min</span>
          ${training.doneAt ? `<span>✅ trainiert ${esc(relativeDate(training.doneAt))}</span>` : ''}
        </div>
        <div class="slots">
          ${cards.map(({ slot, card }) => `
            <article class="slot" data-cat="${slot.category}">
              <div class="slot-head">
                <span class="slot-cat">${esc(CATEGORY_LABEL[slot.category])}</span>
              </div>
              <div class="slot-body">
                <div class="slot-title">${esc(card.title)}</div>
                <div class="slot-meta">
                  <span class="tag">${card.duration} Min</span>
                  ${card.archived ? '<span class="tag">📦 archiviert</span>' : ''}
                </div>
                <ul class="items">${activeItems(card, slot.skipped)
                  .map((item) => `<li><button data-on="true" type="button"><span class="box">✓</span><span>${esc(item)}</span></button></li>`)
                  .join('')}</ul>
              </div>
            </article>`).join('')}
        </div>
      </div>
    </div>
    <div class="sheet-foot">
      <button data-act="fav" data-id="${training.id}" aria-pressed="${!!training.favorite}">
        ${training.favorite ? '\u2605 Favorit' : '\u2606 Favorit'}
      </button>
      <button class="primary" data-act="load-training">Zum Bearbeiten laden</button>
    </div>
  </div>`
}

/** Foto der handschriftlichen Originalkarte — zum Nachschlagen unleserlicher Stellen. */
function sheetPhoto() {
  const list = state.sheet.images
  const index = Math.min(state.photoIndex, list.length - 1)
  const src = imageUrl(list[index])
  const mehrere = list.length > 1
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>Originalkarte${mehrere ? ` <span class="tag">${index + 1} von ${list.length}</span>` : ''}</h2>
      <a class="icon-btn" href="${esc(src)}" target="_blank" rel="noopener" title="In neuem Tab öffnen">↗</a>
    </div>
    <div class="sheet-body photo-body">
      <img class="photo" src="${esc(src)}" alt="Foto der handschriftlichen Originalkarte"
           data-act="zoom-photo" data-zoom="false">
    </div>
    <div class="sheet-foot">
      ${mehrere ? `<button data-act="photo-step" data-step="-1" ${index === 0 ? 'disabled' : ''}>← Aufnahme</button>` : ''}
      <button data-act="zoom-photo">Vergrößern</button>
      ${mehrere ? `<button data-act="photo-step" data-step="1" ${index === list.length - 1 ? 'disabled' : ''}>Aufnahme →</button>` : ''}
    </div>
  </div>`
}

/* ---------------------------------------------------------------- Logbuch */

/** „Heute“ und „Gestern“ ausgeschrieben, davor das volle Datum. */
function logTag(iso) {
  const d = new Date(iso)
  const mitternacht = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const tage = Math.round((mitternacht(new Date()) - mitternacht(d)) / 86400000)
  if (tage === 0) return 'Heute'
  if (tage === 1) return 'Gestern'
  return d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
}

const logUhr = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })

function logListHtml() {
  const { eintraege, weitere, gesamt, tage, laden, fehler } = state.log

  if (fehler) return `<div class="error">${esc(fehler)}</div>`
  if (laden && !eintraege.length) return '<p class="empty-hint">Lädt …</p>'
  if (!eintraege.length) {
    return `<p class="empty-hint">Keine Einträge aus den letzten ${tage} Tagen.
      Jede Änderung an Karten und Trainings wird hier vermerkt.</p>`
  }

  let html = `<p class="treffer">${gesamt} ${gesamt === 1 ? 'Eintrag' : 'Einträge'}
    aus den letzten ${tage} Tagen</p>`
  let tag = null
  for (const e of eintraege) {
    const heutiger = logTag(e.ts)
    if (heutiger !== tag) {
      tag = heutiger
      html += `<h2 class="group-title gap-top-lg">${esc(tag)}</h2>`
    }
    const [icon, wort] = LOG_AKTION[e.aktion] || ['•', e.aktion]
    html += `<div class="log-eintrag" data-aktion="${esc(e.aktion)}">
      <div class="log-kopf">
        <span class="log-aktion">${icon} ${esc(wort)}</span>
        <span class="log-zeit">${esc(logUhr(e.ts))}</span>
      </div>
      <div class="log-titel">${esc(LOG_OBJEKT[e.objekt] || e.objekt)} „${esc(e.titel)}“</div>
      ${e.details.length
        ? `<ul class="log-details">${e.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
        : ''}
    </div>`
  }

  if (weitere) {
    html += `<button class="row center gap-top" data-act="log-more" ${laden ? 'disabled' : ''}>
      ${laden ? 'Lädt …' : 'Ältere Einträge laden'}
    </button>`
  } else {
    // Sonst könnte das Ende der Liste wie ein Datenverlust wirken.
    html += `<p class="empty-hint">Das ist der älteste Eintrag.
      Was älter als ${tage} Tage ist, wird nicht aufbewahrt.</p>`
  }
  return html
}

/**
 * Lädt die Einträge nach und tauscht nur die Liste aus — ein volles
 * Neuzeichnen würde das offene Blatt schließen und die Auswahl verlieren.
 */
async function ladeLogbuch({ weiter = false } = {}) {
  const log = state.log
  log.laden = true
  log.fehler = null
  if (!weiter) { log.eintraege = []; log.weitere = false }
  zeichneLogListe()

  const frage = new URLSearchParams({ limit: '50' })
  if (log.objekt) frage.set('objekt', log.objekt)
  if (weiter && log.eintraege.length) frage.set('vor', String(log.eintraege[log.eintraege.length - 1].id))

  try {
    const antwort = await api(`/logbuch?${frage}`)
    log.eintraege = weiter ? [...log.eintraege, ...antwort.eintraege] : antwort.eintraege
    log.weitere = antwort.weitere
    log.gesamt = antwort.gesamt
    if (antwort.tage) log.tage = antwort.tage
  } catch (err) {
    log.fehler = err.message
  } finally {
    log.laden = false
    zeichneLogListe()
  }
}

function zeichneLogListe() {
  const box = document.getElementById('log-list')
  if (box) box.innerHTML = logListHtml()
}

function sheetLog() {
  const archiviert = archivAnzahl()
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>Logbuch</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div class="chiprow flush wrap">
          ${LOG_FILTER.map(([key, label]) =>
            `<button type="button" class="chip" data-act="log-filter" data-objekt="${key}"
              aria-pressed="${(state.log.objekt || '') === key}">${esc(label)}</button>`).join('')}
          <button type="button" class="chip chip-aktion" data-act="archiv">
            📦 Zum Archiv${archiviert ? ` (${archiviert})` : ''}
          </button>
        </div>
        <div id="log-list" class="gap-top"></div>
      </div>
    </div>
  </div>`
}

/* ---------------------------------------------------------------- Archiv */

/*
 * Archivierte Karten bleiben in der Datenbank, tauchen aber in keiner Auswahl
 * mehr auf. Hier sind sie einsehbar, lassen sich zurückholen oder endgültig
 * löschen.
 */
const nachDatum = (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')

/** „1 Karte“ statt „1 Karten“. */
const karteN = (n) => `${n} ${n === 1 ? 'Karte' : 'Karten'}`

/** Karten und Trainings zusammen — steht im Menü und auf dem Knopf im Logbuch. */
function archivAnzahl() {
  return state.cards.filter((c) => c.archived).length
    + state.trainings.filter((t) => t.archived).length
}

function archivZahl() {
  const n = archivAnzahl()
  return n === 1 ? '1 Eintrag' : `${n} Einträge`
}

function archivListeHtml() {
  const karten = state.cards.filter((c) => c.archived).sort(nachDatum)
  const trainings = state.trainings.filter((t) => t.archived).sort(nachDatum)

  if (!karten.length && !trainings.length) {
    return `<p class="empty-hint">Nichts archiviert.
      Über „Archivieren“ im Karteneditor und im Trainingsblatt kommen Einträge
      hierher — aus der Liste genommen, aber nicht verloren.</p>`
  }

  const kartenHtml = karten.map((card) => `
    <div class="row static" data-cat="${card.category}">
      <h3>${esc(card.title)}</h3>
      <div class="sub">
        <span class="tag">${esc(CATEGORY_LABEL[card.category] || card.category)}</span>
        <span class="tag">${card.duration} Min</span>
        ${card.updatedAt ? `<span class="tag">archiviert ${esc(relativeDate(card.updatedAt))}</span>` : ''}
      </div>
      <div class="preview">${esc((card.items || []).join(' · '))}</div>
      <div class="archiv-knoepfe">
        <button data-act="restore-card" data-id="${card.id}">↩ Wiederherstellen</button>
        <button class="danger" data-act="delete-card" data-id="${card.id}">🗑 Endgültig löschen</button>
      </div>
    </div>`).join('')

  const trainingsHtml = trainings.map((t) => {
    const enthalten = (t.slots || []).map((s) => cardById(s.cardId)).filter(Boolean)
    return `<div class="row static">
      <h3>${esc(t.name)}</h3>
      <div class="sub">
        ${t.isPreset ? `<span class="tag">${esc(PROFIL.vorlagen.einzahl)}</span>` : ''}
        <span class="tag">${karteN(enthalten.length)}</span>
        <span class="tag">${enthalten.reduce((s, c) => s + (c.duration || 0), 0)} Min</span>
        ${t.updatedAt ? `<span class="tag">archiviert ${esc(relativeDate(t.updatedAt))}</span>` : ''}
      </div>
      <div class="preview">${esc(enthalten.map((c) => c.title).join(' · '))}</div>
      <div class="archiv-knoepfe">
        <button data-act="restore-training" data-id="${t.id}">↩ Wiederherstellen</button>
        <button class="danger" data-act="delete-training" data-id="${t.id}">🗑 Endgültig löschen</button>
      </div>
    </div>`
  }).join('')

  return `${karten.length
      ? `<h2 class="group-title">Karten</h2><div class="list gap-top">${kartenHtml}</div>`
      : ''}
    ${trainings.length
      ? `<h2 class="group-title gap-top-xl">Trainings</h2><div class="list gap-top">${trainingsHtml}</div>`
      : ''}`
}

/** Nur die Liste austauschen — sonst schlösse sich das Blatt beim Neuzeichnen. */
function zeichneArchivListe() {
  const box = document.getElementById('archiv-list')
  if (box) box.innerHTML = archivListeHtml()
}

function sheetArchiv() {
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>Archiv</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div id="archiv-list">${archivListeHtml()}</div>
      </div>
    </div>
  </div>`
}

function sheetMenu() {
  return `<div class="sheet">
    <div class="sheet-head">
      <button class="icon-btn" data-act="close-sheet" title="Schließen">✕</button>
      <h2>Menü</h2>
    </div>
    <div class="sheet-body">
      <div class="sheet-inner">
        <div class="list">
          <button class="row" data-act="logbuch">📓 Logbuch — was wurde geändert?</button>
          <button class="row" data-act="archiv">📦 Archiv — ${archivZahl()}</button>
          <button class="row" data-act="print">🖨 Aktuelles Training drucken</button>
          <button class="row" data-act="export">⬇ Alle Karten als Markdown</button>
          <button class="row" data-act="show-password">🔑 Passwort ändern</button>
          <button class="row" data-act="logout">🚪 Abmelden</button>
        </div>

        <div id="password-box" hidden class="gap-top-lg">
          <div id="password-error"></div>
          <div class="field">
            <label for="f-old">Aktuelles Passwort</label>
            <input class="input" id="f-old" type="password" autocomplete="current-password">
          </div>
          <div class="field">
            <label for="f-new">Neues Passwort (mind. 8 Zeichen)</label>
            <input class="input" id="f-new" type="password" autocomplete="new-password">
          </div>
          <button class="row center" data-act="save-password">Passwort ändern</button>
        </div>

        <div class="field gap-top-lg">
          <label>Darstellung</label>
          <div class="chiprow flush">
            ${Object.entries(THEMES).map(([key, label]) =>
              `<button type="button" class="chip" data-act="theme" data-theme="${key}" aria-pressed="${state.theme === key}">${esc(label)}</button>`).join('')}
          </div>
        </div>
      </div>
    </div>
  </div>`
}

/* ---------------------------------------------------------------- Rendern */

let sheetKey = null
const chipScroll = {}

/**
 * Die Schwerpunkt-Leiste scrollt waagerecht. Ohne das hier springt sie bei
 * jedem Neuzeichnen zurück an den Anfang — der eben gewählte Chip wäre dann
 * aus dem Bild und die Auswahl sähe wirkungslos aus.
 */
function keepChiprowInView() {
  const row = document.querySelector('.chiprow.labelled')
  if (!row) return
  const ansicht = state.view
  row.scrollLeft = chipScroll[ansicht] || 0
  row.addEventListener('scroll', () => { chipScroll[ansicht] = row.scrollLeft }, { passive: true })

  const active = row.querySelector('[aria-pressed="true"]')
  if (!active) return
  const left = active.offsetLeft - row.offsetLeft
  if (left < row.scrollLeft || left + active.offsetWidth > row.scrollLeft + row.clientWidth) {
    row.scrollLeft = Math.max(0, left - (row.clientWidth - active.offsetWidth) / 2)
    chipScroll[ansicht] = row.scrollLeft
  }
}

/**
 * Beim Tippen wird nur die Trefferliste neu aufgebaut, nicht die ganze Ansicht —
 * sonst verlöre das Eingabefeld bei jedem Zeichen den Fokus.
 */
function bindSuche() {
  const felder = [
    ['lib-search', 'lib-list', 'libraryQuery', libraryListHtml],
    ['tr-search', 'tr-list', 'trainingQuery', trainingsListHtml],
  ]
  for (const [feldId, listeId, schluessel, aufbauen] of felder) {
    const feld = document.getElementById(feldId)
    if (!feld || feld.dataset.gebunden) continue
    feld.dataset.gebunden = '1'
    feld.addEventListener('input', () => {
      state[schluessel] = feld.value
      const liste = document.getElementById(listeId)
      if (liste) liste.innerHTML = aufbauen()
    })
  }
}

function render() {
  const main = document.getElementById('main')

  if (!state.ready) {
    main.innerHTML = '<p class="empty-hint">Lädt …</p>'
    return
  }
  if (!state.authed) {
    main.innerHTML = viewLogin()
    document.getElementById('login-form')?.addEventListener('submit', onLogin)
    renderSheetLayer()
    return
  }
  if (state.run) {
    main.innerHTML = viewRun()
    renderSheetLayer()
    return
  }

  main.innerHTML =
    state.view === 'library' ? viewLibrary()
    : state.view === 'trainings' ? viewTrainings()
    : state.view === 'info' ? viewInfo()
    : viewBuilder()

  keepChiprowInView()
  bindSuche()

  if (state.message) {
    const note = document.createElement('div')
    note.className = 'toast'
    note.textContent = state.message
    main.append(note)
  }

  renderSheetLayer()
}

function renderSheetLayer() {
  const layer = document.getElementById('sheet')
  const key = state.sheet
    ? `${state.sheet.type}:${state.sheet.id ?? ''}:${state.sheet.category ?? ''}:${state.sheet.key ?? ''}`
    : null
  if (key === sheetKey) return // Formulareingaben nicht durch Neu-Rendern verlieren
  sheetKey = key

  if (!state.sheet) {
    layer.innerHTML = ''
    document.body.style.overflow = ''
    return
  }

  document.body.style.overflow = 'hidden'
  layer.innerHTML =
    state.sheet.type === 'picker' ? sheetPicker()
    : state.sheet.type === 'editor' ? sheetEditor()
    : state.sheet.type === 'save' ? sheetSave()
    : state.sheet.type === 'rename' ? sheetRename()
    : state.sheet.type === 'training' ? sheetTraining()
    : state.sheet.type === 'photo' ? sheetPhoto()
    : state.sheet.type === 'log' ? sheetLog()
    : state.sheet.type === 'archiv' ? sheetArchiv()
    : sheetMenu()

  if (state.sheet.type === 'picker') {
    renderPickerList()
    const search = document.getElementById('picker-search')
    search?.addEventListener('input', renderPickerList)
    search?.focus()
  }
  if (state.sheet.type === 'log') ladeLogbuch()
  if (state.sheet.type === 'save') document.getElementById('f-name')?.select()
  if (state.sheet.type === 'rename') document.getElementById('f-rename')?.select()
}

function openSheet(sheet) {
  state.sheet = sheet
  render()
}

function closeSheet() {
  state.sheet = state.sheet && state.sheet.back ? state.sheet.back : null
  render()
}

/* ---------------------------------------------------------------- Aktionen */

async function onLogin(event) {
  event.preventDefault()
  const password = new FormData(event.target).get('password')
  try {
    await api('/login', { method: 'POST', body: { password } })
    state.message = null
    state.authed = true
    await loadData()
    render()
  } catch (err) {
    state.message = err.message
    render()
  }
}

/*
 * Archivierte Karten werden mitgeladen. Alle Listen filtern ohnehin schon auf
 * `!archived`, sodass sie nirgends auftauchen, wo sie nicht hingehören. Dafür
 * findet `cardById` sie jetzt — und ein gespeichertes Training, das eine
 * archivierte Karte enthält, zeigt sie wieder an, statt die Stelle
 * stillschweigend zu überspringen.
 */
async function loadData() {
  const [cards, trainings, usage, images] = await Promise.all([
    api('/cards?archived=1'),
    api('/trainings?archived=1'),
    api('/card-usage'),
    api('/images').catch(() => []),
  ])
  state.cards = cards
  state.trainings = trainings
  state.usage = usage
  state.images = images
}

function readCardForm() {
  const form = document.getElementById('card-form')
  const chips = (name) => [...form.querySelectorAll(`.chip[data-name="${name}"][aria-pressed="true"]`)]
    .map((el) => el.dataset.key)

  return {
    category: form.querySelector('#f-category').value,
    title: form.querySelector('#f-title').value,
    duration: Number.parseInt(form.querySelector('#f-duration').value, 10),
    origin: form.querySelector('#f-origin').value,
    notes: form.querySelector('#f-notes').value,
    focus: chips('focus'),
    equipment: chips('equipment'),
    items: [...form.querySelectorAll('[data-item]')].map((el) => el.value.trim()).filter(Boolean),
  }
}

function showFormError(boxId, message) {
  const box = document.getElementById(boxId)
  if (box) box.innerHTML = message ? `<div class="error">${esc(message)}</div>` : ''
}

async function saveCard() {
  const body = readCardForm()
  const id = state.sheet.id
  try {
    const saved = id
      ? await api(`/cards/${id}`, { method: 'PUT', body })
      : await api('/cards', { method: 'POST', body })
    const index = state.cards.findIndex((c) => c.id === saved.id)
    if (index >= 0) state.cards[index] = saved
    else state.cards.push(saved)
    state.cards.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))

    // Frisch angelegte Karte gleich in den offenen Slot setzen.
    const target = state.sheet.forSlot
    if (state.sheet) state.sheet.draft = null
    closeSheet()
    if (target && !id) selectCard(target, saved.id)
    else toast('Karte gespeichert')
  } catch (err) {
    showFormError('card-error', err.message)
  }
}

/** Entfernt eine Karte aus der aktuellen Zusammenstellung. */
function ausBuilderNehmen(id) {
  for (const cat of CATEGORIES) {
    if (state.builder.slots[cat.key].cardId === id) {
      state.builder.slots[cat.key] = { cardId: null, locked: false, skipped: [] }
    }
  }
}

/**
 * Nach dem Wiederherstellen oder Löschen: Steht das Archiv offen, wird nur
 * seine Liste ausgetauscht. Ein volles Neuzeichnen ließe das Blatt zwar
 * stehen — aber mit dem alten Inhalt.
 */
function nachArchivAenderung() {
  if (state.sheet?.type === 'archiv') zeichneArchivListe()
}

async function archiveCard(id = state.sheet?.id, fehlerFeld = 'card-error') {
  if (!confirm('Karte archivieren?\n\nSie verschwindet aus der Auswahl, gespeicherte Trainings behalten sie. Im Menü unter „Archiv“ kannst du sie zurückholen — oder dort endgültig löschen.')) return
  try {
    await api(`/cards/${id}`, { method: 'DELETE' })
    const card = cardById(id)
    if (card) card.archived = true   // bleibt geladen, damit Trainings sie zeigen
    ausBuilderNehmen(id)
    savePrefs()
    closeSheet()
    toast('Karte archiviert')
  } catch (err) {
    if (fehlerFeld) showFormError(fehlerFeld, err.message)
    else toast(err.message)
  }
}

async function restoreCard(id) {
  try {
    const wieder = await api(`/cards/${id}/wiederherstellen`, { method: 'POST' })
    const index = state.cards.findIndex((c) => c.id === wieder.id)
    if (index >= 0) state.cards[index] = wieder
    toast(`„${wieder.title}“ ist wieder in der Auswahl`)
    nachArchivAenderung()
  } catch (err) {
    toast(err.message)
  }
}

/**
 * Endgültiges Löschen. Steckt die Karte noch in Trainings, antwortet der
 * Server mit 409 und deren Namen — dann wird ein zweites Mal gefragt, diesmal
 * mit der vollen Wahrheit im Text.
 */
async function deleteCardForever(id) {
  const card = cardById(id)
  const titel = card ? card.title : 'diese Karte'
  if (!confirm(`„${titel}“ endgültig löschen?\n\nDas lässt sich nicht rückgängig machen — anders als beim Archivieren ist die Karte danach weg.`)) return

  const weg = (antwort) => {
    state.cards = state.cards.filter((c) => c.id !== id)
    ausBuilderNehmen(id)
    savePrefs()
    // Aus dem Editor heraus ist das Blatt gegenstandslos geworden; im Archiv
    // soll es offen bleiben, damit man weitere Karten aufräumen kann.
    if (state.sheet?.type !== 'archiv') closeSheet()
    if (antwort?.ausTrainings) {
      loadData().then(() => { render(); nachArchivAenderung() }).catch(() => { /* beim nächsten Laden */ })
      toast(`Karte gelöscht und aus ${antwort.ausTrainings} Training${antwort.ausTrainings === 1 ? '' : 's'} entfernt`)
    } else {
      toast('Karte endgültig gelöscht')
    }
    nachArchivAenderung()
  }

  try {
    weg(await api(`/cards/${id}?endgueltig=1`, { method: 'DELETE' }))
  } catch (err) {
    const namen = err.daten?.trainings?.map((t) => t.name) || []
    if (!namen.length) {
      toast(err.message)
      return
    }
    const frage = `„${titel}“ steckt noch in ${namen.length} Training${namen.length === 1 ? '' : 's'}:\n\n`
      + `${namen.map((n) => `• ${n}`).join('\n')}\n\n`
      + 'Beim Löschen wird die Karte auch dort entfernt. Trotzdem löschen?'
    if (!confirm(frage)) return
    try {
      weg(await api(`/cards/${id}?endgueltig=1&auchAusTrainings=1`, { method: 'DELETE' }))
    } catch (zweiter) {
      toast(zweiter.message)
    }
  }
}

function selectCard(category, cardId) {
  state.builder.slots[category] = { cardId, locked: state.builder.slots[category].locked, skipped: [] }
  savePrefs()
  closeSheet()
}

async function confirmSave(mode = 'new') {
  const name = document.getElementById('f-name').value.trim()
  if (!name) return showFormError('save-error', 'Bitte einen Namen eingeben.')

  const slots = builderSlotList().map(({ category, cardId, skipped }) => ({ category, cardId, skipped }))
  const bestehend = mode === 'update' && state.builder.trainingId
    ? state.trainings.find((t) => t.id === state.builder.trainingId)
    : null

  try {
    const saved = bestehend
      ? await api(`/trainings/${bestehend.id}`, { method: 'PUT', body: { name, slots } })
      : await api('/trainings', { method: 'POST', body: { name, slots } })

    const index = state.trainings.findIndex((t) => t.id === saved.id)
    if (index >= 0) state.trainings[index] = saved
    else state.trainings.unshift(saved)

    state.builder.trainingId = saved.id
    state.builder.name = saved.name
    savePrefs()
    closeSheet()
    toast(bestehend ? `„${saved.name}“ aktualisiert` : `„${saved.name}“ gespeichert`)
    return saved
  } catch (err) {
    showFormError('save-error', err.message)
    return null
  }
}

/* ---------------------------------------------------------------- Trainings archivieren */

/** Nach dem Ändern die passende Liste auffrischen, ohne das Blatt zu schließen. */
function trainingErsetzen(aktualisiert) {
  const index = state.trainings.findIndex((t) => t.id === aktualisiert.id)
  if (index >= 0) state.trainings[index] = aktualisiert
}

async function archiveTraining(id) {
  const training = state.trainings.find((t) => t.id === id)
  if (!training) return
  if (!confirm(`„${training.name}“ archivieren?\n\nEs verschwindet aus der Trainingsliste, bleibt aber erhalten. Im Menü unter „Archiv“ kannst du es zurückholen — oder dort endgültig löschen.`)) return
  try {
    trainingErsetzen(await api(`/trainings/${id}/archivieren`, { method: 'POST' }))
    if (state.builder.trainingId === id) state.builder.trainingId = null
    closeSheet()
    toast('Training archiviert')
  } catch (err) {
    toast(err.message)
  }
}

async function restoreTraining(id) {
  try {
    const wieder = await api(`/trainings/${id}/wiederherstellen`, { method: 'POST' })
    trainingErsetzen(wieder)
    toast(`„${wieder.name}“ ist wieder in der Liste`)
    nachArchivAenderung()
  } catch (err) {
    toast(err.message)
  }
}

async function deleteTraining(id) {
  const training = state.trainings.find((t) => t.id === id)
  const name = training ? training.name : 'dieses Training'
  // Bei einer Vorlage steht mehr auf dem Spiel — das gehört in
  // die Rückfrage, nicht in eine Fußnote.
  const frage = training?.isPreset
    ? `„${name}“ endgültig löschen?\n\n`
      + `Das ist eine ${PROFIL.vorlagen.einzahl} aus den Startdaten. `
      + 'Löschen lässt sich nicht rückgängig machen.\n\n'
      + 'Die enthaltenen Karten bleiben erhalten — nur diese Zusammenstellung geht verloren. '
      + 'Zum bloßen Aufräumen genügt „Archivieren“.'
    : `„${name}“ endgültig löschen?\n\nDas lässt sich nicht rückgängig machen — anders als beim Archivieren ist das Training danach weg.`
  if (!confirm(frage)) return
  try {
    await api(`/trainings/${id}`, { method: 'DELETE' })
    state.trainings = state.trainings.filter((t) => t.id !== id)
    if (state.builder.trainingId === id) state.builder.trainingId = null
    // Im Archiv soll das Blatt offen bleiben, um weiter aufzuräumen.
    if (state.sheet?.type !== 'archiv') closeSheet()
    toast('Training endgültig gelöscht')
    nachArchivAenderung()
  } catch (err) {
    toast(err.message)
  }
}

function loadTraining(training) {
  const slots = emptySlots()
  for (const slot of training.slots || []) {
    if (slots[slot.category]) slots[slot.category] = { cardId: slot.cardId, locked: false, skipped: slot.skipped || [] }
  }
  state.builder = { trainingId: training.id, name: training.name, slots }
  state.view = 'builder'
  savePrefs()
  closeSheet()
}

/* ---------------------------------------------------------------- Trainingsmodus */

let runTimer = null
let wakeLock = null

async function keepScreenOn() {
  try { wakeLock = await navigator.wakeLock?.request('screen') } catch { /* nicht überall verfügbar */ }
}

function releaseScreen() {
  try { wakeLock?.release() } catch { /* egal */ }
  wakeLock = null
}

function startRun() {
  const slots = builderSlotList().map((slot) => ({ ...slot, done: [] }))
  if (!slots.length) return
  state.run = { slots, index: 0, elapsed: 0, running: true }
  runTimer = setInterval(() => {
    if (state.run?.running) {
      state.run.elapsed += 1
      const el = document.querySelector('.timer .clock')
      const card = cardById(state.run.slots[state.run.index].cardId)
      const remaining = (card.duration || 0) * 60 - state.run.elapsed
      if (el) {
        el.textContent = clock(remaining)
        el.parentElement.classList.toggle('over', remaining < 0)
      }
    }
  }, 1000)
  keepScreenOn()
  render()
}

function stopRun() {
  clearInterval(runTimer)
  runTimer = null
  releaseScreen()
  state.run = null
  render()
}

function runStep(delta) {
  const next = state.run.index + delta
  if (next < 0 || next >= state.run.slots.length) return
  state.run.index = next
  state.run.elapsed = 0
  state.run.running = true
  render()
}

async function finishRun() {
  const id = state.builder.trainingId
  if (!id) {
    stopRun()
    openSheet({ type: 'save', markDone: true })
    return
  }
  try {
    const updated = await api(`/trainings/${id}/done`, { method: 'POST' })
    const index = state.trainings.findIndex((t) => t.id === updated.id)
    if (index >= 0) state.trainings[index] = updated
    state.usage = await api('/card-usage')
    stopRun()
    toast('Training als durchgeführt vermerkt')
  } catch (err) {
    stopRun()
    toast(err.message)
  }
}

/* ---------------------------------------------------------------- Ereignisse */

document.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-act]')
  if (!el) return
  const { act, cat, idx, id, view, focus, key, name } = el.dataset

  switch (act) {
    case 'nav':
      state.view = view
      savePrefs()
      render()
      break

    case 'theme':
      state.theme = el.dataset.theme
      applyTheme()
      savePrefs()
      sheetKey = null // Menü neu zeichnen, damit die Auswahl sichtbar wird
      render()
      break

    case 'sperre-pruefen':
      await pruefeSperre({ danachAnmelden: true })
      break

    case 'menu':
      openSheet({ type: 'menu' })
      break

    case 'close-sheet':
      closeSheet()
      break

    case 'lib-cat':
      state.libraryCategory = cat || null
      try { localStorage.setItem(LIB_CAT_KEY, state.libraryCategory || '') } catch { /* egal */ }
      render()
      break

    case 'focus': {
      const wanted = focus || null
      // Erneutes Tippen auf den aktiven Schwerpunkt hebt ihn wieder auf.
      state.focus = state.focus === wanted ? null : wanted
      if (!state.focus) {
        savePrefs()
        toast('Schwerpunkt aufgehoben — es sind wieder alle Karten im Spiel')
        break
      }
      const changed = applyFocus(state.focus)
      savePrefs()
      toast(changed
        ? `Schwerpunkt ${FOCUS[state.focus]}: ${changed} Karte${changed === 1 ? '' : 'n'} eingesetzt`
        : `Schwerpunkt ${FOCUS[state.focus]} — die passenden Karten stehen schon`)
      break
    }

    case 'lock': {
      const slot = state.builder.slots[cat]
      slot.locked = !slot.locked
      savePrefs()
      render()
      break
    }

    case 'clear':
      state.builder.slots[cat] = { cardId: null, locked: false, skipped: [] }
      savePrefs()
      render()
      break

    case 'pick':
      openSheet({ type: 'picker', category: cat })
      break

    case 'choose-card':
      selectCard(state.sheet.category, Number(id))
      break

    case 'toggle-item': {
      const slot = state.builder.slots[el.closest('.slot').dataset.cat]
      const index = Number(idx)
      slot.skipped = slot.skipped.includes(index)
        ? slot.skipped.filter((i) => i !== index)
        : [...slot.skipped, index]
      savePrefs()
      render()
      break
    }

    case 'roll':
      rollSlots()
      render()
      break

    case 'save':
      openSheet({ type: 'save' })
      break

    case 'rename':
      openSheet({ type: 'rename' })
      break

    case 'confirm-rename':
      state.builder.name = document.getElementById('f-rename').value.trim()
      closeSheet()
      break

    case 'cancel-edit':
      if (!confirm('Bearbeitung abbrechen? Nicht gespeicherte Änderungen gehen verloren.')) break
      state.builder = { trainingId: null, name: '', slots: emptySlots() }
      state.view = 'trainings'
      savePrefs()
      render()
      break

    case 'confirm-save': {
      const markDone = state.sheet.markDone
      const saved = await confirmSave(el.dataset.mode)
      if (saved && markDone) {
        const updated = await api(`/trainings/${saved.id}/done`, { method: 'POST' })
        const index = state.trainings.findIndex((t) => t.id === updated.id)
        if (index >= 0) state.trainings[index] = updated
        state.usage = await api('/card-usage')
        toast('Gespeichert und als durchgeführt vermerkt')
      }
      break
    }

    case 'start':
      startRun()
      break

    case 'new-card':
      openSheet({ type: 'editor', category: cat || null, forSlot: cat || null })
      break

    case 'edit-card':
      openSheet({ type: 'editor', id: Number(id) })
      break

    case 'save-card':
      await saveCard()
      break

    case 'archive-card':
      await archiveCard()
      break

    case 'archiv':
      openSheet({ type: 'archiv', back: state.sheet })
      break

    case 'restore-card':
      await restoreCard(Number(id))
      break

    case 'delete-card':
      await deleteCardForever(Number(id))
      break

    case 'add-item': {
      const box = document.getElementById('item-fields')
      box.insertAdjacentHTML('beforeend', itemField())
      box.lastElementChild.querySelector('textarea').focus()
      break
    }

    case 'remove-item': {
      const box = document.getElementById('item-fields')
      const row = el.closest('.item-edit')
      const text = row.querySelector('textarea').value.trim()
      // Nur nachfragen, wenn wirklich etwas verlorengeht — eine leere Zeile
      // darf ohne Rückfrage weg.
      if (text) {
        const auszug = text.length > 120 ? `${text.slice(0, 120)}…` : text
        if (!confirm(`Diese Übung löschen?\n\n„${auszug}“`)) break
      }
      if (box.children.length > 1) row.remove()
      else row.querySelector('textarea').value = ''
      break
    }

    case 'toggle-chip':
      el.setAttribute('aria-pressed', el.getAttribute('aria-pressed') !== 'true')
      break

    case 'photo': {
      const card = el.dataset.card ? cardById(Number(el.dataset.card)) : null
      const images = el.dataset.single ? [el.dataset.single] : (card ? card.images : [])
      if (!images.length) break

      // Aus dem Editor heraus: Eingaben festhalten und danach dorthin zurück.
      let back = state.sheet
      if (state.sheet?.type === 'editor' && document.getElementById('card-form')) {
        const basis = state.sheet.draft || (state.sheet.id ? cardById(state.sheet.id) : null) || {}
        back = { ...state.sheet, draft: { ...basis, ...readCardForm(), images: basis.images || [] } }
      }

      state.photoIndex = 0
      openSheet({ type: 'photo', images, key: images.join('|'), back })
      break
    }

    case 'photo-step': {
      const max = state.sheet.images.length - 1
      state.photoIndex = Math.min(max, Math.max(0, state.photoIndex + Number(el.dataset.step)))
      sheetKey = null // Betrachter neu aufbauen, damit das neue Bild geladen wird
      render()
      break
    }

    case 'zoom-photo': {
      const img = document.querySelector('.photo')
      if (img) img.dataset.zoom = img.dataset.zoom === 'true' ? 'false' : 'true'
      break
    }


    case 'fav': {
      const trainingId = Number(id)
      try {
        const updated = await api(`/trainings/${trainingId}/favorite`, { method: 'POST' })
        const index = state.trainings.findIndex((t) => t.id === updated.id)
        if (index >= 0) state.trainings[index] = updated
        // Favoriten stehen oben — Reihenfolge wie im Server nachziehen
        state.trainings.sort((a, b) =>
          Number(b.favorite) - Number(a.favorite) || Number(b.isPreset) - Number(a.isPreset))
        if (state.sheet?.type === 'training') sheetKey = null
        render()
      } catch (err) {
        toast(err.message)
      }
      break
    }

    case 'open-training':
      openSheet({ type: 'training', id: Number(id) })
      break

    case 'load-training': {
      const training = state.trainings.find((t) => t.id === state.sheet.id)
      if (training) loadTraining(training)
      break
    }

    case 'archive-training':
      await archiveTraining(Number(id) || state.sheet.id)
      break

    case 'restore-training':
      await restoreTraining(Number(id))
      break

    case 'delete-training':
      await deleteTraining(Number(id) || state.sheet.id)
      break

    case 'run-toggle': {
      const slot = state.run.slots[state.run.index]
      const index = Number(idx)
      slot.done = slot.done.includes(index)
        ? slot.done.filter((i) => i !== index)
        : [...slot.done, index]
      render()
      break
    }

    case 'run-timer':
      state.run.running = !state.run.running
      render()
      break

    case 'run-prev': runStep(-1); break
    case 'run-next': runStep(1); break
    case 'run-finish': await finishRun(); break

    case 'run-exit':
      if (confirm('Trainingsmodus verlassen? Das Training bleibt zusammengestellt.')) stopRun()
      break

    case 'logbuch':
      openSheet({ type: 'log', back: state.sheet })
      break

    case 'log-filter':
      state.log.objekt = el.dataset.objekt || null
      for (const chip of document.querySelectorAll('[data-act="log-filter"]')) {
        chip.setAttribute('aria-pressed', (chip.dataset.objekt || '') === (state.log.objekt || ''))
      }
      await ladeLogbuch()
      break

    case 'log-more':
      await ladeLogbuch({ weiter: true })
      break

    case 'print':
      closeSheet()
      setTimeout(() => window.print(), 60)
      break

    case 'export':
      window.location.href = '/api/export/markdown'
      break

    case 'show-password':
      document.getElementById('password-box').hidden = false
      document.getElementById('f-old').focus()
      break

    case 'save-password': {
      const oldPassword = document.getElementById('f-old').value
      const newPassword = document.getElementById('f-new').value
      try {
        await api('/password', { method: 'POST', body: { oldPassword, newPassword } })
        state.authed = false
        state.sheet = null
        state.message = 'Passwort geändert — bitte neu anmelden.'
        render()
      } catch (err) {
        showFormError('password-error', err.message)
      }
      break
    }

    case 'logout':
      await api('/logout', { method: 'POST' })
      state.authed = false
      state.sheet = null
      render()
      break
  }

  // Chips in der Kartenauswahl beeinflussen die Sortierung
  if (act === 'focus' && state.sheet?.type === 'picker') renderPickerList()
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.sheet) closeSheet()
  if (!state.run || state.sheet) return
  if (event.key === 'ArrowRight') runStep(1)
  if (event.key === 'ArrowLeft') runStep(-1)
  if (event.key === ' ') {
    event.preventDefault()
    state.run.running = !state.run.running
    render()
  }
})

// Bildschirmsperre nach Rückkehr aus dem Hintergrund erneut anfordern
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.run) keepScreenOn()
})

/* ---------------------------------------------------------------- Start */

async function init() {
  loadPrefs()
  applyTheme()
  // Bei „wie das Gerät“ mitziehen, wenn dort umgeschaltet wird
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.theme === 'auto') applyTheme()
  })
  try {
    applyProfil(await api('/profil'))
  } catch {
    state.message = 'Profil konnte nicht geladen werden — bitte Seite neu laden.'
  }
  try {
    const me = await api('/me')
    state.authed = me.authenticated
    if (state.authed) await loadData()
    else await pruefeSperre()   // nicht angemeldet? dann könnte eine Sperre laufen
  } catch { /* Anmeldeansicht bzw. Sperrhinweis zeigen */ }
  state.ready = true
  render()

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* offline-Betrieb ist optional */ })
  }
}

init()
