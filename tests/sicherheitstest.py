#!/usr/bin/env python3
"""
Sicherheitsprüfung der Trainingskarten-App.

Läuft gegen eine Wegwerf-Instanz (siehe README.md), niemals gegen die
Produktivdaten — es werden Karten angelegt und Passwörter geändert.

    TEST_URL=http://127.0.0.1:8199 APP_PASSWORD=testpasswort123 python3 sicherheitstest.py
"""
import base64, hashlib, hmac, http.cookiejar, json, os, time
import urllib.error, urllib.request

URL = os.environ.get('TEST_URL', 'http://127.0.0.1:8199')
PW = os.environ.get('APP_PASSWORD', 'testpasswort123')

bestanden, durchgefallen = [], []


def pruefe(name, bedingung, detail=''):
    (bestanden if bedingung else durchgefallen).append(name)
    print(f'  {"OK " if bedingung else "!! "} {name}{" — " + str(detail) if detail else ""}')


def ruf(pfad, daten=None, methode=None, kopf=None, opener=None):
    """Gibt (Status, Rumpf) zurück, ohne bei Fehlercodes zu werfen."""
    k = {'Content-Type': 'application/json'} if daten is not None else {}
    k.update(kopf or {})
    r = urllib.request.Request(URL + pfad, json.dumps(daten).encode() if daten is not None else None,
                               k, method=methode)
    o = opener or urllib.request.build_opener()
    try:
        a = o.open(r)
        roh = a.read()
    except urllib.error.HTTPError as e:
        roh, a = e.read(), e
    try:
        return a.status if hasattr(a, 'status') else a.code, json.loads(roh or b'{}')
    except ValueError:
        return (a.status if hasattr(a, 'status') else a.code), roh[:200]


# Ein gültiger Abschnitt aus dem Sportprofil. Fest „technik“ einzutragen wäre
# gefährlich: Fehlt der Abschnitt im Profil, kämen die Größenprüfungen unten
# mit 400 „Unbekannte Kategorie“ zurück — und gälten fälschlich als bestanden.
_, _profil = ruf('/api/profil')
ABSCHNITT = _profil['abschnitte'][-1]['key']


def sitzung():
    cj = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj)), cj


print('=== 1. Zugriff ohne Anmeldung ===')
for pfad in ('/api/cards', '/api/trainings', '/api/card-usage', '/api/images',
             '/api/images/IMG_3009.jpg', '/api/export/markdown', '/api/logbuch'):
    code, _ = ruf(pfad)
    pruefe(f'{pfad} verlangt Anmeldung', code == 401, code)
for methode, pfad in (('PUT', '/api/cards/1'), ('DELETE', '/api/cards/1'),
                      ('POST', '/api/trainings/1/favorite'), ('POST', '/api/password')):
    code, _ = ruf(pfad, {} if methode != 'DELETE' else None, methode)
    pruefe(f'{methode} {pfad} verlangt Anmeldung', code == 401, code)

print('\n=== 2. Sitzungstoken ===')
op, cj = sitzung()
ruf('/api/login', {'password': PW}, opener=op)
echt = next((c.value for c in cj if c.name == 'kgt_session'), '')
pruefe('echtes Token wird angenommen', ruf('/api/cards', opener=op)[0] == 200)
rumpf, sig = echt.split('.', 1)
faelle = {
    'veränderte Signatur': f'{rumpf}.AAAA{sig[4:]}',
    'veränderter Rumpf': base64.urlsafe_b64encode(
        json.dumps({'iat': 1, 'exp': 99999999999999}).encode()).decode().rstrip('=') + '.' + sig,
    'ohne Signatur': rumpf,
    'leer': '',
    'nur ein Punkt': '.',
    'abgelaufen': base64.urlsafe_b64encode(
        json.dumps({'iat': 1, 'exp': int(time.time() * 1000) - 1000}).encode()).decode().rstrip('=') + '.' + sig,
}
for name, tok in faelle.items():
    code, _ = ruf('/api/cards', kopf={'Cookie': f'kgt_session={tok}'})
    pruefe(f'Token abgewiesen: {name}', code == 401, code)

print('\n=== 3. Pfadausbruch bei Bildern ===')
for pfad in ('..%2F..%2Fdata%2Fapp.db', '....//app.db', '%2e%2e%2fapp.db',
             'IMG_3009.jpg%00.txt', '/etc/passwd'):
    code, rumpf = ruf(f'/api/images/{pfad}', opener=op)
    ist_db = isinstance(rumpf, bytes) and rumpf[:6] == b'SQLite'
    pruefe(f'kein Ausbruch: {pfad}', code == 404 and not ist_db, code)

print('\n=== 4. Mass Assignment ===')
code, t = ruf('/api/trainings', {'name': 'Sicherheitstest Mass Assignment',
                                 'slots': [{'category': ABSCHNITT, 'cardId': 1, 'skipped': []}],
                                 'id': 9999, 'isPreset': True, 'is_preset': 1, 'favorite': 1}, opener=op)
pruefe('id nicht setzbar', t.get('id') != 9999, t.get('id'))
pruefe('isPreset nicht setzbar', t.get('isPreset') is False, t.get('isPreset'))
pruefe('favorite nicht setzbar', t.get('favorite') is False, t.get('favorite'))
if t.get('id'):
    ruf(f'/api/trainings/{t["id"]}', None, 'DELETE', opener=op)

print('\n=== 5. Eingabegrenzen ===')
grenzfaelle = [
    ('Titel zu lang', {'category': ABSCHNITT, 'title': 'A' * 500, 'duration': 10, 'items': ['x']}),
    ('zu viele Übungen', {'category': ABSCHNITT, 'title': 'Sic-Test-1', 'duration': 10, 'items': ['x'] * 200}),
    ('Übung zu lang', {'category': ABSCHNITT, 'title': 'Sic-Test-2', 'duration': 10, 'items': ['B' * 5000]}),
    ('Hinweis zu lang', {'category': ABSCHNITT, 'title': 'Sic-Test-3', 'duration': 10, 'items': ['x'], 'notes': 'C' * 5000}),
    ('Dauer negativ', {'category': ABSCHNITT, 'title': 'Sic-Test-4', 'duration': -1, 'items': ['x']}),
    ('unbekannte Kategorie', {'category': 'quatsch', 'title': 'Sic-Test-5', 'duration': 10, 'items': ['x']}),
]
for name, daten in grenzfaelle:
    code, _ = ruf('/api/cards', daten, opener=op)
    pruefe(f'abgewiesen: {name}', code == 400, code)
code, _ = ruf('/api/cards', {'category': ABSCHNITT, 'title': 'Sic-Test-zu-gross',
                             'duration': 10, 'items': ['D' * 300000]}, opener=op)
pruefe('zu großer Rumpf ergibt 413', code == 413, code)
code, _ = ruf('/api/login', kopf={'Content-Type': 'application/json'}, methode='POST')
pruefe('leerer Rumpf ergibt keinen 500', code != 500, code)

print('\n=== 6. CSRF ===')
for typ in ('text/plain', 'application/x-www-form-urlencoded'):
    r = urllib.request.Request(URL + '/api/cards',
                               json.dumps({'category': ABSCHNITT, 'title': 'CSRF', 'duration': 10, 'items': ['x']}).encode(),
                               {'Content-Type': typ}, method='POST')
    try:
        code = op.open(r).status
    except urllib.error.HTTPError as e:
        code = e.code
    pruefe(f'einfache Anfrage abgewiesen ({typ})', code >= 400, code)
for pfad in ('/api/trainings/1/favorite', '/api/logout'):
    code, _ = ruf(pfad, opener=op)
    pruefe(f'keine Zustandsänderung per GET: {pfad}', code == 404, code)

print('\n=== 7. Unbekannte Pfade ===')
for pfad in ('/.env', '/app.db', '/package.json', '/src/api.js'):
    code, _ = ruf(pfad)
    pruefe(f'{pfad} ergibt 404', code == 404, code)

print('\n=== 8. Zeitverhalten beim Passwortvergleich ===')
def dauer(pw, ip):
    t = time.perf_counter()
    ruf('/api/login', {'password': pw}, kopf={'X-Forwarded-For': ip})
    return (time.perf_counter() - t) * 1000

# Verglichen wird die SCHNELLSTE von 15 Antworten je Fall, nicht der Median:
# Last auf dem Rechner (anderer Container, CI-Runner) kann eine Antwort nur
# verlangsamen, nie beschleunigen. Das Minimum zeigt also die reine
# Rechenzeit — und genau dort säße ein Zeitleck. Der Median schwankte unter
# Last um 10–15 ms und ließ den Test grundlos scheitern.
#
# Bis zu drei Durchläufe: Ein echtes Zeitleck zeigt sich in jedem Durchlauf,
# zufälliges Rauschen nicht. Jede Messung nutzt eine eigene Adresse, damit
# die Sperre nach Fehlversuchen nicht greift und die Messung verfälscht.
spannen = []
for versuch in range(3):
    schnellste = {}
    for i, (name, pw) in enumerate([('völlig falsch', 'a' * 16),
                                    ('erstes Zeichen richtig', PW[0] + 'X' * 15),
                                    ('bis auf letztes Zeichen', PW[:-1] + 'X')]):
        schnellste[name] = min(dauer(pw, f'203.{versuch}.{i}.{n + 1}') for n in range(15))
    spannen.append(max(schnellste.values()) - min(schnellste.values()))
    if spannen[-1] < 25:
        break
pruefe('kein verwertbarer Zeitunterschied', spannen[-1] < 25,
       'Spanne ' + ' / '.join(f'{s:.1f}' for s in spannen) + ' ms')

print('\n=== 9. Sitzungsende beim Passwortwechsel ===')
a, _ = sitzung(); ruf('/api/login', {'password': PW}, opener=a)
b, _ = sitzung(); ruf('/api/login', {'password': PW}, opener=b)
neu = PW + 'neu'
ruf('/api/password', {'oldPassword': PW, 'newPassword': neu}, opener=a)
pruefe('eigene Sitzung beendet', ruf('/api/cards', opener=a)[0] == 401)
pruefe('andere Sitzung ebenfalls beendet', ruf('/api/cards', opener=b)[0] == 401)
pruefe('altes Passwort ungültig', ruf('/api/login', {'password': PW})[0] == 401)
c, _ = sitzung()
pruefe('neues Passwort gültig', ruf('/api/login', {'password': neu}, opener=c)[0] == 200)
ruf('/api/password', {'oldPassword': neu, 'newPassword': PW}, opener=c)   # zurücksetzen

print(f'\n{"=" * 46}')
print(f'  bestanden:    {len(bestanden)}')
print(f'  durchgefallen: {len(durchgefallen)}')
for d in durchgefallen:
    print(f'    !! {d}')
raise SystemExit(1 if durchgefallen else 0)
