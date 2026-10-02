# Einzige Quelle dafür, WAS gesichert wird. Wird von scripts/backup.sh (schreibt das Backup) und
# von scripts/backup-restore-test.sh (prüft es zurück) gemeinsam gelesen — damit eine neue App mit
# eigenem Volume nicht still aus dem Backup fällt: der Restore-Test vergleicht diese Listen gegen
# den laufenden Cluster und meldet jede Datenbank und jedes Volume, das hier fehlt.
# Diese Datei wird nur eingebunden (source), nie selbst ausgeführt.

# Alle Anwendungsdatenbanken im Postgres-Cluster (ohne "postgres" selbst — die ist leer).
BACKUP_DATABASES="authentik doku know go profile"

# Named Volumes mit echten Nutzerinhalten. Präfix "stack_" kommt erst beim docker-Aufruf dazu.
BACKUP_VOLUMES="authentik_media know_uploads speak_library share_files doku_uploads go_uploads pass_data labels_data status_data lookup_data customers_data tickets_data tickets_reports runbooks_data emergency_data settings_data remote_data portal_data"

# Host-Pfade ausserhalb von Docker-Volumes mit echten Nutzerinhalten (2026-09-17: sites-gateway,
# siehe docs/superpowers/specs/2026-09-17-client-sites-hosting-design.md). Kein "stack_"-Praefix,
# das sind eigenstaendige Verzeichnisse auf dem Host, keine Docker-Volumes -- der Restore-Test
# vergleicht deshalb nicht automatisch dagegen, nur backup.sh liest diese Variable.
# /opt/client-sites-staging ist bewusst NICHT dabei: Test-/Entwurfsdaten, gleiche Konvention wie
# die uebrigen Staging-Secrets.
BACKUP_HOST_PATHS="/opt/client-sites"

# Bewusst NICHT gesichert — jeder Eintrag mit Begründung, sonst weiß in einem Jahr niemand mehr,
# ob das Absicht oder Vergessen war:
#   pg_data              — durch die pg_dumps oben abgedeckt; ein tar über ein laufendes
#                          Datenverzeichnis ist ohnehin nicht garantiert wiederherstellbar.
#   caddy_data           — nur Let's-Encrypt-Zertifikate, werden beim Neuaufbau automatisch
#   caddy_config           neu ausgestellt.
#   caddy_logs           — Zugriffsprotokoll des Perimeters. Forensik-Material fuer den Ernstfall,
#                          kein wiederherstellbarer Zustand; rotiert ohnehin selbst.
#   authentik_certs      — leer; Authentik hält seine Signaturzertifikate in der Datenbank.
#   authentik_templates  — leer; es sind keine eigenen Vorlagen hinterlegt.
#   redis_data           — reiner Cache und Aufgabenwarteschlange von Authentik; nach einem
#                          Neustart ohnehin leer, enthält keinen Zustand, der verloren gehen kann.
BACKUP_VOLUMES_SKIP="pg_data caddy_data caddy_config caddy_logs authentik_certs authentik_templates redis_data"
