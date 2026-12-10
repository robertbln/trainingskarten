import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

/*
 * Anmeldevorgänge in einer eigenen Datei mitschreiben.
 *
 * Bisher standen sie nur auf der Konsole, also im Docker-Protokoll. Das ist
 * auf 3 × 10 MB begrenzt und teilt sich den Platz mit allem anderen — nach
 * einem Scan-Sturm ist der ruhige Alltag davor verdrängt. Eine eigene Datei
 * enthält ausschließlich Anmeldungen und reicht damit über Monate zurück.
 *
 * Sie liegt neben der Datenbank im eingehängten Verzeichnis /data und
 * übersteht daher ein `docker compose up --force-recreate`. Die Konsole
 * bekommt weiterhin dieselben Zeilen, damit `docker logs … | grep '[login]'`
 * und alles, was daran hängt, unverändert funktioniert.
 */

const DB_PATH = process.env.DB_PATH || '/data/app.db'
const PFAD = process.env.LOGIN_LOG || join(dirname(DB_PATH), 'login.log')

/*
 * Rotation im Eigenbau statt logrotate: Die Datei liegt im Container-Volume,
 * und logrotate auf dem Host müsste dem Dienst ein Signal schicken, das er
 * nicht kennt. Bei jedem Schreibvorgang wird geöffnet und wieder geschlossen,
 * darum genügt hier ein Umbenennen — der nächste Eintrag legt neu an.
 */
const MAX_BYTES = 512 * 1024
const ARCHIVE = 3

/** Zeitstempel in Ortszeit mit Offset — passt zum Apache-Zugriffsprotokoll. */
const ZEIT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: process.env.TZ || 'Europe/Berlin',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false, timeZoneName: 'longOffset',
})

// "2026-09-06 15:28:07 GMT+02:00" → "2026-09-06 15:28:07+02:00"
const zeitstempel = () => ZEIT.format(new Date()).replace(' GMT', '')

/**
 * Fremdtext (Adresse, Browserkennung, Fehlergrund) landet in einer Zeile, die
 * später zeilenweise gelesen wird. Zeilenumbrüche und Anführungszeichen
 * müssen deshalb raus, sonst könnte ein Aufrufer eigene Zeilen unterschieben.
 */
function sauber(wert, maxLaenge) {
  return String(wert ?? '')
    .replace(/[\r\n\t"\\]/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, maxLaenge)
}

function rotiereWennVoll() {
  let groesse
  try {
    groesse = statSync(PFAD).size
  } catch {
    return // gibt es noch nicht — der erste Eintrag legt sie an
  }
  if (groesse < MAX_BYTES) return
  try {
    for (let i = ARCHIVE - 1; i >= 1; i--) {
      if (existsSync(`${PFAD}.${i}`)) renameSync(`${PFAD}.${i}`, `${PFAD}.${i + 1}`)
    }
    renameSync(PFAD, `${PFAD}.1`)
  } catch (err) {
    console.warn(`[login] Protokolldatei nicht rotiert: ${err.message}`)
  }
}

let schreibfehlerGemeldet = false

/**
 * Schreibt einen Anmeldevorgang auf die Konsole und in die Protokolldatei.
 *
 * @param {import('express').Request} req  Anfrage, liefert Adresse und Browserkennung
 * @param {string} ereignis  erfolgreich | fehlgeschlagen | gesperrt | abgemeldet | …
 * @param {string} [zusatz]  weitere Felder in der Form `schluessel=wert`
 */
export function protokolliereAnmeldung(req, ereignis, zusatz = '') {
  const ip = sauber(req?.ip, 45) || 'unbekannt'
  const zeile = `[login] ${ereignis} ip=${ip}${zusatz ? ` ${zusatz}` : ''}`

  // Auf der Konsole ohne Browserkennung: dort stört sie beim Überfliegen,
  // in der Datei ist sie das, was einen Angreifer wiedererkennbar macht.
  if (ereignis === 'erfolgreich' || ereignis === 'abgemeldet') console.log(zeile)
  else console.warn(zeile)

  const ua = sauber(req?.headers?.['user-agent'], 160) || '-'
  const dateizeile = `${zeitstempel()} ${ereignis} ip=${ip}${zusatz ? ` ${zusatz}` : ''} ua="${ua}"\n`

  try {
    rotiereWennVoll()
    // 600 wie die Datenbank daneben: die Zeilen nennen Adressen und
    // Browserkennungen, das geht keinen anderen lokalen Benutzer an.
    appendFileSync(PFAD, dateizeile, { mode: 0o600 })
    schreibfehlerGemeldet = false
  } catch (err) {
    // Eine nicht schreibbare Protokolldatei darf niemanden aussperren. Einmal
    // melden genügt, sonst füllt derselbe Fehler das Docker-Protokoll.
    if (!schreibfehlerGemeldet) {
      console.warn(`[login] Protokolldatei ${PFAD} nicht beschreibbar: ${err.message}`)
      schreibfehlerGemeldet = true
    }
  }
}

/** Für die Startmeldung: wohin geschrieben wird. */
export const anmeldelogPfad = () => PFAD
