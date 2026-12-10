# Tests

Beide Skripte laufen **niemals gegen die Produktivdaten**, sondern gegen eine
Wegwerf-Instanz mit eigenem Passwort. Sie lesen Abschnitte, Schwerpunkte und
Material aus dem Sportprofil und laufen deshalb mit jedem Profil.

## Wegwerf-Instanz starten

Image bauen (aus dem Projektverzeichnis):

```bash
docker compose build
```

**Variante A — leere Datenbank** (wie in der CI): Die App legt die Datenbank
aus dem Profil an (eigenes Profil in `app/seed/`, sonst das Beispielprofil).

```bash
S=/tmp/tk-test && rm -rf $S && mkdir -p $S && chmod 777 $S
```

**Variante B — Kopie der eigenen Datenbank**, um mit echten Daten zu testen.
`DATA_DIR` ist das Datenverzeichnis aus `.env`:

```bash
S=/tmp/tk-test && rm -rf $S && mkdir -p $S && chmod 777 $S
DATA_DIR=$(grep '^DATA_DIR=' .env | cut -d= -f2-)
python3 -c "
import sqlite3
src=sqlite3.connect('$DATA_DIR/app.db')
dst=sqlite3.connect('$S/app.db'); src.backup(dst); dst.close(); src.close()"
chmod -R 777 $S
```

Wichtig: die Datenbank per `.backup()` kopieren, **nicht** mit `cp` — im
WAL-Modus fehlen sonst die zuletzt eingearbeiteten Änderungen.

Dann starten:

```bash
docker rm -f tk-test 2>/dev/null
docker run -d --name tk-test -p 127.0.0.1:8199:8080 \
  -e APP_PASSWORD=testpasswort123 -e FORCE_PASSWORD_RESET=1 -e COOKIE_INSECURE=1 \
  -v $S:/data \
  trainingskarten:latest
```

Ein eigenes Profil außerhalb des Images lässt sich mit
`-e PROFIL_DIR=/profil -v /pfad/zum/profil:/profil:ro` testen.

Nach einem `docker build` die Testinstanz **neu erzeugen**
(`docker rm -f` + `docker run`). Ein `docker restart` behält das alte Image
und täuscht bestandene Tests vor.

## Ausführen

Aus dem Verzeichnis `tests/` heraus:

```bash
# Sicherheitstest — braucht nur die Python-Standardbibliothek, läuft direkt
APP_PASSWORD=testpasswort123 TEST_URL=http://127.0.0.1:8199 \
  python3 -I sicherheitstest.py

# Funktionstest — braucht Playwright + Chromium, daher im offiziellen Image
mkdir -p /tmp/shots
docker run --rm --network host \
  -e APP_PASSWORD=testpasswort123 -e TEST_URL=http://127.0.0.1:8199 \
  -v $PWD/funktionstest.py:/t.py:ro -v /tmp/shots:/out \
  mcr.microsoft.com/playwright/python:v1.49.0-noble \
  sh -c 'pip install -q playwright==1.49.0 && python3 /t.py'
```

Das Image bringt Chromium und alle Systembibliotheken mit, aber **nicht** das
Python-Paket `playwright` — daher das `pip install`. Dessen Version muss zum
Image-Tag passen (hier beide 1.49.0), sonst findet Playwright den Browser nicht.
Screenshots landen in `/tmp/shots`.

## Aufräumen

```bash
docker rm -f tk-test && rm -rf /tmp/tk-test
```
