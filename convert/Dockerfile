FROM node:24-bookworm-slim
# Sicherheitsupdates des Unterbaus: das Basis-Image hinkt den Paketquellen oft Wochen hinterher.
# OS_REFRESH (Kalenderwoche, von stack_aktualisieren und images-auffrischen.sh gesetzt) erneuert die Schicht.
ARG OS_REFRESH=
RUN echo "Unterbau-Stand ${OS_REFRESH:-ohne Angabe}" && apt-get update && apt-get -y upgrade && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Kein wget/curl auf diesem Debian-Basisimage (anders als das vorherige Alpine-Image) — der
# Healthcheck in docker-compose.yml ruft daher node selbst auf statt eines externen Tools.

# Debian statt Alpine: LibreOffice/Tesseract/Ghostscript/qpdf/poppler/libheif gibt es hier in
# vernünftigen, gepflegten Paketen; --no-install-recommends und gezielte LibreOffice-Komponenten
# (nur writer/calc/impress statt der vollen Suite) halten das Image kleiner.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libreoffice-writer libreoffice-calc libreoffice-impress \
    poppler-utils \
    ghostscript \
    qpdf \
    tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
    libheif-examples \
    fonts-dejavu-core fonts-liberation2 \
    openssl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Gemeinsame Server-Bibliotheken (packages/stack-core, Compose-Kontext „core“; scripts/ci.sh
# übergibt ihn mit --build-context). Nur die Bibliotheken selbst, keine Tests.
COPY --from=core package.json *.js /app/node_modules/@emha/stack-core/
# Alles außer dem, was .dockerignore ausschließt (Tests, Daten, Secrets, node_modules) —
# neue Dateien brauchen keine eigene COPY-Zeile mehr (Architektur-Review S3).
COPY . .
RUN mkdir -p /tmp/convert-jobs && chown -R node:node /tmp/convert-jobs /app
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
