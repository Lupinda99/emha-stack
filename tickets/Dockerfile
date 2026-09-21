FROM node:20-alpine AS build
WORKDIR /app
# better-sqlite3 compiles a native addon; python3/make/g++ are build-time only and don't survive
# into the final stage below.
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server.js seed-demo.js ./
COPY lib ./lib
COPY public ./public
# /data hält die SQLite-Datei; /data/attachments die hochgeladenen und per E-Mail eingegangenen
# Dateien (dasselbe Volume, damit ein Backup beides erfasst). Beides gehört `node`, sonst kann der
# Dienst als USER node nichts schreiben.
RUN mkdir -p /data/attachments && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
