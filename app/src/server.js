import express from 'express'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedIfEmpty, entferneAlteLogEintraege, LOG_TAGE, unbekannteAbschnitte } from './db.js'
import { PROFIL, PROFIL_DIR } from './profil.js'
import { initPassword } from './auth.js'
import { anmeldelogPfad } from './anmeldelog.js'
import api from './api.js'

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number.parseInt(process.env.PORT || '8080', 10)

console.log(`[start] Profil „${PROFIL.name}“ aus ${PROFIL_DIR} (${PROFIL.abschnitte.length} Abschnitte)`)

const seed = seedIfEmpty()
if (seed.seeded) console.log(`[start] Datenbank angelegt: ${seed.cards} Karten, ${seed.presets} ${seed.presets === 1 ? PROFIL.vorlagen.einzahl : PROFIL.vorlagen.mehrzahl}`)
for (const { category, anzahl } of unbekannteAbschnitte()) {
  console.warn(`[warnung] ${anzahl} Karte(n) im Abschnitt „${category}“, den profil.json nicht kennt — sie bleiben unsichtbar`)
}

// Einmal beim Start ausalten. Danach hält jeder neue Eintrag das Logbuch
// sauber; das hier greift, wenn lange nichts geändert wurde.
const ausgealtert = entferneAlteLogEintraege()
if (ausgealtert) console.log(`[start] Logbuch: ${ausgealtert} Eintrag/Einträge älter als ${LOG_TAGE} Tage entfernt`)

const pw = initPassword()
if (pw.created) console.log(pw.reset ? '[start] Passwort zurückgesetzt' : '[start] Passwort aus APP_PASSWORD übernommen')

console.log(`[start] Anmeldevorgänge werden nach ${anmeldelogPfad()} geschrieben`)

const app = express()
app.set('trust proxy', 1) // steht hinter dem Apache-Reverse-Proxy
app.disable('x-powered-by')
app.use(express.json({ limit: '256kb' }))

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  next()
})

app.get('/healthz', (req, res) => res.json({ ok: true }))
app.use('/api', api)

// Startseite und Manifest tragen den Namen aus dem Profil. Einmal beim Start
// erzeugen — das Profil ändert sich nur mit einem Neustart.
const escHtml = (t) => t.replace(/[&<>"]/g, (z) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[z])
const STARTSEITE = readFileSync(join(APP_DIR, 'public', 'index.html'), 'utf8')
  .replace(/<title>[^<]*<\/title>/, `<title>${escHtml(PROFIL.name)}</title>`)
const MANIFEST = {
  ...JSON.parse(readFileSync(join(APP_DIR, 'public', 'manifest.webmanifest'), 'utf8')),
  name: PROFIL.name,
}
const sendeStartseite = (req, res) => res.type('html').send(STARTSEITE)

// Farbe je Abschnitt: Abschnitt n nimmt Palettenfarbe n aus styles.css
// (--cat-1 … --cat-8, je für hell und dunkel), außer das Profil gibt eine
// eigene vor. Als Datei statt Inline-Style, wegen der CSP (style-src 'self').
const PROFIL_CSS = PROFIL.abschnitte
  .map((a, i) => `[data-cat="${a.key}"] { --cat: ${a.farbe || `var(--cat-${(i % 8) + 1})`}; }`)
  .join('\n') + '\n'
app.get('/profil.css', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache')
  res.type('css').send(PROFIL_CSS)
})
app.get(['/', '/index.html'], sendeStartseite)
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify(MANIFEST)))

app.use(express.static(join(APP_DIR, 'public'), {
  index: false,
  setHeaders(res, path) {
    // Der Service Worker darf nie aus dem Browser-Cache kommen, sonst
    // bleibt eine alte App-Version hängen.
    if (path.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache')
  },
}))

// Alles Unbekannte geht an die App — sie regelt ihre Ansichten selbst.
// Zwei Ausnahmen, beide melden ehrlich 404 statt der Startseite:
//  1. Sieht der Pfad nach einer Datei aus (mit Endung), ist es kein Aufruf
//     einer Ansicht — sonst antwortet /.env oder /app.db scheinbar mit 200.
//  2. Beginnt ein Abschnitt mit einem Punkt, ist es ein Suchen nach
//     versteckten Dateien. Die Endungsregel allein greift dort nicht:
//     /.git/config endet nicht auf Punkt-plus-Endung, .dockerignore ist zu
//     lang, .www_acl hat einen Unterstrich. Scanner bekamen deshalb 200 mit
//     der eigenen index.html und lasen das als offenliegendes Git-Repository.
const VERSTECKT = /(^|\/)\.[^/]/
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Unbekannter Endpunkt' })
  if (/\.[a-z0-9]{1,8}$/i.test(req.path) || VERSTECKT.test(req.path)) {
    return res.status(404).type('text/plain').send('Nicht gefunden')
  }
  sendeStartseite(req, res)
})

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  // Zu großer oder kaputter Rumpf ist ein Fehler des Aufrufers, kein Serverfehler.
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Die Anfrage ist zu groß.' })
  }
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Ungültige Anfrage.' })
  }
  console.error('[fehler]', err)
  res.status(500).json({ error: 'Serverfehler' })
})

app.listen(PORT, () => console.log(`[start] ${PROFIL.name} lauscht auf Port ${PORT}`))
