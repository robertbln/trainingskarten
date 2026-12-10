import { Router } from 'express'
import { readdirSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import {
  db, now, rowToCard, rowToTraining, rowToLogEintrag, protokolliere, logGrenze, LOG_TAGE,
} from './db.js'
import {
  requireAuth, issueSession, clearSession, isAuthenticated,
  checkPassword, changePassword,
  loginAllowed, noteFailedLogin, clearLoginAttempts, failedCount, maxAttempts, retryAfterSeconds,
} from './auth.js'
import { protokolliereAnmeldung } from './anmeldelog.js'
import {
  PROFIL, CATEGORIES, CATEGORY_LABELS, FOCUS_LABELS, EQUIPMENT_LABELS,
} from './profil.js'

// Abschnitte, Schwerpunkte und Material kommen aus dem Sportprofil
// (profil.json). Die Labels braucht der Server fürs Logbuch und den Export.
export { CATEGORIES }

const IMAGE_DIR = process.env.IMAGE_DIR || '/images'

const router = Router()

/* ---------- Fotos der handschriftlichen Originalkarten ---------- */

/** Nur der reine Dateiname zählt — schützt gegen ../-Ausbrüche. */
function safeImageName(value) {
  const name = basename(String(value || '').trim())
  return /^[\w.-]+\.(jpg|jpeg|png|webp)$/i.test(name) ? name : ''
}

function listImages() {
  try {
    return readdirSync(IMAGE_DIR).filter((f) => safeImageName(f)).sort()
  } catch {
    return []
  }
}

router.get('/images', requireAuth, (req, res) => {
  res.json(listImages())
})

router.get('/images/:name', requireAuth, (req, res) => {
  const name = safeImageName(req.params.name)
  const file = name && join(IMAGE_DIR, name)
  if (!file || !existsSync(file)) return res.status(404).json({ error: 'Bild nicht gefunden.' })
  res.setHeader('Cache-Control', 'private, max-age=86400')
  res.sendFile(file)
})

/* ---------- Sportprofil ---------- */

// Ohne Anmeldung lesbar: Schon die Anmeldeseite zeigt Name und Symbol, und
// offline muss die Oberfläche das Profil aus dem Cache holen können. Es
// enthält nur Beschriftungen, keine Karten oder Trainings.
router.get('/profil', (req, res) => {
  res.json(PROFIL)
})

/* ---------- Anmeldung ---------- */

router.get('/me', (req, res) => {
  res.json({ authenticated: isAuthenticated(req) })
})

/**
 * Sagt dem Browser, ob die Anmeldung von seiner Adresse aus gerade gesperrt
 * ist und wie lange noch. Ohne diese Auskunft könnte die Oberfläche eine
 * abgelaufene Sperre nicht von einer laufenden unterscheiden.
 */
router.get('/login-status', (req, res) => {
  const ip = req.ip || 'unbekannt'
  const offen = loginAllowed(ip)
  res.json({
    gesperrt: !offen,
    retryAfter: offen ? 0 : retryAfterSeconds(ip),
    versuche: failedCount(ip),
    maximal: maxAttempts(),
  })
})

router.post('/login', (req, res) => {
  const ip = req.ip || 'unbekannt'

  if (!loginAllowed(ip)) {
    const rest = retryAfterSeconds(ip)
    protokolliereAnmeldung(req, 'gesperrt', `versuche=${failedCount(ip)} rest=${rest}s`)
    res.setHeader('Retry-After', String(rest))
    return res.status(429).json({
      error: 'Zu viele Fehlversuche.',
      gesperrt: true,
      retryAfter: rest,
    })
  }

  if (!checkPassword(req.body?.password)) {
    const anzahl = noteFailedLogin(ip)
    protokolliereAnmeldung(req, 'fehlgeschlagen', `versuch=${anzahl}/${maxAttempts()}`)
    return res.status(401).json({ error: 'Passwort stimmt nicht.' })
  }

  const vorher = failedCount(ip)
  clearLoginAttempts(ip)
  protokolliereAnmeldung(req, 'erfolgreich', vorher ? `nach_fehlversuchen=${vorher}` : '')
  issueSession(res)
  res.json({ ok: true })
})

router.post('/logout', (req, res) => {
  // Nur eine echte Abmeldung wird vermerkt. Der Endpunkt steht ohne Anmeldung
  // offen, damit ein abgelaufenes Gerät sich sauber verabschieden kann —
  // ungeprüft protokolliert könnte ihn jeder benutzen, um die Datei zu fluten.
  if (isAuthenticated(req)) protokolliereAnmeldung(req, 'abgemeldet')
  clearSession(res)
  res.json({ ok: true })
})

router.post('/password', requireAuth, (req, res) => {
  const result = changePassword(req.body?.oldPassword || '', req.body?.newPassword || '')
  if (!result.ok) {
    protokolliereAnmeldung(req, 'passwort-abgelehnt', `grund=${JSON.stringify(result.error)}`)
    return res.status(400).json({ error: result.error })
  }
  protokolliereAnmeldung(req, 'passwort-geaendert', 'alle-geraete-abgemeldet')
  protokolliere({
    aktion: 'geaendert',
    objekt: 'zugang',
    titel: 'Trainer-Passwort',
    details: ['Alle Geräte wurden abgemeldet.'],
  })
  clearSession(res)
  res.json({ ok: true })
})

/* ---------- Logbuch ---------- */

const OBJEKTE = ['karte', 'training', 'zugang']

/**
 * Beschreibt in einem Satz, was sich geändert hat. Absichtlich knapp: das
 * Logbuch soll zum Überfliegen taugen, nicht die alte Fassung ersetzen.
 */
const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** „1 Übung“ statt „1 Übungen“ — im Logbuch liest man das direkt. */
const anzahl = (n, einzahl, mehrzahl) => `${n} ${n === 1 ? einzahl : mehrzahl}`

function listenText(liste, labels) {
  return liste && liste.length ? liste.map((k) => labels[k] || k).join(', ') : '—'
}

function kartenAenderungen(alt, neu) {
  const d = []
  if (alt.title !== neu.title) d.push(`Titel: „${alt.title}“ → „${neu.title}“`)
  if (alt.category !== neu.category) {
    d.push(`Kategorie: ${CATEGORY_LABELS[alt.category] || alt.category} → ${CATEGORY_LABELS[neu.category] || neu.category}`)
  }
  if (alt.duration !== neu.duration) d.push(`Dauer: ${alt.duration} → ${neu.duration} Min`)
  if (!gleich(alt.items, neu.items)) {
    d.push(alt.items.length === neu.items.length
      ? `Übungen bearbeitet (${neu.items.length})`
      : `Übungen: ${alt.items.length} → ${neu.items.length}`)
  }
  if (alt.notes !== neu.notes) d.push(neu.notes ? 'Hinweis geändert' : 'Hinweis entfernt')
  if (alt.origin !== neu.origin) d.push(`Herkunft: ${alt.origin || '—'} → ${neu.origin || '—'}`)
  if (!gleich(alt.focus, neu.focus)) {
    d.push(`Schwerpunkt: ${listenText(alt.focus, FOCUS_LABELS)} → ${listenText(neu.focus, FOCUS_LABELS)}`)
  }
  if (!gleich(alt.equipment, neu.equipment)) {
    d.push(`Material: ${listenText(alt.equipment, EQUIPMENT_LABELS)} → ${listenText(neu.equipment, EQUIPMENT_LABELS)}`)
  }
  if (!gleich(alt.images, neu.images)) d.push(`Fotos: ${alt.images.length} → ${neu.images.length}`)
  return d
}

/** Kartentitel eines Trainings — für das Logbuch lesbarer als die Nummern. */
function slotTitel(slots) {
  return slots.map((slot) => {
    const row = db.prepare('SELECT title FROM cards WHERE id = ?').get(slot.cardId)
    return row ? row.title : `Karte ${slot.cardId}`
  })
}

function trainingsAenderungen(altSlots, neuSlots) {
  const d = []
  if (gleich(altSlots.map((s) => s.cardId), neuSlots.map((s) => s.cardId))) {
    // Gleiche Karten — dann können höchstens abgewählte Übungen anders sein.
    if (!gleich(altSlots.map((s) => s.skipped), neuSlots.map((s) => s.skipped))) {
      d.push('Auswahl der Übungen geändert')
    }
    return d
  }

  const alt = slotTitel(altSlots)
  const neu = slotTitel(neuSlots)
  const raus = alt.filter((t) => !neu.includes(t))
  const rein = neu.filter((t) => !alt.includes(t))
  if (rein.length) d.push(`Neu dabei: ${rein.join(', ')}`)
  if (raus.length) d.push(`Nicht mehr dabei: ${raus.join(', ')}`)
  if (!rein.length && !raus.length) d.push('Reihenfolge geändert')
  return d
}

/**
 * Die letzten Einträge, neueste zuerst. `vor` blättert weiter zurück
 * (die ID des ältesten bereits gezeigten Eintrags).
 *
 * Die Altersgrenze steht hier noch einmal in der Abfrage, obwohl jeder neue
 * Eintrag ausaltert: Wird über Wochen nichts geändert, liefe sonst nichts,
 * was aufräumt, und es stünde Älteres als versprochen im Logbuch.
 */
router.get('/logbuch', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200)
  const vor = Number.parseInt(req.query.vor, 10)
  const objekt = OBJEKTE.includes(req.query.objekt) ? req.query.objekt : null

  const wo = ['ts >= ?']
  const werte = [logGrenze()]
  if (Number.isInteger(vor)) { wo.push('id < ?'); werte.push(vor) }
  if (objekt) { wo.push('objekt = ?'); werte.push(objekt) }

  const rows = db.prepare(`SELECT * FROM logbuch WHERE ${wo.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...werte, limit + 1)
  const eintraege = rows.slice(0, limit).map(rowToLogEintrag)

  const gesamt = objekt
    ? db.prepare('SELECT COUNT(*) AS n FROM logbuch WHERE ts >= ? AND objekt = ?').get(logGrenze(), objekt).n
    : db.prepare('SELECT COUNT(*) AS n FROM logbuch WHERE ts >= ?').get(logGrenze()).n

  res.json({ eintraege, weitere: rows.length > limit, gesamt, tage: LOG_TAGE })
})

/* ---------- Karten ---------- */

/**
 * Titel werden für den Vergleich normalisiert: Groß-/Kleinschreibung und
 * mehrfache Leerzeichen sollen keinen Unterschied machen. Der Vergleich läuft
 * in JavaScript statt in SQL, weil SQLites lower() Umlaute nicht erfasst.
 */
const normalizeTitle = (value) =>
  String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('de')

function findTitleConflict(title, exceptId = null) {
  const wanted = normalizeTitle(title)
  if (!wanted) return null
  return db.prepare('SELECT id, title, category FROM cards WHERE archived = 0').all()
    .find((row) => row.id !== exceptId && normalizeTitle(row.title) === wanted) || null
}

function titleConflictMessage(conflict) {
  return `Es gibt bereits eine Karte mit diesem Titel: „${conflict.title}“ `
    + `(${CATEGORY_LABELS[conflict.category] || conflict.category}). Bitte einen anderen Titel wählen.`
}

// Obergrenzen, damit ein Versehen (oder ein gestohlenes Passwort) die
// Datenbank und die Oberfläche nicht mit Riesentexten unbrauchbar macht.
const GRENZEN = {
  titel: 200,
  herkunft: 200,
  hinweis: 2000,
  uebung: 2000,
  uebungen: 100,
  name: 200,
  slots: 20,
  abgewaehlt: 500,
}

function validateCard(body) {
  const errors = []
  const title = String(body?.title ?? '').trim()
  const category = String(body?.category ?? '')
  if (!title) errors.push('Titel fehlt.')
  if (title.length > GRENZEN.titel) errors.push(`Titel darf höchstens ${GRENZEN.titel} Zeichen haben.`)
  if (!CATEGORIES.includes(category)) errors.push('Unbekannte Kategorie.')

  const items = Array.isArray(body?.items)
    ? body.items.map((i) => String(i).trim()).filter(Boolean)
    : []
  if (items.length === 0) errors.push('Mindestens eine Übung angeben.')
  if (items.length > GRENZEN.uebungen) errors.push(`Höchstens ${GRENZEN.uebungen} Übungen je Karte.`)
  if (items.some((i) => i.length > GRENZEN.uebung)) errors.push(`Eine Übung darf höchstens ${GRENZEN.uebung} Zeichen haben.`)

  const origin = String(body?.origin ?? '').trim()
  const notes = String(body?.notes ?? '').trim()
  if (origin.length > GRENZEN.herkunft) errors.push(`Herkunft darf höchstens ${GRENZEN.herkunft} Zeichen haben.`)
  if (notes.length > GRENZEN.hinweis) errors.push(`Hinweis darf höchstens ${GRENZEN.hinweis} Zeichen haben.`)

  const duration = Number.parseInt(body?.duration, 10)
  if (!Number.isFinite(duration) || duration < 1 || duration > 240) errors.push('Dauer muss zwischen 1 und 240 Minuten liegen.')

  const asList = (value) => (Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean) : [])

  return {
    errors,
    card: {
      title,
      category,
      items,
      duration,
      origin,
      notes,
      focus: asList(body?.focus),
      equipment: asList(body?.equipment),
      images: Array.isArray(body?.images)
        ? [...new Set(body.images.map(safeImageName).filter(Boolean))]
        : [safeImageName(body?.image)].filter(Boolean),
    },
  }
}

router.get('/cards', requireAuth, (req, res) => {
  const includeArchived = req.query.archived === '1'
  const rows = db
    .prepare(`SELECT * FROM cards ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY category, title`)
    .all()
  res.json(rows.map(rowToCard))
})

router.post('/cards', requireAuth, (req, res) => {
  const { errors, card } = validateCard(req.body)
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  const conflict = findTitleConflict(card.title)
  if (conflict) return res.status(409).json({ error: titleConflictMessage(conflict) })

  const ts = now()
  const result = db.prepare(`
    INSERT INTO cards (slug, category, title, origin, focus, equipment, duration, items, notes, image, images, created_at, updated_at)
    VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    card.category, card.title, card.origin,
    JSON.stringify(card.focus), JSON.stringify(card.equipment),
    card.duration, JSON.stringify(card.items), card.notes,
    card.images[0] || '', JSON.stringify(card.images), ts, ts,
  )
  const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(Number(result.lastInsertRowid))
  protokolliere({
    aktion: 'angelegt',
    objekt: 'karte',
    objektId: row.id,
    titel: card.title,
    details: [`${CATEGORY_LABELS[card.category] || card.category} · ${anzahl(card.items.length, 'Übung', 'Übungen')} · ${card.duration} Min`],
  })
  res.status(201).json(rowToCard(row))
})

router.put('/cards/:id', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Karte nicht gefunden.' })

  const { errors, card } = validateCard(req.body)
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  const conflict = findTitleConflict(card.title, id)
  if (conflict) return res.status(409).json({ error: titleConflictMessage(conflict) })

  // Der Karteneditor zeigt die Fotos nur noch als Link an und schickt sie nicht
  // mehr mit. Fehlt das Feld, bleiben die bestehenden Verweise unangetastet —
  // sonst würde jedes Speichern einer Karte ihre Fotos löschen.
  if (req.body?.images === undefined && req.body?.image === undefined) {
    card.images = rowToCard(existing).images
  }

  // Aus demselben Grund: Der Editor schickt kein `archived` mit. Ohne diese
  // Zeile holte jedes Speichern eine archivierte Karte zurück in die Auswahl,
  // ohne dass jemand danach gefragt hätte.
  const archiviert = req.body?.archived === undefined ? !!existing.archived : !!req.body.archived

  db.prepare(`
    UPDATE cards SET category = ?, title = ?, origin = ?, focus = ?, equipment = ?,
                     duration = ?, items = ?, notes = ?, image = ?, images = ?, archived = ?, updated_at = ?
    WHERE id = ?
  `).run(
    card.category, card.title, card.origin,
    JSON.stringify(card.focus), JSON.stringify(card.equipment),
    card.duration, JSON.stringify(card.items), card.notes,
    card.images[0] || '', JSON.stringify(card.images),
    archiviert ? 1 : 0, now(), id,
  )

  const vorher = rowToCard(existing)
  const details = kartenAenderungen(vorher, card)
  if (!!existing.archived !== archiviert) {
    details.push(archiviert ? 'archiviert' : 'wieder aktiv')
  }
  // Ein Speichern ohne jede Änderung ist keinen Eintrag wert.
  if (details.length) {
    protokolliere({ aktion: 'geaendert', objekt: 'karte', objektId: id, titel: card.title, details })
  }

  res.json(rowToCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(id)))
})

/**
 * In welchen gespeicherten Trainings steckt diese Karte noch? Die Slots liegen
 * als JSON-Text, darum wird in JavaScript verglichen statt in SQL — ein
 * LIKE auf den Text würde bei `cardId: 16` auch `cardId: 162` treffen.
 */
function trainingsMitKarte(cardId) {
  // Auch archivierte zählen — sie können jederzeit zurückgeholt werden und
  // stünden sonst später mit einer Lücke da.
  return db.prepare('SELECT id, name, slots, is_preset, archived FROM trainings').all()
    .filter((row) => {
      let slots
      try { slots = JSON.parse(row.slots) } catch { return false }
      return Array.isArray(slots) && slots.some((s) => Number(s?.cardId) === cardId)
    })
}

/** Karten werden archiviert statt gelöscht — gespeicherte Trainings behalten sie so. */
router.delete('/cards/:id', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Karte nicht gefunden.' })

  // Ohne ?endgueltig=1 bleibt es beim bisherigen Verhalten: nur archivieren.
  if (req.query.endgueltig !== '1') {
    db.prepare('UPDATE cards SET archived = 1, updated_at = ? WHERE id = ?').run(now(), id)
    protokolliere({
      aktion: 'archiviert',
      objekt: 'karte',
      objektId: id,
      titel: existing.title,
      details: ['Aus der Auswahl genommen; gespeicherte Trainings behalten sie.'],
    })
    return res.json({ ok: true, archived: true })
  }

  /*
   * Endgültig löschen. Steckt die Karte noch in Trainings, wird nicht einfach
   * gelöscht: Der Aufrufer bekommt die Namen zurück und muss ausdrücklich
   * bestätigen. Sonst verschwände eine Karte lautlos aus Trainings, die
   * jemand für die Halle vorbereitet hat.
   */
  const betroffen = trainingsMitKarte(id)
  if (betroffen.length && req.query.auchAusTrainings !== '1') {
    return res.status(409).json({
      error: `Diese Karte steckt noch in ${betroffen.length} Training${betroffen.length === 1 ? '' : 's'}.`,
      trainings: betroffen.map((t) => ({
        id: t.id,
        name: t.archived ? `${t.name} (archiviert)` : t.name,
        isPreset: !!t.is_preset,
      })),
    })
  }

  const geleert = []
  for (const training of betroffen) {
    const slots = JSON.parse(training.slots).filter((s) => Number(s?.cardId) !== id)
    db.prepare('UPDATE trainings SET slots = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(slots), now(), training.id)
    if (!slots.length) geleert.push(training.name)
    protokolliere({
      aktion: 'geaendert',
      objekt: 'training',
      objektId: training.id,
      titel: training.name,
      details: [`Nicht mehr dabei: ${existing.title} (Karte endgültig gelöscht)`],
    })
  }

  db.prepare('DELETE FROM cards WHERE id = ?').run(id)
  protokolliere({
    aktion: 'geloescht',
    objekt: 'karte',
    objektId: id,
    titel: existing.title,
    details: [
      `${CATEGORY_LABELS[existing.category] || existing.category} · endgültig gelöscht, nicht archiviert`,
      ...(betroffen.length ? [`Entfernt aus: ${betroffen.map((t) => t.name).join(', ')}`] : []),
    ],
  })
  res.json({ ok: true, deleted: true, ausTrainings: betroffen.length, geleerteTrainings: geleert })
})

/** Eine archivierte Karte zurück in die Auswahl holen. */
router.post('/cards/:id/wiederherstellen', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Karte nicht gefunden.' })
  if (!existing.archived) return res.json(rowToCard(existing))

  // Ein doppelter Titel darf nicht durch die Hintertür entstehen.
  const conflict = findTitleConflict(existing.title, id)
  if (conflict) return res.status(409).json({ error: titleConflictMessage(conflict) })

  db.prepare('UPDATE cards SET archived = 0, updated_at = ? WHERE id = ?').run(now(), id)
  protokolliere({
    aktion: 'wiederhergestellt',
    objekt: 'karte',
    objektId: id,
    titel: existing.title,
    details: ['Aus dem Archiv zurück in die Auswahl.'],
  })
  res.json(rowToCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(id)))
})

/* ---------- Trainings ---------- */

function normalizeSlots(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, GRENZEN.slots)
    .filter((slot) => slot && CATEGORIES.includes(slot.category))
    .map((slot) => ({
      category: slot.category,
      cardId: Number.isFinite(Number(slot.cardId)) ? Number(slot.cardId) : null,
      skipped: Array.isArray(slot.skipped)
        ? [...new Set(slot.skipped.map((n) => Number.parseInt(n, 10)).filter((n) => Number.isInteger(n) && n >= 0))].slice(0, GRENZEN.abgewaehlt)
        : [],
    }))
    .filter((slot) => slot.cardId !== null)
}

router.get('/trainings', requireAuth, (req, res) => {
  const includeArchived = req.query.archived === '1'
  const rows = db.prepare(`
    SELECT * FROM trainings ${includeArchived ? '' : 'WHERE archived = 0'}
    ORDER BY favorite DESC, is_preset DESC, COALESCE(done_at, updated_at) DESC
  `).all()
  res.json(rows.map(rowToTraining))
})

/*
 * Archivieren und Zurückholen. Anders als bei Karten bleibt DELETE hier das
 * endgültige Löschen — das war schon immer so, und ein Gerät mit alter,
 * zwischengespeicherter Fassung der App soll nicht plötzlich etwas anderes
 * tun, als sein Knopf verspricht.
 *
 * Vorlagen-Trainings dürfen archiviert werden (das ist umkehrbar), aber
 * weiterhin nicht gelöscht.
 */
router.post('/trainings/:id/archivieren', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })
  if (existing.archived) return res.json(rowToTraining(existing))

  db.prepare('UPDATE trainings SET archived = 1, updated_at = ? WHERE id = ?').run(now(), id)
  protokolliere({
    aktion: 'archiviert',
    objekt: 'training',
    objektId: id,
    titel: existing.name,
    details: ['Aus der Trainingsliste genommen, aber nicht gelöscht.'],
  })
  res.json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

router.post('/trainings/:id/wiederherstellen', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })
  if (!existing.archived) return res.json(rowToTraining(existing))

  db.prepare('UPDATE trainings SET archived = 0, updated_at = ? WHERE id = ?').run(now(), id)
  protokolliere({
    aktion: 'wiederhergestellt',
    objekt: 'training',
    objektId: id,
    titel: existing.name,
    details: ['Aus dem Archiv zurück in die Trainingsliste.'],
  })
  res.json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

/** Favorit an- oder abschalten. Ohne Angabe im Body wird umgeschaltet. */
router.post('/trainings/:id/favorite', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })

  const gewuenscht = req.body?.favorite === undefined ? !existing.favorite : !!req.body.favorite
  db.prepare('UPDATE trainings SET favorite = ?, updated_at = ? WHERE id = ?')
    .run(gewuenscht ? 1 : 0, now(), id)
  if (!!existing.favorite !== gewuenscht) {
    protokolliere({
      aktion: 'geaendert',
      objekt: 'training',
      objektId: id,
      titel: existing.name,
      details: [gewuenscht ? 'als Favorit markiert' : 'Favorit aufgehoben'],
    })
  }
  res.json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

router.post('/trainings', requireAuth, (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  if (!name) return res.status(400).json({ error: 'Name fehlt.' })
  if (name.length > GRENZEN.name) return res.status(400).json({ error: `Name darf höchstens ${GRENZEN.name} Zeichen haben.` })
  const slots = normalizeSlots(req.body?.slots)
  if (!slots.length) return res.status(400).json({ error: 'Das Training enthält keine Karten.' })

  const ts = now()
  const result = db.prepare('INSERT INTO trainings (name, slots, is_preset, note, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)')
    .run(name, JSON.stringify(slots), String(req.body?.note ?? ''), ts, ts)
  const id = Number(result.lastInsertRowid)
  protokolliere({
    aktion: 'angelegt',
    objekt: 'training',
    objektId: id,
    titel: name,
    details: [`${anzahl(slots.length, 'Karte', 'Karten')}: ${slotTitel(slots).join(', ')}`],
  })
  res.status(201).json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

router.put('/trainings/:id', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })

  const name = String(req.body?.name ?? existing.name).trim()
  if (!name) return res.status(400).json({ error: 'Name fehlt.' })
  if (name.length > GRENZEN.name) return res.status(400).json({ error: `Name darf höchstens ${GRENZEN.name} Zeichen haben.` })
  const slots = req.body?.slots === undefined ? JSON.parse(existing.slots) : normalizeSlots(req.body.slots)

  db.prepare('UPDATE trainings SET name = ?, slots = ?, note = ?, updated_at = ? WHERE id = ?')
    .run(name, JSON.stringify(slots), String(req.body?.note ?? existing.note), now(), id)

  const details = trainingsAenderungen(JSON.parse(existing.slots), slots)
  if (name !== existing.name) details.unshift(`Name: „${existing.name}“ → „${name}“`)
  if (details.length) {
    protokolliere({ aktion: 'geaendert', objekt: 'training', objektId: id, titel: name, details })
  }

  res.json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

router.post('/trainings/:id/done', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })
  const doneAt = req.body?.doneAt === null ? null : now()
  db.prepare('UPDATE trainings SET done_at = ?, updated_at = ? WHERE id = ?').run(doneAt, now(), id)
  protokolliere({
    aktion: doneAt ? 'durchgefuehrt' : 'geaendert',
    objekt: 'training',
    objektId: id,
    titel: existing.name,
    details: doneAt ? [] : ['Vermerk „durchgeführt“ zurückgenommen'],
  })
  res.json(rowToTraining(db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)))
})

/*
 * Auch Vorlagen-Trainings dürfen gelöscht werden. Sie waren früher
 * geschützt, aber wenn alle Trainings aus den Startdaten stammen, hätte der
 * Schutz bedeutet, dass sich überhaupt kein Training löschen lässt. Die Karten bleiben in jedem Fall bestehen; ein
 * gelöschtes Training ist eine Zusammenstellung weniger, kein Inhaltsverlust.
 */
router.delete('/trainings/:id', requireAuth, (req, res) => {
  const id = Number.parseInt(req.params.id, 10)
  const existing = db.prepare('SELECT * FROM trainings WHERE id = ?').get(id)
  if (!existing) return res.status(404).json({ error: 'Training nicht gefunden.' })

  const slots = JSON.parse(existing.slots || '[]')
  db.prepare('DELETE FROM trainings WHERE id = ?').run(id)
  protokolliere({
    aktion: 'geloescht',
    objekt: 'training',
    objektId: id,
    titel: existing.name,
    details: [
      // Beim Löschen sind diese Angaben die einzige Spur, die bleibt.
      ...(existing.is_preset ? [`War eine ${PROFIL.vorlagen.einzahl}.`] : []),
      ...(slots.length ? [`Enthielt: ${slotTitel(slots).join(', ')}`] : []),
      ...(existing.image ? [`Foto der Vorlage: ${existing.image}`] : []),
    ],
  })
  res.json({ ok: true, wasPreset: !!existing.is_preset })
})

/**
 * Wann wurde jede Karte zuletzt tatsächlich trainiert? Wird aus den
 * abgeschlossenen Trainings abgeleitet, damit es keine zweite Wahrheit gibt.
 */
router.get('/card-usage', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT slots, done_at FROM trainings WHERE done_at IS NOT NULL').all()
  const lastUsed = {}
  for (const row of rows) {
    let slots
    try { slots = JSON.parse(row.slots) } catch { continue }
    for (const slot of slots) {
      if (!slot?.cardId) continue
      if (!lastUsed[slot.cardId] || row.done_at > lastUsed[slot.cardId]) lastUsed[slot.cardId] = row.done_at
    }
  }
  res.json(lastUsed)
})

/* ---------- Export ---------- */

router.get('/export/markdown', requireAuth, (req, res) => {
  const cards = db.prepare('SELECT * FROM cards WHERE archived = 0 ORDER BY category, title').all().map(rowToCard)
  const lines = [`# ${PROFIL.name} — Karten`, '', `Export vom ${new Date().toLocaleDateString('de-DE')}`, '']

  for (const category of CATEGORIES) {
    const group = cards.filter((c) => c.category === category)
    if (!group.length) continue
    lines.push(`## ${CATEGORY_LABELS[category]}`, '')
    for (const card of group) {
      lines.push(`### ${card.title}`)
      const meta = [card.origin, `${card.duration} Min`, card.equipment.join(', ')].filter(Boolean)
      if (meta.length) lines.push(`*${meta.join(' · ')}*`, '')
      for (const item of card.items) lines.push(`- ${item}`)
      if (card.notes) lines.push('', `> ${card.notes}`)
      if (card.images.length) lines.push('', `Originalkarte: ${card.images.join(', ')}`)
      lines.push('')
    }
  }

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="trainingskarten.md"')
  res.send(lines.join('\n'))
})

export default router
