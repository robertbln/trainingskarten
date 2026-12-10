import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto'
import { getSetting, setSetting } from './db.js'

const COOKIE = 'kgt_session'
const MAX_AGE_DAYS = 30
const SCRYPT_KEYLEN = 64

/* ---------- Passwort ---------- */

export function hashPassword(password) {
  const salt = randomBytes(16)
  const key = scryptSync(password, salt, SCRYPT_KEYLEN)
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`
}

export function verifyPassword(password, stored) {
  if (!stored) return false
  const [alg, saltHex, keyHex] = stored.split('$')
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false
  const expected = Buffer.from(keyHex, 'hex')
  let actual
  try {
    actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  } catch {
    return false
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/**
 * Beim allerersten Start wird das Passwort aus APP_PASSWORD übernommen.
 * Danach ist die Datenbank führend — die Umgebungsvariable überschreibt
 * ein in der App geändertes Passwort nicht. Zum Zurücksetzen:
 * APP_PASSWORD neu setzen und FORCE_PASSWORD_RESET=1 einmalig mitgeben.
 */
export function initPassword() {
  const envPassword = process.env.APP_PASSWORD
  const existing = getSetting('password_hash')

  if (existing && process.env.FORCE_PASSWORD_RESET !== '1') return { created: false }
  if (!envPassword) {
    if (existing) return { created: false }
    throw new Error('Kein Passwort gesetzt: Umgebungsvariable APP_PASSWORD fehlt beim ersten Start.')
  }
  if (envPassword.length < 8) {
    throw new Error('APP_PASSWORD ist zu kurz (mindestens 8 Zeichen).')
  }
  setSetting('password_hash', hashPassword(envPassword))
  return { created: true, reset: !!existing }
}

export function changePassword(oldPassword, newPassword) {
  if (!verifyPassword(oldPassword, getSetting('password_hash'))) {
    return { ok: false, error: 'Altes Passwort stimmt nicht.' }
  }
  if (!newPassword || newPassword.length < 8) {
    return { ok: false, error: 'Neues Passwort muss mindestens 8 Zeichen haben.' }
  }
  setSetting('password_hash', hashPassword(newPassword))
  setSetting('session_secret', randomBytes(32).toString('hex')) // meldet alle Geräte ab
  return { ok: true }
}

export function checkPassword(password) {
  return verifyPassword(password || '', getSetting('password_hash'))
}

/* ---------- Session-Token ---------- */

function secret() {
  let value = getSetting('session_secret')
  if (!value) {
    value = randomBytes(32).toString('hex')
    setSetting('session_secret', value)
  }
  return value
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const mac = createHmac('sha256', secret()).update(body).digest('base64url')
  return `${body}.${mac}`
}

function unsign(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null
  const [body, mac] = token.split('.')
  const expected = createHmac('sha256', secret()).update(body).digest('base64url')
  const a = Buffer.from(mac || '')
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!payload.exp || payload.exp < Date.now()) return null
    return payload
  } catch {
    return null
  }
}

function parseCookies(header) {
  const out = {}
  for (const part of (header || '').split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim())
  }
  return out
}

export function issueSession(res) {
  const maxAge = MAX_AGE_DAYS * 24 * 60 * 60 * 1000
  const token = sign({ iat: Date.now(), exp: Date.now() + maxAge })
  const secure = process.env.COOKIE_INSECURE === '1' ? '' : '; Secure'
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAge / 1000)}${secure}`)
}

export function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
}

export function isAuthenticated(req) {
  return !!unsign(parseCookies(req.headers.cookie)[COOKIE])
}

export function requireAuth(req, res, next) {
  if (isAuthenticated(req)) return next()
  res.status(401).json({ error: 'Nicht angemeldet' })
}

/* ---------- Schutz gegen Durchprobieren ---------- */

/*
 * Die Fehlversuche liegen in der Datenbank, nicht nur im Arbeitsspeicher.
 * Sonst wäre die Sperre nach jedem Neustart des Containers aufgehoben —
 * und neu ausgeliefert wird durchaus häufig.
 */
const WINDOW_MS = 15 * 60 * 1000
const MAX_ATTEMPTS = 10
const ATTEMPTS_KEY = 'login_attempts'

function ladeVersuche() {
  try {
    const roh = JSON.parse(getSetting(ATTEMPTS_KEY) || '{}')
    const cutoff = Date.now() - WINDOW_MS
    // Abgelaufenes gleich beim Laden aussortieren
    return new Map(Object.entries(roh).filter(([, e]) => e && e.first > cutoff))
  } catch {
    return new Map()
  }
}

const attempts = ladeVersuche()

function sichereVersuche() {
  try {
    setSetting(ATTEMPTS_KEY, JSON.stringify(Object.fromEntries(attempts)))
  } catch (err) {
    console.error('[login] Fehlversuche konnten nicht gesichert werden:', err.message)
  }
}

/** Anzahl der Fehlversuche im laufenden Zeitfenster. */
export function failedCount(ip) {
  const entry = attempts.get(ip)
  if (!entry || Date.now() - entry.first > WINDOW_MS) return 0
  return entry.count
}

export function loginAllowed(ip) {
  const entry = attempts.get(ip)
  if (!entry) return true
  if (Date.now() - entry.first > WINDOW_MS) {
    attempts.delete(ip)
    sichereVersuche()
    return true
  }
  return entry.count < MAX_ATTEMPTS
}

export function noteFailedLogin(ip) {
  const entry = attempts.get(ip)
  if (!entry || Date.now() - entry.first > WINDOW_MS) {
    attempts.set(ip, { first: Date.now(), count: 1 })
  } else {
    entry.count += 1
  }
  sichereVersuche()
  return attempts.get(ip).count
}

export function clearLoginAttempts(ip) {
  if (attempts.delete(ip)) sichereVersuche()
}

export const maxAttempts = () => MAX_ATTEMPTS

/** Sekunden, bis die Sperre dieser Adresse von selbst abläuft. */
export function retryAfterSeconds(ip) {
  const entry = attempts.get(ip)
  if (!entry) return 0
  const rest = entry.first + WINDOW_MS - Date.now()
  return rest > 0 ? Math.ceil(rest / 1000) : 0
}

// Alte Einträge gelegentlich aufräumen, damit die Liste nicht wächst.
setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS
  let entfernt = false
  for (const [ip, entry] of attempts) {
    if (entry.first < cutoff) { attempts.delete(ip); entfernt = true }
  }
  if (entfernt) sichereVersuche()
}, WINDOW_MS).unref()
