---
titel: Benutzer und Rechte
teil: verwaltung
reihenfolge: 1
zielgruppe: admin
kurz: Mitarbeiter einladen, App-Zugang geben, Rollen mit Kippschaltern pflegen, Passwort zurücksetzen und Konten deaktivieren.
---

Alles in diesem Kapitel passiert in den [Einstellungen](app:settings) unter **Benutzer & Rechte**
und **Rollen**. Beides sehen nur Administratoren.

# Zwei Ebenen: Zugang und Rechte

1. **App-Zugang**: Darf jemand eine App überhaupt öffnen? Das regeln die Gruppen je App, die du am
   Benutzer an- und abhakst. Ohne Zugang weist die Anmeldung an dieser App ab.
2. **Rechte in der App**: Was darf er dort? Das regeln die **Rollen**. Rollen gibt es derzeit für
   Service Desk, Dokumentation (mit Agent-Verwaltung), Kunden und die geteilten Portal-Bereiche der
   Wissensdatenbank. Die übrigen Apps kennen nur „Zugang ja/nein“ und „Administrator“.

**Administratoren** dürfen immer alles, in jeder App, ohne weitere Einstellung.

# Einen Mitarbeiter einladen

1. **Benutzer & Rechte** → **„Nutzer anlegen“**: Name, E-Mail, Benutzername.
2. App-Zugänge anhaken.
3. Eine oder mehrere **Rollen** zuweisen, etwa „Techniker“.
4. Speichern. Der Mitarbeiter bekommt eine Mail mit einem Link zum Passwortsetzen und richtet beim
   ersten Anmelden den zweiten Faktor ein.

> [!hinweis] Ist noch kein E-Mail-Konnektor eingerichtet, zeigt die Seite den Link **einmal** an.
> Dann gibst du ihn selbst sicher weiter, am besten per [Einmal-Link](kapitel:dateien-und-passwoerter-uebergeben).

# Rollen

Eine Rolle ist ein Bündel von Rechten, jedes Recht ein **Kippschalter**. Die Suche oben findet
Rechte auch ohne Umlaute, „Alle an“ und „Alle aus“ wirken je Bereich.

Mitgeliefert sind diese Vorlagen, die du anpassen oder kopieren kannst:

| Rolle | Umfang |
|---|---|
| Techniker | Tickets, Zeiten und Dokumentation, dazu Agent-Werkzeuge zum Ansehen und Dienste steuern |
| Techniker mit RMM-Vollzugriff | wie Techniker, dazu alle Agent-Werkzeuge (Konsole, Skripte, Updates, Fernsteuerung) |
| Werkstatt | Tickets und Zeiten ohne Abrechnung und Preise, Dokumentation bearbeiten |
| Buchhaltung | Abrechnung, Preise, Verträge und Kundenstamm; keine Passwörter, Dokumentation nur lesen |
| Azubi | eigene und nicht zugewiesene Tickets, Zeiten und Material erfassen; keine Passwörter, keine Abrechnung |
| Nur lesen | sieht Tickets und Dokumentation ohne Passwörter, ändert nichts |

Beispiele für einzelne Rechte: alle Tickets sehen (statt nur eigene), Preise und Beträge sehen,
Zeiten anderer bearbeiten, Passwörter in der Dokumentation sehen, Passwörter ändern, löschen,
exportieren, Kunden zusammenführen, Portalzugänge vergeben.

**So wirken Rollen:**

- Hat jemand eine oder mehrere Rollen, gelten **genau** die Rechte dieser Rollen zusammen.
- Wer **keine** Rolle hat, bekommt die **Standard-Rolle** („Standard – alle ohne Rolle“). Sie lässt
  sich bearbeiten, aber nicht löschen.
- Änderungen wirken nach spätestens einer Minute.
- Sind die Einstellungen einmal nicht erreichbar, gilt für jeden seine zuletzt bekannte Rolle noch
  bis zu 8 Stunden. Gibt es keine, kann er nur lesen (ohne Passwörter), bis die Einstellungen
  wieder antworten. Eine Rolle mit wenigen Rechten öffnet sich so nie. Administratoren sind nicht
  betroffen.
- **„Was darf dieser Nutzer?“** am Benutzer zeigt das Ergebnis aller Rollen zusammen. Jeder sieht
  seine eigenen Rechte unter „Mein Konto“ → „Meine Rechte“.

> [!hinweis] Das Recht **„Fernsteuerung (Remote Desktop)“** gilt doppelt: Es erlaubt, in der
> Dokumentation eine Fernsitzung zu öffnen, und nur damit kommt man überhaupt auf die Seite der
> Fernsteuerung. Der Link aus der Dokumentation gilt fünf Minuten und nur einmal. Jede Sitzung steht
> am Gerät unter „Letzte Sitzungen“ und im Verlauf.

# Passwort zurücksetzen

Am Benutzer **„Passwort zurücksetzen“**: der Mitarbeiter bekommt einen Link zum Neusetzen. Eine
Selbstbedienung „Passwort vergessen“ gibt es bewusst nicht.

# Jemand verlässt die Firma

1. Am Benutzer **„Deaktivieren“**. Das sperrt die Anmeldung sofort und beendet laufende
   Sitzungen. Gelöscht wird niemand, damit Verlauf, Tickets und Zeiten ihren Namen behalten.
2. Offene Tickets und Runbook-Durchläufe neu zuweisen.
3. In der Dokumentation Passwörter ändern, die die Person kannte und die nicht über die Anmeldung
   laufen (Kunden-Admin-Konten, Provider-Portale).

Der letzte Administrator und das eigene Konto lassen sich nicht deaktivieren.

# Protokoll

Jede Änderung an Benutzern, Rollen und Einstellungen steht im Reiter **Protokoll** mit Zeitpunkt
und Person.
