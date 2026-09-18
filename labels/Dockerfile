FROM node:20-alpine
WORKDIR /app
# Ghostscript rasterizes the PNG export (label PDFs this same server just generated, at 300dpi) —
# a system package via apk, not a native npm build, so it doesn't need build-base/python3/g++.
RUN apk add --no-cache ghostscript
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js seed-demo.js ./
COPY lib ./lib
COPY public ./public
RUN chown -R node:node /app && mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
