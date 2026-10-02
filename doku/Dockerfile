FROM node:24-alpine
WORKDIR /app
# DejaVu Sans: an actual embeddable Unicode TTF for pdfkit-generated PDFs (see server.js's PDF
# export code). pdfkit's built-in "Helvetica" standard font only has WinAnsiEncoding and no
# ToUnicode CMap, so text extraction tools (pdftotext, copy-paste in some viewers) mangle
# non-ASCII characters like German umlauts into "�" even though the glyph itself is usually fine —
# an embedded TTF sidesteps the whole class of problem and gives full Unicode support besides.
RUN apk add --no-cache font-dejavu
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js agent-api.js request-context.js sync-suggestions.js permissions.js command-state.js feature-flags.js rate-limit.js metrics.js checks.js device-groups.js retention.js rmm-monitor.js rmm-routes.js crypto-fields.js import-scan.js bulk-import.js windows-import.js rmm-import.js device-match.js id-param.js llm-json.js documents.js documents-routes.js assets.js assets-routes.js attachments-routes.js rack-routes.js tools-routes.js central-customers.js data-migrations.js trash.js policies.js policy-store.js policy-routes.js scripts.js scripts-routes.js script-library.js script-library-routes.js job-schedule.js job-engine.js jobs-routes.js hold-routes.js agent-revoke-routes.js command-queue.js patches.js patch-engine.js patch-routes.js flag-routes.js incident-routes.js terminal-routes.js files-routes.js agent-releases.js agent-update-public.pem remote-routes.js software-routes.js network-routes.js rmm-admin-routes.js rmm-report.js rmm-monthly-report-routes.js notification-routes.js customer-groups-routes.js agent-extras.js reboot-requests.js software-inventory.js swupdates.js swupdate-engine.js swupdate-routes.js backups.js backup-engine.js backup-routes.js av.js av-engine.js av-routes.js device-secrets-routes.js snmp-routes.js deadline-reminder-routes.js device-file-routes.js device-merge.js network-plan.js network-plan-routes.js secret-routes.js user-nav-routes.js m365-routes.js agent-lifecycle.js offboarding-routes.js customer-tab-counts.js package-availability.js rmm-overview-routes.js rmm-reconcile-routes.js signing-routes.js automation-routes.js ./
# Demo-Daten: liegt im Image, damit `docker compose exec doku node seed-demo.js` ohne Mount geht.
COPY seed-demo.js seed-demo-rmm.js ./
# Hilfsmodule (z. B. lib/anthropic-guard.js): ohne diese Zeile startet der Container mit MODULE_NOT_FOUND.
COPY lib ./lib
# schema.sql ist in migrations/001_baseline.sql aufgegangen (Masterplan Kap. 150).
COPY migrations ./migrations
COPY data ./data
COPY public ./public
RUN mkdir -p /app/uploads && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
