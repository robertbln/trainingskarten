/* Offline-Betrieb: Die App soll auch in der Halle mit schlechtem Empfang starten. */

const VERSION = 'tk-v32'
const SHELL = ['/', '/app.js', '/styles.css', '/profil.css', '/icon.svg', '/manifest.webmanifest']
const API_CACHE = ['/api/profil', '/api/cards', '/api/trainings', '/api/card-usage']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Seitenaufrufe: erst Netz, sonst die zwischengespeicherte App
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/').then((hit) => hit || Response.error())),
    )
    return
  }

  // Ausgewählte Daten: erst Netz, bei Ausfall der letzte Stand
  if (API_CACHE.includes(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(VERSION).then((cache) => cache.put(request, copy))
          }
          return response
        })
        .catch(() => caches.match(request).then((hit) => hit || Response.error())),
    )
    return
  }

  if (url.pathname.startsWith('/api/')) return

  // Statische Dateien: aus dem Cache liefern und im Hintergrund auffrischen
  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(VERSION).then((cache) => cache.put(request, copy))
          }
          return response
        })
        .catch(() => hit)
      return hit || network
    }),
  )
})
