FROM node:20-alpine
WORKDIR /app
# DejaVu Sans: an actual embeddable Unicode TTF for pdfkit-generated PDFs (see server.js's PDF
# export code). pdfkit's built-in "Helvetica" standard font only has WinAnsiEncoding and no
# ToUnicode CMap, so text extraction tools (pdftotext, copy-paste in some viewers) mangle
# non-ASCII characters like German umlauts into "�" even though the glyph itself is usually fine —
# an embedded TTF sidesteps the whole class of problem and gives full Unicode support besides.
RUN apk add --no-cache font-dejavu
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js agent-api.js request-context.js sync-suggestions.js permissions.js command-state.js feature-flags.js rate-limit.js metrics.js checks.js device-groups.js retention.js rmm-monitor.js rmm-routes.js crypto-fields.js import-scan.js bulk-import.js windows-import.js rmm-import.js device-match.js ./
# Demo-Daten: liegt im Image, damit `docker compose exec doku node seed-demo.js` ohne Mount geht.
COPY seed-demo.js ./
# schema.sql ist in migrations/001_baseline.sql aufgegangen (Masterplan Kap. 150).
COPY migrations ./migrations
COPY data ./data
COPY public ./public
RUN mkdir -p /app/uploads && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
