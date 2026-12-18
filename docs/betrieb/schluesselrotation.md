# Schlüsselrotation für die Geheimnisse in settings

Stand 2026-09-26. Betrifft `SETTINGS_ENCRYPTION_KEY`: damit verschlüsselt settings das SMTP- und
IMAP-Passwort und den M365-Clientschlüssel des Mail-Konnektors, künftig auch M365-Mandanten und
Buchhaltungs-API-Schlüssel. (doku hat einen eigenen Schlüssel, `DOKU_ENCRYPTION_KEY`, mit eigenem
Verfahren, siehe `doku/crypto-fields.js`.)

## Wie es funktioniert

- Jeder gespeicherte Wert trägt die **Key-ID** des Schlüssels, mit dem er verschlüsselt wurde:
  `v2:<kid>:<iv>:<tag>:<chiffrat>`. Die Key-ID sind die ersten 8 Hex-Zeichen eines SHA-256 über den
  Schlüssel, sie wird nicht gepflegt, sondern berechnet. Sie verrät nichts über den Schlüssel.
- `SETTINGS_ENCRYPTION_KEY` ist der **aktive** Schlüssel: Alles Neue wird damit verschlüsselt.
- `SETTINGS_ENCRYPTION_KEYS_RETIRED` enthält **frühere** Schlüssel, nur noch zum Lesen.
  Kommagetrennt, je Eintrag `<hex>` oder `<etikett>:<hex>` (das Etikett ist nur eine Notiz für
  dich, z. B. das Datum: `2026-09:0123…`).
- Werte im Altformat `v1:` (vor 2026-09-26, ohne Key-ID) bleiben lesbar. Sie werden mit dem
  aktiven und danach mit jedem früheren Schlüssel probiert.
- **Beim Start** macht settings einen Selbsttest. Gibt es Werte, die nur ein früherer Schlüssel
  öffnet (also nach einer Rotation), bringt es danach ALLE ausstehenden Werte unter den aktiven
  Schlüssel, auch Altwerte `v1:`. Vorher legt es eine Kopie der Datenbank an:
  `settings.vor-umschluesselung-<JJJJMMTT-HHMMSSmmm>.sqlite` (UTC) im Volume `settings_data`.
  Der Lauf ist idempotent (ein zweiter Lauf ändert nichts) und läuft in einer Transaktion
  (alles oder nichts). Werte, die zu keinem Schlüssel passen, bleiben unverändert stehen.
- Reine `v1:`-Altwerte unter dem aktiven Schlüssel hebt der Start **nicht** von selbst, siehe
  „Rückschritt“ unten. Das Log nennt sie, die Oberfläche zählt sie als „ausstehend“.
- Kopien entstehen vor jeder Umschlüsselung und vor dem Verwerfen unlesbarer Geheimnisse
  (`settings.vor-verwerfen-…`). Die **letzten drei** bleiben, ältere löscht settings selbst.
- Derselbe Lauf lässt sich in der Oberfläche anstoßen: Einstellungen → E-Mail →
  „Verschlüsselung der Geheimnisse“ → „Jetzt umschlüsseln“. Er wird im Protokoll
  vermerkt (`secrets.rekey`).

## Rotation, Schritt für Schritt

Anlass: Verdacht, dass `.env` oder ein Backup samt `.env` in falsche Hände geraten ist, oder
turnusmäßig.

1. **Backup** ziehen: `/opt/stack/scripts/backup.sh`. Es sichert auch `.env`, also den alten
   Schlüssel.
2. Neuen Schlüssel erzeugen: `openssl rand -hex 32`.
3. In `/opt/stack/.env`:
   - den bisherigen Wert von `SETTINGS_ENCRYPTION_KEY` nach `SETTINGS_ENCRYPTION_KEYS_RETIRED`
     verschieben (bei weiteren alten Schlüsseln kommagetrennt anhängen), z. B.
     `SETTINGS_ENCRYPTION_KEYS_RETIRED=2026-09:<alter hex>`
   - `SETTINGS_ENCRYPTION_KEY=<neuer hex>`
4. settings neu erstellen, damit die neue Umgebung greift (ein `restart` reicht NICHT, er liest
   `.env` nicht neu):
   `cd /opt/stack && docker compose up -d settings`
5. Log prüfen: `docker compose logs --tail 20 settings`. Erwartet:
   ```
   VERSCHLUESSELUNG: Selbsttest Verschlüsselung: aktiver Schlüssel <neu>, 1 frühere, 3 Geheimniswert(e) (0 aktuell, 3 früherer Schlüssel, 0 Altformat, 0 unlesbar)
   VERSCHLUESSELUNG: 3 Geheimniswert(e) liegen noch unter einem früheren Schlüssel …
   Umschlüsselung beim Start: 3 umgeschlüsselt, 0 unverändert, 0 nicht lesbar (aktiver Schlüssel <neu>).
   ```
   Die zweite Zeile ist hier nur eine Warnung und erwartet. Ein **Fehler** sähe so aus:
   `… nicht lesbar` mit einer Zahl größer 0. Dann den Schlüssel in `_RETIRED` prüfen, die
   Werte sind unverändert stehen geblieben.
6. In der Oberfläche unter E-Mail: „Verschlüsselung der Geheimnisse“ zeigt „✓ verschlüsselt mit Schlüssel …“,
   0 ausstehend. „Verbindung testen“ klicken. Danach die Rotation vermerken:
   `scripts/secrets/rotation-log.sh SETTINGS_ENCRYPTION_KEY` (Einstellungen → System,
   `docs/betrieb/secrets.md`).
7. Den alten Schlüssel **erst nach 14 Tagen** aus `SETTINGS_ENCRYPTION_KEYS_RETIRED` entfernen.
   So lange hebt `backup.sh` Sicherungen auf. Wer in der Zeit nur die settings-Datenbank aus einer
   älteren Sicherung zurückspielt (ohne die dazugehörige `.env`), braucht ihn noch. Danach
   `docker compose up -d settings` und im Log `0 frühere` prüfen. Die Kopien
   `settings.vor-*.sqlite` enthalten Werte unter dem alten Schlüssel und können dann ebenfalls weg.

Wurde der alte Schlüssel kompromittiert, schützt die Rotation nur die Zukunft. Die Geheimnisse
selbst (SMTP-Passwort, M365-Clientschlüssel …) beim Anbieter zusätzlich erneuern und in den
Einstellungen neu eingeben.

## Rückschritt auf den Code vor 2026-09-26

Der alte Code (`settings/lib/crypto.js`) kennt nur `v1:` und liest `v2:` nicht. Ein `v2:`-Wert gilt
dort als „nicht gesetzt“, der Konnektor als **nicht eingerichtet**. Dann versendet der Stack keine
Mails mehr (Service Desk, Monitoring, Portal-Anmeldemails), und der Mail-Eingang ruht.

Wann entsteht `v2:`?

- **Nicht** durch das Deployment allein. Bestehende `v1:`-Werte unter dem aktiven Schlüssel bleiben
  beim Start bewusst liegen. Ein Rückschritt direkt nach dem Deploy ist also folgenlos.
- Sobald ein Admin ein Geheimnis neu speichert: neue Werte sind immer `v2:`.
- Durch „Jetzt umschlüsseln“ oder den ersten Start nach einer Rotation: danach ist alles `v2:`.

Warum nicht auch neue Werte zunächst als `v1:` schreiben: Ohne Key-ID lässt sich später nicht
erkennen, unter welchem Schlüssel ein Wert liegt, und genau das braucht die Rotation. Das
Rückschritt-Fenster „vom Deploy bis zur ersten Eingabe oder Rotation“ reicht, um einen Fehler im
neuen Code zu bemerken.

Liegen schon `v2:`-Werte vor und muss trotzdem zurück:

1. **Vorwärts reparieren** ist fast immer besser: den Fehler im neuen Code beheben, denn die Daten
   sind in Ordnung.
2. Geht das nicht: nach dem Rückschritt die betroffenen Geheimnisse (SMTP-/IMAP-Passwort,
   M365-Clientschlüssel) in den Einstellungen neu eingeben. Der alte Code schreibt sie als `v1:`.
3. Oder die jüngste Kopie `settings.vor-umschluesselung-….sqlite` zurückspielen (settings stoppen,
   Datei im Volume `settings_data` nach `settings.sqlite` kopieren, `settings.sqlite-wal`/`-shm`
   entfernen, starten). **Folge**: alles, was in settings seit der Kopie geändert wurde, ist weg
   (Firmendaten, Benachrichtigungs-Vorgaben, Rollen, Protokoll). Die Kopie enthält außerdem nur
   `v1:`-Werte, wenn sie vor der allerersten Umschlüsselung entstand. Bei einer Rotation liegen
   die Werte unter dem alten Schlüssel, dann muss auch `SETTINGS_ENCRYPTION_KEY` wieder der alte
   sein.

## Fehlerbilder

| Meldung | Bedeutung | Was tun |
|---|---|---|
| `SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig` | Variable leer oder nicht 64 Hex | `.env` prüfen, `docker compose up -d settings` |
| `Keiner der N gespeicherten Geheimniswerte lässt sich entschlüsseln` | Fast sicher der falsche Schlüssel, z. B. `.env` aus einer alten Sicherung oder eine Rotation ohne Eintrag in `_RETIRED` | Den richtigen Schlüssel eintragen oder den alten nach `_RETIRED`. Bis dahin ist das Speichern neuer Geheimnisse **gesperrt**, damit nicht Neues unter dem falschen Schlüssel landet. |
| `N von M Geheimniswerten sind nicht entschlüsselbar` | Einzelne Werte unter einem Schlüssel, der fehlt | Alten Schlüssel in `_RETIRED` ergänzen, sonst die betroffenen Geheimnisse neu eingeben |
| `SETTINGS_ENCRYPTION_KEYS_RETIRED: Eintrag 2 ist kein 64-stelliger Hex-Wert` | Tippfehler in der Liste | Eintrag korrigieren. Die übrigen Einträge gelten weiter. |

**Schlüssel wirklich verloren?** Dann lassen sich die alten Werte nicht retten. In der Oberfläche
die Geheimnisse neu eingeben. Beim Speichern fragt settings „Schlüssel passt nicht“, und
„Verwerfen und speichern“ entfernt die unlesbaren Werte des Konnektors und speichert die neuen.
Das wird protokolliert.

## Für Entwickler: neue Geheimnisse anbinden

Jedes Modul, das in settings etwas Geheimes ablegt, nutzt `settings/lib/secrets.js`:

```js
const secrets = require("./secrets");
const FIELDS = { "lexoffice.apiKey": ["lexoffice", "apiKeyEnc"] };   // AAD → Ablage im kv-JSON
secrets.registerStore("billing", secrets.kvSecretStore("billing", FIELDS, "Buchhaltung"));
const enc = secrets.seal(klartext, "lexoffice.apiKey");   // speichern
const klar = secrets.open(enc, "lexoffice.apiKey");       // lesen (wirft bei Fehler)
```

Ohne `registerStore` sieht die Umschlüsselung die neuen Werte nicht. Nach dem nächsten Wechsel
des Schlüssels und dem Entfernen des alten wären sie dann verloren. Für Ablagen außerhalb von kv
(eigene Tabelle) `registerStore(name, { entries(db) → [{aad, value}], replace(db, {aad: neu}) })`
selbst implementieren. `replace` läuft in der Transaktion der Umschlüsselung.
