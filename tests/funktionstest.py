import os, sys
from playwright.sync_api import sync_playwright, expect

URL = os.environ.get("TEST_URL", "http://127.0.0.1:8199")
PW = os.environ["APP_PASSWORD"]
OUT = "/out"
errors = []
step = 0

# Schritt 2 meldet sich absichtlich falsch an; das 401 in der Browserkonsole
# ist dort erwartet und kein Mangel. Nur in diesem Fenster wird es geschluckt.
erwartetes_401 = [False]

def konsole(m):
    if m.type != "error":
        return
    if erwartetes_401[0] and "401" in m.text:
        return
    errors.append(f"console.{m.type}: {m.text}")

def shot(page, name):
    global step
    step += 1
    page.screenshot(path=f"{OUT}/{step:02d}-{name}.png")
    print(f"  [screenshot] {step:02d}-{name}.png")

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    page = ctx.new_page()
    page.on("console", konsole)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))

    print("1. Anmeldeseite")
    page.goto(URL, wait_until="networkidle")
    assert page.locator("#login-form").is_visible(), "Login-Formular fehlt"
    shot(page, "login")

    print("2. Falsches Passwort")
    erwartetes_401[0] = True
    page.fill("input[name=password]", "falschesPasswort")
    page.click("button[type=submit]")
    page.wait_for_selector(".login .error", timeout=5000)
    assert "stimmt nicht" in page.inner_text(".login .error")
    page.wait_for_timeout(300)   # die Konsolenmeldung trifft kurz verzögert ein
    erwartetes_401[0] = False

    print("3. Anmelden")
    page.fill("input[name=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".nav", timeout=8000)
    page.click("[data-act=nav][data-view=builder]")   # Startseite ist jetzt „Trainings"
    page.wait_for_selector(".slots", timeout=8000)
    profil = page.evaluate("async () => (await fetch('/api/profil')).json()")
    abschnitte = profil["abschnitte"]
    assert page.locator(".slot").count() == len(abschnitte), \
        f"es müssen {len(abschnitte)} Slots sein (Abschnitte laut Profil)"
    print(f"   Profil „{profil['name']}“: {len(abschnitte)} Abschnitte")
    # Ohne geladenes Training gibt es kein „Training archivieren"
    assert page.locator(".mini-btn[data-act=archive-training]").count() == 0, \
        "Archivieren erscheint im Builder, obwohl kein Training geladen ist"
    shot(page, "builder-leer")

    print("4. Würfeln")
    page.click("[data-act=roll]")
    page.wait_for_timeout(400)
    filled = page.locator(".slot .slot-title").count()
    assert filled == len(abschnitte), f"nach dem Würfeln sollten {len(abschnitte)} Karten stehen, es sind {filled}"
    summary = page.inner_text(".summary")
    print("   Zusammenfassung:", summary.replace("\n", " | "))
    import re as _re
    minuten = int(_re.search(r"(\d+)\s*Min", summary).group(1))
    assert minuten > 0, f"Gesamtdauer ist {minuten} Min"
    print(f"   Gesamtdauer: {minuten} Min")
    shot(page, "builder-gewuerfelt")

    print("5. Karte festhalten und neu würfeln")
    first_title = page.locator(".slot .slot-title").first.inner_text()
    page.locator(".slot [data-act=lock]").first.click()
    page.wait_for_timeout(200)
    page.click("[data-act=roll]")
    page.wait_for_timeout(400)
    assert page.locator(".slot .slot-title").first.inner_text() == first_title, "gesperrte Karte wurde überschrieben"
    print("   gesperrte Karte blieb:", first_title)

    print("6. Übung abwählen")
    before = page.locator('.slot').first.locator('.items [data-on=true]').count()
    page.locator(".slot").first.locator(".items button").first.click()
    page.wait_for_timeout(300)
    after = page.locator('.slot').first.locator('.items [data-on=true]').count()
    assert after == before - 1, f"Abwählen wirkte nicht ({before} -> {after})"
    print(f"   aktive Übungen {before} -> {after}")
    page.locator(".slot").first.locator(".items button").first.click()  # wieder aktivieren
    page.wait_for_timeout(300)
    assert page.locator('.slot').first.locator('.items [data-on=true]').count() == before

    print("7. Kartenauswahl öffnen und tauschen")
    # Den Abschnitt mit den meisten Karten nehmen — die Suche unten lässt sich
    # nur prüfen, wenn mehr als eine Karte zur Auswahl steht.
    slot_nr = page.evaluate("""async () => {
        const p = await (await fetch('/api/profil')).json()
        const karten = await (await fetch('/api/cards')).json()
        const n = p.abschnitte.map((a) => karten.filter((k) => k.category === a.key).length)
        return n.indexOf(Math.max(...n)) }""")
    page.locator(".slot").nth(slot_nr).locator(".slot-title").click()
    page.wait_for_selector("#picker-list .row", timeout=5000)
    count = page.locator("#picker-list .row").count()
    print(f"   {count} Karten im Abschnitt „{abschnitte[slot_nr]['label']}“ zur Auswahl")
    shot(page, "kartenauswahl")
    # Suchbegriff aus dem Titel der ersten Karte — unabhängig vom Inhalt.
    suchwort = max(page.locator("#picker-list .row h3").first.inner_text().split(), key=len).strip("★ ")
    page.fill("#picker-search", suchwort)
    page.wait_for_timeout(300)
    assert page.locator("#picker-list .row").count() < count, "Suche filtert nicht"
    page.locator("#picker-list .row").first.click()
    page.wait_for_timeout(300)
    assert not page.locator(".sheet").count(), "Auswahl schließt sich nicht"
    print("   gewählt:", page.locator(".slot").nth(slot_nr).locator(".slot-title").inner_text())

    print("8. Schwerpunkt-Filter")
    # Einen Schwerpunkt nehmen, den mindestens eine Karte trägt — so hängt der
    # Test nicht an bestimmten Karteninhalten (echte Daten oder Beispiele).
    schwerpunkt = page.evaluate("""async () => {
        const r = await fetch('/api/cards'); const d = await r.json()
        const karten = Array.isArray(d) ? d : (d.cards || [])
        for (const k of karten) if (!k.archived && (k.focus || []).length) return k.focus[0]
        return null }""")
    assert schwerpunkt, "keine Karte mit Schwerpunkt in den Daten"
    page.click(f'[data-act=focus][data-focus="{schwerpunkt}"]')
    page.wait_for_timeout(700)
    assert page.locator(".slot .focus-tag").count() >= 1, "Schwerpunkt setzt keine passende Karte ein"
    print("   ", schwerpunkt, "—", page.inner_text(".toast"))
    shot(page, "schwerpunkt")
    page.click('[data-act=focus][data-focus=""]')
    page.wait_for_timeout(200)

    print("9. Neue Karte anlegen")
    page.click("[data-act=nav][data-view=library]")
    page.wait_for_selector(".group-title", timeout=5000)
    shot(page, "kartenuebersicht")
    page.click("[data-act=new-card]")
    page.wait_for_selector("#card-form", timeout=5000)
    page.select_option("#f-category", index=page.locator("#f-category option").count() - 1)  # letzter Abschnitt
    page.fill("#f-title", "UI-Test Ausrollen")
    page.fill("#f-duration", "9")
    page.locator("[data-item]").first.fill("Locker auslaufen")
    page.click("[data-act=add-item]")
    page.locator("[data-item]").nth(1).fill("Dehnen im Kreis")
    page.locator('.chip[data-name="equipment"]').first.click()  # erstes Material aus dem Profil
    page.fill("#f-notes", "Vom UI-Test angelegt")
    shot(page, "karteneditor")
    page.click("[data-act=save-card]")
    page.wait_for_timeout(800)
    assert page.get_by_text("UI-Test Ausrollen").count() > 0, "neue Karte erscheint nicht"
    print("   Karte angelegt und in der Übersicht sichtbar")

    print("10. Trainingsmodus")
    page.click("[data-act=nav][data-view=builder]")
    page.wait_for_selector(".slots", timeout=5000)
    page.click("[data-act=start]")
    page.wait_for_selector(".run", timeout=5000)
    print("   Block 1:", page.inner_text(".run-title"))
    assert page.locator(".run-body .items [data-done=true]").count() == 0, "im Trainingsmodus darf anfangs nichts erledigt sein"
    page.locator(".run-body .items button").first.click()
    page.wait_for_timeout(300)
    assert page.locator(".run-body .items [data-done=true]").count() == 1, "Abhaken wirkt nicht"
    assert "1/" in page.inner_text(".timer .plan"), "Erledigt-Zähler stimmt nicht"
    print("   abgehakt:", page.inner_text(".timer .plan"))
    shot(page, "trainingsmodus")
    page.wait_for_timeout(2200)
    t = page.inner_text(".timer .clock")
    print("   Timer läuft:", t)
    assert t not in ("", None)
    page.click("[data-act=run-next]")
    page.wait_for_timeout(300)
    print("   Block 2:", page.inner_text(".run-title"))
    for _ in range(len(abschnitte) - 2):   # bis zum letzten Block
        page.click("[data-act=run-next]")
        page.wait_for_timeout(200)
    assert page.locator("[data-act=run-finish]").count() == 1, "Abschluss-Knopf fehlt am Ende"
    shot(page, "trainingsmodus-ende")

    print("11. Abschließen und speichern")
    page.click("[data-act=run-finish]")
    page.wait_for_selector("#f-name", timeout=5000)
    page.fill("#f-name", "UI-Testtraining")
    page.click("[data-act=confirm-save]")
    page.wait_for_timeout(1200)
    page.click("[data-act=nav][data-view=trainings]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Testtraining").count() > 0, "gespeichertes Training fehlt"
    print("   Training gespeichert und in der Liste")
    shot(page, "trainings")

    print("12. Gespeichertes Training öffnen")
    page.get_by_text("UI-Testtraining").first.click()
    page.wait_for_selector(".sheet", timeout=5000)
    shot(page, "training-detail")
    page.click("[data-act=load-training]")
    page.wait_for_timeout(500)
    assert page.locator(".slots").count() == 1

    print("13. Archiv im Menü")

    def archiv_oeffnen():
        page.click("[data-act=menu]")
        page.wait_for_selector("[data-act=archiv]", timeout=5000)
        page.click("[data-act=archiv]")
        page.wait_for_selector("#archiv-list", timeout=5000)

    # Eine Wegwerfkarte anlegen, archivieren und im Archiv wiederfinden.
    page.click("[data-act=nav][data-view=library]")
    page.wait_for_selector(".group-title", timeout=5000)
    page.click("[data-act=new-card]")
    page.wait_for_selector("#card-form", timeout=5000)
    page.select_option("#f-category", index=0)  # erster Abschnitt
    page.fill("#f-title", "UI-Test Archivkarte")
    page.locator("[data-item]").first.fill("Wird gleich archiviert")
    page.click("[data-act=save-card]")
    page.wait_for_timeout(800)

    page.get_by_text("UI-Test Archivkarte").first.click()
    page.wait_for_selector("#card-form", timeout=5000)
    page.once("dialog", lambda d: d.accept())
    page.click("[data-act=archive-card]")
    page.wait_for_timeout(900)
    assert page.get_by_text("UI-Test Archivkarte").count() == 0, "archivierte Karte steht noch in der Übersicht"

    archiv_oeffnen()
    shot(page, "archiv")
    assert "UI-Test Archivkarte" in page.inner_text("#archiv-list"), "archivierte Karte fehlt im Archiv"
    print("   archiviert und im Menü unter „Archiv“ wiedergefunden")

    # Wiederherstellen — das Blatt bleibt offen und aktualisiert sich
    page.locator("#archiv-list [data-act=restore-card]").first.click()
    page.wait_for_timeout(900)
    assert page.locator("#archiv-list").count() == 1, "Archiv hat sich beim Wiederherstellen geschlossen"
    assert "UI-Test Archivkarte" not in page.inner_text("#archiv-list"), "wiederhergestellte Karte steht noch im Archiv"
    page.click("[data-act=close-sheet]")   # zurück ins Menü
    page.wait_for_timeout(300)
    page.click("[data-act=close-sheet]")   # Menü zu
    page.wait_for_timeout(300)
    page.click("[data-act=nav][data-view=library]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Test Archivkarte").count() > 0, "Wiederherstellen wirkte nicht"
    print("   wiederhergestellt, Blatt blieb offen, Karte zurück in der Übersicht")

    # Im Karteneditor darf es kein Löschen geben — das geht nur im Archiv
    page.get_by_text("UI-Test Archivkarte").first.click()
    page.wait_for_selector("#card-form", timeout=5000)
    assert page.locator(".sheet-foot [data-act=delete-card]").count() == 0, \
        "Karteneditor bietet Löschen an, obwohl das nur im Archiv gehen soll"
    assert page.locator(".sheet-foot [data-act=archive-card]").count() == 1, "Archivieren fehlt im Karteneditor"
    print("   Karteneditor bietet nur Archivieren an")

    # Also erneut archivieren und dann im Archiv endgültig löschen
    page.once("dialog", lambda d: d.accept())
    page.click("[data-act=archive-card]")
    page.wait_for_timeout(900)
    archiv_oeffnen()
    page.once("dialog", lambda d: d.accept())
    page.locator("#archiv-list [data-act=delete-card]").first.click()
    page.wait_for_timeout(1000)
    assert "UI-Test Archivkarte" not in page.inner_text("#archiv-list"), "gelöschte Karte liegt noch im Archiv"
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=nav][data-view=library]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Test Archivkarte").count() == 0, "endgültig gelöschte Karte ist noch in der Übersicht"
    print("   im Archiv endgültig gelöscht, weder in Übersicht noch Archiv")

    # Dasselbe für Trainings: „UI-Testtraining" aus Schritt 11.
    # Archivieren gibt es erst nach „Zum Bearbeiten laden", nicht im Blatt.
    def training_laden_und_archivieren():
        page.click("[data-act=nav][data-view=trainings]")
        page.wait_for_timeout(600)
        page.get_by_text("UI-Testtraining").first.click()
        page.wait_for_selector(".sheet-foot", timeout=5000)
        assert page.locator(".sheet-foot [data-act=archive-training]").count() == 0, \
            "Trainingsblatt zeigt Archivieren, obwohl es erst beim Bearbeiten erscheinen soll"
        page.click("[data-act=load-training]")
        page.wait_for_selector(".mini-btn[data-act=archive-training]", timeout=5000)
        page.once("dialog", lambda d: d.accept())
        page.click(".mini-btn[data-act=archive-training]")
        page.wait_for_timeout(900)

    page.click("[data-act=nav][data-view=trainings]")
    page.wait_for_timeout(600)
    page.get_by_text("UI-Testtraining").first.click()
    page.wait_for_selector(".sheet-foot", timeout=5000)
    fuss = page.locator(".sheet-foot [data-act=load-training]").bounding_box()
    assert fuss["x"] + fuss["width"] <= page.viewport_size["width"], "Trainingsblatt: Fußzeile ragt aus dem Bild"
    shot(page, "training-fuss")
    assert page.locator(".sheet-foot [data-act=archive-training]").count() == 0, \
        "Trainingsblatt zeigt Archivieren, obwohl es erst beim Bearbeiten erscheinen soll"

    print("   Archivieren erscheint nicht im Trainingsblatt")
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)

    training_laden_und_archivieren()
    shot(page, "builder-bearbeiten")
    page.click("[data-act=nav][data-view=trainings]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Testtraining").count() == 0, "archiviertes Training steht noch in der Liste"

    archiv_oeffnen()
    text = page.inner_text("#archiv-list")
    assert "UI-Testtraining" in text, "archiviertes Training fehlt im Archiv"
    # Überschriften sind per CSS in Großbuchstaben — inner_text liefert sie so.
    assert "TRAININGS" in text.upper(), "Abschnitt „Trainings“ fehlt im Archiv"
    print("   Training archiviert und im Archiv unter „Trainings“ gefunden")

    page.locator("#archiv-list [data-act=restore-training]").first.click()
    page.wait_for_timeout(900)
    assert "UI-Testtraining" not in page.inner_text("#archiv-list"), "wiederhergestelltes Training steht noch im Archiv"
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=nav][data-view=trainings]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Testtraining").count() > 0, "Training kam nicht zurück in die Liste"
    print("   Training wiederhergestellt")

    # Auch im Trainingsblatt darf es kein Löschen geben
    page.get_by_text("UI-Testtraining").first.click()
    page.wait_for_selector(".sheet-foot", timeout=5000)
    assert page.locator(".sheet-foot [data-act=delete-training]").count() == 0, \
        "Trainingsblatt bietet Löschen an, obwohl das nur im Archiv gehen soll"
    print("   Trainingsblatt bietet kein Löschen an")
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)

    # erneut archivieren und im Archiv endgültig löschen
    training_laden_und_archivieren()
    archiv_oeffnen()
    page.once("dialog", lambda d: d.accept())
    page.locator("#archiv-list [data-act=delete-training]").first.click()
    page.wait_for_timeout(1000)
    assert "UI-Testtraining" not in page.inner_text("#archiv-list"), "gelöschtes Training liegt noch im Archiv"
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=close-sheet]")
    page.wait_for_timeout(300)
    page.click("[data-act=nav][data-view=trainings]")
    page.wait_for_timeout(600)
    assert page.get_by_text("UI-Testtraining").count() == 0, "gelöschtes Training ist noch in der Liste"
    print("   Training im Archiv endgültig gelöscht")

    print("14. Logbuch")
    page.click("[data-act=menu]")
    page.wait_for_selector(".sheet", timeout=5000)
    page.click("[data-act=logbuch]")
    page.wait_for_selector(".log-eintrag", timeout=5000)
    shot(page, "logbuch")
    text = page.inner_text("#log-list")
    assert "UI-Test Ausrollen" in text, "angelegte Karte fehlt im Logbuch"
    assert "UI-Testtraining" in text, "gespeichertes Training fehlt im Logbuch"
    assert page.locator('.log-eintrag[data-aktion="angelegt"]').count() >= 2, "Einträge „angelegt“ fehlen"
    print("   Einträge:", page.locator(".log-eintrag").count())

    page.click('[data-act=log-filter][data-objekt="karte"]')
    page.wait_for_timeout(600)
    nur_karten = page.inner_text("#log-list")
    assert "UI-Test Ausrollen" in nur_karten, "Kartenfilter blendet Karten aus"
    assert "UI-Testtraining" not in nur_karten, "Kartenfilter zeigt weiter Trainings"
    print("   Filter „Karten“ wirkt")

    # Knopf in der Chip-Leiste: Logbuch -> Archiv -> zurück ins Logbuch
    assert page.locator(".chip-aktion").is_visible(), "„Zum Archiv“ ist nicht sichtbar"
    kasten = page.locator(".chip-aktion").bounding_box()
    breite = page.viewport_size["width"]
    assert kasten["x"] >= 0 and kasten["x"] + kasten["width"] <= breite, \
        f"„Zum Archiv“ ragt aus dem Bild (x={kasten['x']}, Breite {kasten['width']}, Fenster {breite})"
    print(f"   „Zum Archiv“ steht vollständig im Bild (bis x={kasten['x'] + kasten['width']:.0f} von {breite})")
    page.click(".chip-aktion")
    page.wait_for_selector("#archiv-list", timeout=5000)
    assert page.inner_text(".sheet-head h2") == "Archiv", "Verweis führt nicht ins Archiv"
    page.click("[data-act=close-sheet]")
    page.wait_for_selector("#log-list", timeout=5000)
    assert page.inner_text(".sheet-head h2") == "Logbuch", "Schließen führt nicht ins Logbuch zurück"
    print("   Verweis Logbuch → Archiv → zurück wirkt")

    print("15. Menü und Abmelden")
    page.click("[data-act=close-sheet]")   # zurück ins Menü, nicht ganz zu
    page.wait_for_selector("[data-act=logout]", timeout=5000)
    shot(page, "menue")
    page.click("[data-act=logout]")
    page.wait_for_timeout(800)
    assert page.locator("#login-form").count() == 1, "nach dem Abmelden fehlt das Login"
    assert page.locator(".sheet-head").count() == 0, "Menü bleibt nach dem Abmelden stehen"
    print("   abgemeldet, Menü sauber geschlossen")

    print("16. Desktop-Ansicht")
    page.set_viewport_size({"width": 1280, "height": 900})
    page.fill("input[name=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".nav", timeout=8000)
    page.click("[data-act=nav][data-view=builder]")   # Startseite ist jetzt „Trainings"
    page.wait_for_selector(".slots", timeout=8000)
    shot(page, "desktop")

    browser.close()

print()
if errors:
    print("JAVASCRIPT-FEHLER:")
    for e in errors:
        print("  -", e)
    sys.exit(1)
print("Alle Schritte durchlaufen, keine JavaScript-Fehler.")
