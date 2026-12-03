FROM node:24-alpine
# Sicherheitsupdates des Unterbaus: das Basis-Image hinkt den Paketquellen oft Wochen hinterher.
# OS_REFRESH (Kalenderwoche, von stack_aktualisieren und images-auffrischen.sh gesetzt) erneuert die Schicht.
ARG OS_REFRESH=
RUN echo "Unterbau-Stand ${OS_REFRESH:-ohne Angabe}" && apk upgrade --no-cache
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Gemeinsame Server-Bibliotheken (packages/stack-core, Compose-Kontext „core“; scripts/ci.sh
# übergibt ihn mit --build-context). Nur die Bibliotheken selbst, keine Tests.
COPY --from=core package.json *.js /app/node_modules/@emha/stack-core/
# Alles außer dem, was .dockerignore ausschließt (Tests, Daten, Secrets, node_modules) —
# neue Dateien brauchen keine eigene COPY-Zeile mehr (Architektur-Review S3).
COPY . .
# Pre-create the shares mount point owned by node — a named volume mounted here on first run
# inherits an empty directory's permissions from the image, so this avoids a root-owned volume
# the app can't write into. tmp/ holds in-progress chunked uploads, branding/ holds per-share logos.
RUN mkdir -p /data/shares/files /data/shares/tmp /data/shares/branding && chown -R node:node /data/shares
# Cache-Busting (Architektur-Review S4): jedes ?v=__BUILD__ unter public/ wird zur Build-Kennung.
# BUILD_ID setzt stack_aktualisieren (scripts/install/lib.sh) auf den Git-Stand; ohne Angabe
# (Handbau, CI) nimmt der Build eine Prüfsumme über public/. Kein ?v= mehr von Hand hochzählen.
ARG BUILD_ID=
RUN id="${BUILD_ID:-$(find public -type f -exec sha256sum {} + | sort | sha256sum | cut -c1-12)}" \
 && case "$id" in ""|*[!A-Za-z0-9._-]*) echo "BUILD_ID ungültig: $id" >&2; exit 1 ;; esac \
 && grep -rlF "__BUILD__" public | xargs -r sed -i "s/__BUILD__/$id/g"
USER node
EXPOSE 3000
CMD ["node", "server.js"]
