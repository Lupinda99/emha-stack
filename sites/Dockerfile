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
USER node
EXPOSE 3000
CMD ["node", "server.js"]
