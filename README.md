# Trainingskarten

Web-App, um Trainingskarten zu einem Training zusammenzustellen, zu würfeln
und durchzuführen — für jede Sportart. Welche Abschnitte ein Training hat
(z. B. Aufwärmen, Hauptteil, Cooldown), welche Schwerpunkte und welches
Material es gibt, legt ein **Sportprofil** fest, nicht der Code. Karten lassen
sich in der App anlegen, bearbeiten und archivieren; ein Logbuch zeigt die
Änderungen.

<p align="center">
  <img src="docs/screenshots/1-zusammenstellen.png" width="250" alt="Training zusammenstellen: gewürfelte Karten je Abschnitt">
  <img src="docs/screenshots/2-karten.png" width="250" alt="Kartenübersicht nach Abschnitten">
  <img src="docs/screenshots/3-trainingsmodus.png" width="250" alt="Trainingsmodus mit Timer und abhakbaren Übungen">
</p>
<p align="center"><sub>Zusammenstellen · Karten · Trainingsmodus — mit dem Beispielprofil</sub></p>

- Node.js 24, Express 4, SQLite über das eingebaute `node:sqlite`
- keine Build-Schritte, keine Frontend-Abhängigkeiten
- Zugang über ein einzelnes Passwort
- läuft offline weiter (Service Worker), z. B. in der Halle ohne Empfang

## Starten

```bash
echo "APP_PASSWORD=ein-sicheres-passwort" > .env
chmod 600 .env
mkdir -p data images && sudo chown 1000:1000 data   # Container läuft als UID 1000
docker compose up -d --build
```

Die App ist dann unter `http://127.0.0.1:8123` erreichbar — nach außen am
besten über einen Reverse Proxy mit HTTPS. Weitere Einstellungen in `.env`
(alle optional):

| Variable | Standard | Bedeutung |
|---|---|---|
| `CONTAINER_NAME` | `trainingskarten` | Name des Containers |
| `HOST_PORT` | `8123` | Port auf `127.0.0.1` |
| `DATA_DIR` | `./data` | Datenbank und Anmeldeprotokoll |
| `IMAGES_DIR` | `./images` | Fotos der Originalkarten (nur lesend) |
| `PROFIL_DIR` | — | eigenes Sportprofil, siehe unten |

`APP_PASSWORD` gilt nur beim allerersten Start; danach lässt sich das Passwort
in der App ändern. Zurücksetzen: neues `APP_PASSWORD` eintragen und einmalig
mit `FORCE_PASSWORD_RESET=1` starten.

## Sportprofil

Ein Profil ist ein Verzeichnis mit drei Dateien:

| Datei | Inhalt |
|---|---|
| `profil.json` | Name, Symbol, Abschnitte, Schwerpunkte, Material, Abkürzungen |
| `cards.json` | Startkarten — damit wird eine **leere** Datenbank befüllt |
| `presets.json` | optional: fertige Trainings aus diesen Karten |

Welches Profil gilt:

1. das Verzeichnis in der Umgebungsvariable `PROFIL_DIR`, falls gesetzt
2. `app/seed/`, falls dort eine `profil.json` liegt — für das eigene Profil,
   absichtlich nicht im Repository
3. sonst das Beispielprofil `app/seed-beispiel/`

Ein Profil kann man z. B. als Volume einhängen:

```yaml
    environment:
      PROFIL_DIR: /profil
    volumes:
      - ./mein-profil:/profil:ro
```

### `profil.json`

```json
{
  "name": "Schwimmtraining",
  "symbol": "🏊",
  "abschnitte": [
    { "key": "einschwimmen", "label": "Einschwimmen" },
    { "key": "hauptserie",   "label": "Hauptserie", "farbe": "#d0342c" },
    { "key": "ausschwimmen", "label": "Ausschwimmen" }
  ],
  "schwerpunkte": [ { "key": "kraul", "label": "Kraul" } ],
  "material":     [ { "key": "pullbuoy", "label": "Pull-Buoy" } ],
  "abkuerzungen": [ { "kurz": "GA1", "lang": "Grundlagenausdauer 1" } ],
  "vorlagen": { "einzahl": "Vorlage", "mehrzahl": "Vorlagen" }
}
```

- **abschnitte** (1–12): Reihenfolge = Ablauf eines Trainings. Jeder Abschnitt
  bekommt automatisch eine Farbe aus der Palette; `farbe` überschreibt sie.
- **schwerpunkte**, **material**, **abkuerzungen**, **vorlagen**: optional.
- `key`: nur `a–z`, `0–9` und `-`. Die Beschriftung (`label`) lässt sich
  jederzeit ändern. Den **Schlüssel nicht**: Er steht in der Datenbank an jeder
  Karte. Karten mit einem Abschnitt, den das Profil nicht kennt, meldet die App
  beim Start als Warnung im Log.
- Ein fehlerhaftes Profil verhindert den Start, mit einer genauen Meldung, was
  nicht stimmt.
- Profiländerungen wirken nach einem Neustart des Containers.

## Beispielprofil und Quellen

Das Beispielprofil in `app/seed-beispiel/` ist sportartneutral. Seine zehn
Karten stammen **nicht** aus eigenen Trainingskarten, sondern wurden aus
allgemein zugänglichen Empfehlungen zum Trainingsaufbau zusammengestellt. An
jeder Karte steht unter „Hinweis“ die Quelle; wo es keine einzelne gibt, ist
sie als allgemeine Trainingspraxis gekennzeichnet.

| Karten | Grundlage | Quelle |
|---|---|---|
| Einlaufen, Aktivierung, Lauf-ABC | Aufwärmen nach RAMP (Ian Jeffreys): Raise, Activate, Mobilise, Potentiate | [Human Kinetics: The RAMP System](https://us.humankinetics.com/blogs/strength-conditioning-fitness/the-ramp-system), [Science for Sport: Warm-ups](https://www.scienceforsport.com/warm-ups/) |
| Dynamische Mobilisation | vor der Belastung dynamisch statt lang gehaltener Dehnungen | [Übersichtsarbeit (PubMed Central)](https://pmc.ncbi.nlm.nih.gov/articles/PMC8340604) |
| Statisches Dehnen | statisch erst nach der Belastung; fördert Beweglichkeit, kaum Verletzungsschutz | [Übersichtsarbeit (PubMed Central)](https://pmc.ncbi.nlm.nih.gov/articles/PMC8340604), [Cleveland Clinic](https://health.clevelandclinic.org/stretch-before-or-after-workout) |
| Technik nach Ganz-Teil-Ganz | erst ganz, dann in Teilen, dann wieder ganz üben | [Human Kinetics: Whole versus part practice](https://us.humankinetics.com/blogs/excerpt/when-to-teach-whole-versus-part-practice) |
| Technik unter wechselnden Bedingungen | variables Üben fördert die Übertragung auf neue Situationen | [Metaanalyse zu Contextual Interference, 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11349744) |
| Reaktionsstarts, Intervalle, Auslaufen | allgemeine Trainingspraxis | — |

Die Karten sind Anregungen zum Ausprobieren, keine medizinische Beratung.

## Tests

Funktions- und Sicherheitstest, siehe [tests/README.md](tests/README.md). Beide
lesen Abschnitte, Schwerpunkte und Material aus dem Profil und laufen deshalb
mit jedem Profil. Die CI (`.github/workflows/ci.yml`) baut das Image, startet
es mit dem Beispielprofil und führt beide Tests sowie `npm audit` aus — bei
jedem Push und zusätzlich wöchentlich.
