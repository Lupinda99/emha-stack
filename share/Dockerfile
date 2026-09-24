FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY seed-demo.js ./
COPY lib ./lib
COPY public ./public
COPY test ./test
# Pre-create the shares mount point owned by node — a named volume mounted here on first run
# inherits an empty directory's permissions from the image, so this avoids a root-owned volume
# the app can't write into. tmp/ holds in-progress chunked uploads, branding/ holds per-share logos.
RUN mkdir -p /data/shares/files /data/shares/tmp /data/shares/branding && chown -R node:node /data/shares
USER node
EXPOSE 3000
CMD ["node", "server.js"]
