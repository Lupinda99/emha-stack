# Datenpflege aufgelöst — Inventar alt → neu (Vereinfachung Welle 2, Paket P, 18.11.2026)

Genau eine Adresse je Funktion; alte Adressen leiten weiter (`doku/public/nav-map.js`, getestet in `doku/nav-map.test.js`).

| Alt (doku) | Neu | Hinweis |
|---|---|---|
| `#/datenpflege` (Übersicht), `#/verwaltung` | `#/einstellungen` | Dokumentations-Einstellungen (Reiterzeile) |
| `#/datenpflege/asset-typen`, `#/verwaltung/asset-typen` | `#/einstellungen/asset-typen` | |
| `#/datenpflege/vorlagen`, `#/vorlagen` | `#/einstellungen/vorlagen` | Zeilenmenü ⋯ statt rotem Löschen-Knopf (P3) |
| `#/datenpflege/fristen?einstellungen=1`, `#/verwaltung/fristen-erinnerungen` | `#/einstellungen/fristen` | Karte „Vorlaufstufen je Fristart“ (nur Admins); vorher unter der Fristenliste |
| `#/datenpflege/fristen`, `#/ablauf`, `#/lizenzen-ablauf` | `#/fristen` | Arbeitsliste, Leistenpunkt „Fristen“ (H1 „Fristen“ statt „Abläufe“) |
| `#/datenpflege/verlauf(/:kunde)`, `#/verlauf` (alt) | `#/verlauf(/:kunde)` | seitenweise (50), Filter oben (Suchtext, Gegenstand, Handlung, Zeitraum), Zustand in der Adresse (P4) |
| `#/datenpflege/ausscheiden`, `#/verwaltung/ausscheiden` | `#/ausscheiden` | Einstieg: settings › Benutzer › Person › „Ausscheiden vorbereiten“ und Strg+K; Oberfläche bleibt in doku (API in doku) |
| `#/datenpflege/papierkorb`, `#/verwaltung/papierkorb` | customers `#/papierkorb` | `crossAppTarget` leitet app-übergreifend weiter; doku-Seite entfernt |
| `#/datenpflege/abgleich`, `#/verwaltung/abgleich` | customers `#/abgleich` | doku-Seite entfernt. Nur die Aktion „Datensätze übernehmen“ bleibt in doku als `#/uebernahme` (Quelle: Befund „Zusammenführung nicht nachgezogen“ in customers, Knopf dort jetzt „Datensätze übernehmen“) |
| doku-Leiste „Abgleich“ (Agent↔Gerät) | „Agent-Zuordnung“ | war in Leiste, Titel und Sperrseite schon umbenannt (Adresse `#/rmm/abgleich` bleibt) |

Leiste doku: Dashboard · Geräte · Alarme · Agent-Zuordnung · Kunden · **Fristen** · RMM-Einstellungen, unten **Änderungsverlauf** · **Dokumentations-Einstellungen**. Mehr-Menü der Startseite: dieselben drei neuen Einträge statt „Datenpflege“.

Layout (P1): der Krümel der Einstellungsseiten wird zentral in `doku/public/doku-settings-ui.js` immer in dasselbe Innen-`<div>` wie die H1 gesetzt (die alte Datenpflege-Krümel-Logik ist entfernt).

Kleinreste: `shared/mobile.js` zentriert den aktiven Reiter auch dann neu, wenn die Reihe nachträglich breiter wird (Zähler); tickets „Berichtsversand“ (Reitername = Verzeichnis); tickets „Kein Zugriff“ einheitlich über `renderNoAccess` (Kopf des Bereichs ohne Aktionsknöpfe + Hinweis).
