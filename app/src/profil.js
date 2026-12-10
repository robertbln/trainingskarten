/*
 * Sportprofil: alles, was die App an eine Sportart bindet.
 *
 * Abschnitte eines Trainings, Schwerpunkte, Material, Abkürzungen, App-Name
 * und die Bezeichnung für Vorlagen-Trainings stehen nicht im Code, sondern in
 * profil.json. Daneben liegen die Startkarten (cards.json, presets.json), aus
 * denen eine leere Datenbank befüllt wird.
 *
 * Welches Verzeichnis gilt:
 *   1. PROFIL_DIR, wenn gesetzt (z. B. per Volume eingehängt)
 *   2. app/seed/, wenn dort eine profil.json liegt — das eigene Profil,
 *      absichtlich nicht im Repository
 *   3. app/seed-beispiel/ — neutrales Beispielprofil aus dem Repository
 *
 * Achtung beim Umbenennen: Die Schlüssel (key) stehen in der Datenbank an
 * jeder Karte und in jedem gespeicherten Training. Die Beschriftungen (label)
 * lassen sich jederzeit ändern, die Schlüssel nicht ohne Datenumzug.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

function waehleVerzeichnis() {
  if (process.env.PROFIL_DIR) return resolve(process.env.PROFIL_DIR)
  const eigenes = join(APP_DIR, 'seed')
  if (existsSync(join(eigenes, 'profil.json'))) return eigenes
  return join(APP_DIR, 'seed-beispiel')
}

export const PROFIL_DIR = waehleVerzeichnis()

// Schlüssel landen in CSS-Selektoren und data-Attributen — daher eng.
const SCHLUESSEL = /^[a-z0-9][a-z0-9-]{0,39}$/

function fehler(text) {
  throw new Error(`profil.json (${PROFIL_DIR}): ${text}`)
}

function text(wert, wo, max = 80) {
  const t = String(wert ?? '').trim()
  if (!t) fehler(`${wo} fehlt`)
  if (t.length > max) fehler(`${wo} ist länger als ${max} Zeichen`)
  return t
}

/** [{ key, label }] prüfen: Schlüssel gültig und eindeutig, Beschriftung da. */
function liste(roh, wo, { min = 0, max = 50 } = {}) {
  if (roh === undefined && min === 0) return []
  if (!Array.isArray(roh)) fehler(`${wo} muss eine Liste sein`)
  if (roh.length < min) fehler(`${wo} braucht mindestens ${min} Eintrag`)
  if (roh.length > max) fehler(`${wo} hat mehr als ${max} Einträge`)
  const gesehen = new Set()
  return roh.map((e, i) => {
    const key = String(e?.key ?? '')
    if (!SCHLUESSEL.test(key)) {
      fehler(`${wo}[${i}].key „${key}“ ist ungültig (nur a–z, 0–9 und -, höchstens 40 Zeichen)`)
    }
    if (gesehen.has(key)) fehler(`${wo}: Schlüssel „${key}“ doppelt`)
    gesehen.add(key)
    const eintrag = { key, label: text(e.label, `${wo}[${i}].label`) }
    if (e.farbe !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(String(e.farbe))) fehler(`${wo}[${i}].farbe muss wie #3366cc aussehen`)
      eintrag.farbe = String(e.farbe)
    }
    return eintrag
  })
}

export function pruefeProfil(roh) {
  if (!roh || typeof roh !== 'object') fehler('kein JSON-Objekt')
  const abkuerzungen = roh.abkuerzungen === undefined ? [] : roh.abkuerzungen
  if (!Array.isArray(abkuerzungen)) fehler('abkuerzungen muss eine Liste sein')
  return {
    name: text(roh.name, 'name'),
    symbol: roh.symbol === undefined ? '🏋️' : text(roh.symbol, 'symbol', 8),
    // Reihenfolge = Reihenfolge der Abschnitte in einem Training
    abschnitte: liste(roh.abschnitte, 'abschnitte', { min: 1, max: 12 }),
    schwerpunkte: liste(roh.schwerpunkte, 'schwerpunkte'),
    material: liste(roh.material, 'material'),
    abkuerzungen: abkuerzungen.map((a, i) => ({
      kurz: text(a?.kurz, `abkuerzungen[${i}].kurz`, 30),
      lang: text(a?.lang, `abkuerzungen[${i}].lang`, 200),
    })),
    vorlagen: {
      einzahl: text(roh.vorlagen?.einzahl ?? 'Vorlage', 'vorlagen.einzahl'),
      mehrzahl: text(roh.vorlagen?.mehrzahl ?? 'Vorlagen', 'vorlagen.mehrzahl'),
    },
  }
}

export const PROFIL = pruefeProfil(JSON.parse(readFileSync(join(PROFIL_DIR, 'profil.json'), 'utf8')))

export const CATEGORIES = PROFIL.abschnitte.map((a) => a.key)
const alsLabels = (eintraege) => Object.fromEntries(eintraege.map((e) => [e.key, e.label]))
export const CATEGORY_LABELS = alsLabels(PROFIL.abschnitte)
export const FOCUS_LABELS = alsLabels(PROFIL.schwerpunkte)
export const EQUIPMENT_LABELS = alsLabels(PROFIL.material)
