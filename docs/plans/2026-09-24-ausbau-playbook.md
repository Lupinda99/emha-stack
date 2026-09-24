# Ausbau-Playbook 2026-09-24 — Funktionen in allen Tools

Auftrag (Nutzer, 2026-09-24): „Mach alles nach und nach, hol dir Agents bei Bedarf oder mach ein
Playbook oder beides … vielleicht fällt dir noch mehr auf." Dazu neu: exportierte PDFs mit Logo
des IT-Betriebs (Einstellungen → Unternehmen) und Logo des Kunden (Kundenakte, hochladbar).

Dieses Dokument ist Plan UND Arbeitsanweisung für Agents. Stand und Haken werden hier gepflegt.

## Arbeitsweise

- **Orchestrator** (Hauptsitzung): legt je Paket einen Worktree an
  (`git -C /opt/work/vendor worktree add -b feat/<paket> /opt/work/<paket> origin/main`), vergibt
  Pakete, merged, lässt die volle CI laufen, deployt (`/opt/stack/scripts/promote.sh`) und prüft
  live im Browser (hell + dunkel).
- **Agent**: arbeitet NUR in seinem Worktree, committet auf seinen Branch, pusht NICHT nach main,
  deployt NICHT, fasst `/opt/stack` und `/opt/stack-staging` nicht an. Meldet am Ende: Commits,
  geänderte Dateien, Tests (Zahlen), offene Punkte, Fallen.
- Höchstens drei Agents gleichzeitig (8 GB RAM + 4 GB Swap; Docker-Builds sind der Engpass).
- Regeln: `~/.claude/CLAUDE.md` (Bauregeln 1–24), `docs/ui-playbook.md` (Oberfläche, CI-geprüft
  durch `scripts/test/ui-conventions.test.js`). Neue Migrationen: nummeriert, additiv, vorher auf
  Wegwerf-Kopie proben. Keine neuen Geheimnisse in `.env` ohne Rücksprache mit dem Orchestrator.
- Tests eines Pakets lokal im App-Image:
  `docker run --rm -v "$PWD/<app>/test:/app/test:ro" -v "$PWD/<app>/lib:/app/lib:ro" -w /app stack-<app> node --test "test/**/*.test.js"`
  (neue npm-Pakete → Image mit `docker build -t stack-<app>-dev <app>` bauen und das nehmen).
- Zugriff: `ssh -i ~/.ssh/emha_ed25519 root@217.154.168.105`. Dateien lokal schreiben, per `scp`
  hochladen, `sed -i 's/\r$//'` gegen CRLF; nie Python/Heredocs verschachtelt durch `ssh '…'`.

## Wellen

### Welle 1 (läuft)
| Paket | Wer | Inhalt |
|---|---|---|
| A `branding` | Orchestrator | Logos IT-Betrieb + Kunde, zentrale PDF-Kopfzeile in allen PDFs und Druckansichten |
| B `know-aus-ticket` | Agent | „Als Wissensartikel übernehmen" an gelösten Tickets |
| C `labels-aus-doku` | Agent | Etiketten direkt aus doku-Geräten |
| D `customers-felder` | Agent | Eigene Zusatzfelder im Kundenstamm (Oberfläche für `custom_json`) |

### Welle 2
| E `rmm-bericht` | Monatsbericht je Kunde (Patchstand, Ausfälle, Speicher) als PDF mit Logos + Mail |
| F `lookup-zu-status` | Watchlist-Eintrag per Knopf als status-Monitor übernehmen |
| G `convert-video` | Video verkleinern (Auflösung/Qualität), weiter ohne Playlists |
| H `go-links` | Links mit Passwort/Klick-Limit, Vorschaubild (OG), Weiterleitung nach Gerät/Land, Wochenbericht |

### Welle 3
| I `doku-fristen` | Ablauf-Erinnerungen je Frist mit Vorlauf (Lizenzen, Zertifikate, Garantien), nicht nur Wochen-Digest |
| J `runbooks-auto` | Durchläufe automatisch starten (Zeitplan, Ticket-Kategorie) |
| K `emergency-auto` | Notfallplan aus doku befüllen, Offline-PDF mit Logos |
| L `status-mehr` | Monitor-Abhängigkeiten (Folgealarme bündeln), DMARC-Quelle Microsoft 365, Statusseite mit Kundenlogo |
| M `rmm-skripte` | Skript-Vorlagenbibliothek (fertige, geprüfte PowerShell-Bausteine) |

### Welle 4
| N `share-kunde` | Freigaben einem Kunden zuordnen (Kundenakte), Virenscan (ClamAV) |
| O `speak-mehr` | Ansagen mit Musikbett, Pausen/Aussprache, zweisprachige Sets |
| P `sites-mehr` | eigene Kundendomain, Kontaktformular über Mail-Konnektor, Upload in sites-admin |
| Q `tickets-berichte` | SLA-/Leistungsbericht je Kunde und Monat (PDF mit Logos), Wartungsplan-Kalender |
| R `doku-netzplan` | Netzwerkplan als Grafik aus Schränken/Verbindungen |

### Zusatz (Nutzerwunsch 2026-09-24: „alles miteinander verknüpft“)
| T `geraeteakte` | Zentrale Geräteakte in doku (alles zu einem Gerät aus allen Apps), Geräteliste je Kunde und kundenübergreifend, Schrankgerät ↔ Gerät verknüpfen — Spec `docs/plans/2026-09-24-geraeteakte.md` |
| U `rueckverweise` | Rückverweise überall: know-Artikel zeigt Quell-Ticket/Geräte, runbooks ↔ Tickets/Geräte, emergency ↔ doku, share-Links am Ticket/Kunden, status-Monitor ↔ Gerät/Kunde |

### Welle 5 (eigene Konzeptrunde)
| S `kundenportal` | Kunden sehen eigene Tickets, eröffnen und antworten (Anmeldung per Magic-Link je Kontakt) — Sicherheitskonzept zuerst, Opus |

## Paket A — Logos in PDFs (Orchestrator)

- settings „Unternehmen": Logo hochladen (PNG/JPEG, ≤ 1 MB, Magic-Bytes geprüft), anzeigen,
  entfernen. `GET /api/internal/company/logo` liefert die Bilddatei.
- customers Kundenakte: Kundenlogo hochladen/entfernen, `GET /api/internal/customers/:id/logo`
  (folgt Zusammenführungen, Papierkorb → 404).
- `settings/client/stack-branding.js` (kanonisch, byteidentische Kopien in den Apps, Drift-Test
  wie bei `stack-mail.js`): lädt beide Logos (5 min Cache), `drawHeader(doc, …)` für pdfkit
  (IT-Logo links, Kundenlogo rechts, Titel darunter) und Routen für Druckansichten
  (`/api/branding/company-logo`, `/api/branding/customer-logo/:centralId`).
- Eingebaut in: doku (Exporte, Notfallblatt, Dokumente), tickets (Leistungsnachweis,
  Einsatzprotokoll), know (Eintrag-PDF), lookup (Bericht), status (SLA-Bericht); Druckansichten
  doku, tickets, runbooks, emergency.

## Agent-Auftrag (Vorlage)

> Du arbeitest am Stack emha.app (Details: ~/.claude/CLAUDE.md, Memory-Index). Paket <X> aus
> `docs/plans/2026-09-24-ausbau-playbook.md` im Worktree `/opt/work/<paket>` (Branch
> `feat/<paket>`, schon angelegt). Lies zuerst das Playbook (Abschnitt Arbeitsweise) und die
> betroffenen Module. Baue <Beschreibung>. Tests schreiben und grün, UI nach Playbook (Seitenkopf,
> stackDialog, zentrale Bausteine), hell/dunkel mitdenken. Committen mit
> `git commit -F <datei>` (Co-Authored-By-Zeile wie im Repo üblich). NICHT pushen nach main,
> NICHT deployen. Bericht: Commits, Dateien, Testzahlen, Migrationen, offene Punkte.

## Stand

- [x] Welle 1: A ✓ · B ✓ · C ✓ · D ✓ (live 545089b)
- [x] Welle 2: E ✓ · F ✓ · G ✓ · H ✓
- [ ] Welle 3: I ✓ · J ✓ · K ✓ · L · M · T (Phase 1 ✓)
- [ ] Welle 4: N · O · P · Q · R
- [ ] Welle 5: S (Konzept, dann Bau)
