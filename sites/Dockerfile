FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Alles außer dem, was .dockerignore ausschließt (Tests, Daten, Secrets, node_modules) —
# neue Dateien brauchen keine eigene COPY-Zeile mehr (Architektur-Review S3).
COPY . .
USER node
EXPOSE 3000
CMD ["node", "server.js"]
