FROM node:24-bookworm-slim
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
COPY videoopts.js ./
COPY server.js lib.js contacts.js contacts2.js documents.js pdftools.js ocr.js certs.js msgconvert.js charset.js dataformats.js imagepresets.js ./
COPY lib ./lib
COPY public ./public
RUN mkdir -p /tmp/convert-jobs && chown -R node:node /tmp/convert-jobs /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
