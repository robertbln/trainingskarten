import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROFIL_DIR, CATEGORIES } from './profil.js'

const DB_PATH = process.env.DB_PATH || '/data/app.db'

export const db = new DatabaseSync(DB_PATH)

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS cards (
    id         INTEGER PRIMARY KEY,
    slug       TEXT UNIQUE,
    category   TEXT NOT NULL,
    title      TEXT NOT NULL,
    origin     TEXT NOT NULL DEFAULT '',
    focus      TEXT NOT NULL DEFAULT '[]',
    equipment  TEXT NOT NULL DEFAULT '[]',
    duration   INTEGER NOT NULL DEFAULT 15,
    items      TEXT NOT NULL DEFAULT '[]',
    notes      TEXT NOT NULL DEFAULT '',
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trainings (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    slots      TEXT NOT NULL DEFAULT '[]',
    is_preset  INTEGER NOT NULL DEFAULT 0,
    done_at    TEXT,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS logbuch (
    id        INTEGER PRIMARY KEY,
    ts        TEXT NOT NULL,
    aktion    TEXT NOT NULL,
    objekt    TEXT NOT NULL,
    objekt_id INTEGER,
    titel     TEXT NOT NULL DEFAULT '',
    details   TEXT NOT NULL DEFAULT '[]'
  );

  CREATE INDEX IF NOT EXISTS idx_cards_category ON cards(category, archived);
  CREATE INDEX IF NOT EXISTS idx_logbuch_id ON logbuch(id DESC);
  CREATE INDEX IF NOT EXISTS idx_logbuch_ts ON logbuch(ts);
`)

/**
 * Nachträglich hinzugekommene Spalten ergänzen. SQLite kennt kein
 * "ADD COLUMN IF NOT EXISTS", darum vorher nachsehen.
 */
function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
  if (columns.includes(column)) return false
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  return true
}

// Verweis auf das Foto der handschriftlichen Originalkarte
addColumnIfMissing('cards', 'image', "TEXT NOT NULL DEFAULT ''")
addColumnIfMissing('trainings', 'image', "TEXT NOT NULL DEFAULT ''")

/*
 * Von einer Karte gibt es oft mehrere Aufnahmen: aus verschiedenen Sitzungen,
 * oder mit und ohne aufgeklebte Ergänzungen.
 * Darum eine Liste statt eines einzelnen Verweises. Die alte Spalte "image"
 * bleibt als erstes Element gepflegt, damit die Datenbank auch von außen
 * verständlich bleibt.
 */
// Trainings können als Favorit markiert werden
addColumnIfMissing('trainings', 'favorite', 'INTEGER NOT NULL DEFAULT 0')

// … und wie Karten archiviert statt gelöscht werden
addColumnIfMissing('trainings', 'archived', 'INTEGER NOT NULL DEFAULT 0')

for (const table of ['cards', 'trainings']) {
  if (addColumnIfMissing(table, 'images', "TEXT NOT NULL DEFAULT '[]'")) {
    db.prepare(`UPDATE ${table} SET images = json_array(image) WHERE image != ''`).run()
  }
}

export const now = () => new Date().toISOString()

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

const parse = (raw, fallback) => {
  try { return JSON.parse(raw) } catch { return fallback }
}

export function rowToCard(row) {
  return {
    id: row.id,
    slug: row.slug,
    category: row.category,
    title: row.title,
    origin: row.origin,
    focus: parse(row.focus, []),
    equipment: parse(row.equipment, []),
    duration: row.duration,
    items: parse(row.items, []),
    notes: row.notes,
    images: parse(row.images, row.image ? [row.image] : []),
    archived: !!row.archived,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function rowToTraining(row) {
  return {
    id: row.id,
    name: row.name,
    slots: parse(row.slots, []),
    isPreset: !!row.is_preset,
    favorite: !!row.favorite,
    archived: !!row.archived,
    images: parse(row.images, row.image ? [row.image] : []),
    doneAt: row.done_at,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/* ---------------------------------------------------------------- Logbuch */

/*
 * Wer nach zwei Wochen wissen will, warum eine Karte anders aussieht als
 * erinnert, findet es hier. Absichtlich schlank: ein Satz je Änderung, keine
 * vollständigen Vorher-Fassungen — das wäre eine Versionsverwaltung und keine
 * Merkhilfe.
 */
/*
 * Aufbewahrung nach Alter, nicht nach Anzahl: Was älter ist als LOG_TAGE,
 * altert aus. Damit wächst die Datenbank nicht unbegrenzt, und die Zusage
 * „die letzten 60 Tage“ gilt unabhängig davon, wie viel in dieser Zeit
 * passiert ist.
 */
export const LOG_TAGE = 60

export const logGrenze = () =>
  new Date(Date.now() - LOG_TAGE * 86400000).toISOString()

/** Löscht ausgealterte Einträge und meldet, wie viele es waren. */
export function entferneAlteLogEintraege() {
  try {
    return Number(db.prepare('DELETE FROM logbuch WHERE ts < ?').run(logGrenze()).changes)
  } catch (err) {
    console.warn(`[logbuch] Ausalterung fehlgeschlagen: ${err.message}`)
    return 0
  }
}

export function protokolliere({ aktion, objekt, objektId = null, titel = '', details = [] }) {
  try {
    db.prepare(`
      INSERT INTO logbuch (ts, aktion, objekt, objekt_id, titel, details) VALUES (?, ?, ?, ?, ?, ?)
    `).run(now(), aktion, objekt, objektId, String(titel).slice(0, 200), JSON.stringify(details))

    // Bei jedem Eintrag mitaufräumen. Über den Index auf ts kostet das nichts,
    // solange nichts auszualtern ist — und das ist der Normalfall.
    entferneAlteLogEintraege()
  } catch (err) {
    // Ein fehlgeschlagener Protokolleintrag darf die eigentliche Änderung
    // niemals scheitern lassen.
    console.warn(`[logbuch] Eintrag nicht geschrieben: ${err.message}`)
  }
}

export function rowToLogEintrag(row) {
  return {
    id: row.id,
    ts: row.ts,
    aktion: row.aktion,
    objekt: row.objekt,
    objektId: row.objekt_id,
    titel: row.titel,
    details: parse(row.details, []),
  }
}

/**
 * Legt beim allerersten Start die Karten aus der Markdown-Vorlage an,
 * dazu die Vorlagen-Trainings aus presets.json (Verzeichnis: siehe profil.js).
 * Läuft nur, solange die Tabelle leer ist — spätere Änderungen an den
 * Seed-Dateien überschreiben nichts, was in der App bearbeitet wurde.
 */
export function seedIfEmpty() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM cards').get()
  if (count > 0) return { seeded: false, cards: count }

  // Startkarten liegen neben der profil.json — welches Verzeichnis gilt,
  // entscheidet profil.js (eigenes Profil oder Beispielprofil).
  const cards = JSON.parse(readFileSync(join(PROFIL_DIR, 'cards.json'), 'utf8'))
  const presets = existsSync(join(PROFIL_DIR, 'presets.json'))
    ? JSON.parse(readFileSync(join(PROFIL_DIR, 'presets.json'), 'utf8'))
    : []
  const ts = now()

  const insertCard = db.prepare(`
    INSERT INTO cards (slug, category, title, origin, focus, equipment, duration, items, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const insertTraining = db.prepare(`
    INSERT INTO trainings (name, slots, is_preset, created_at, updated_at) VALUES (?, ?, 1, ?, ?)
  `)

  db.exec('BEGIN')
  try {
    const bySlug = new Map()
    for (const c of cards) {
      const res = insertCard.run(
        c.slug, c.category, c.title, c.origin || '',
        JSON.stringify(c.focus || []), JSON.stringify(c.equipment || []),
        c.duration || 15, JSON.stringify(c.items || []), c.notes || '', ts, ts,
      )
      bySlug.set(c.slug, { id: Number(res.lastInsertRowid), category: c.category })
    }
    for (const p of presets) {
      const slots = p.slots
        .map((slug) => bySlug.get(slug))
        .filter(Boolean)
        .map((card) => ({ category: card.category, cardId: card.id, skipped: [] }))
      insertTraining.run(p.name, JSON.stringify(slots), ts, ts)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return { seeded: true, cards: cards.length, presets: presets.length }
}

/**
 * Karten, deren Abschnitt das Profil nicht kennt, tauchen in der Oberfläche
 * nirgends auf. Passiert nach dem Umbenennen eines Schlüssels in profil.json
 * oder beim Wechsel auf ein anderes Profil — das soll im Log stehen statt
 * still Karten verschwinden zu lassen.
 */
export function unbekannteAbschnitte() {
  return db.prepare('SELECT category, COUNT(*) AS anzahl FROM cards GROUP BY category').all()
    .filter((z) => !CATEGORIES.includes(z.category))
}
