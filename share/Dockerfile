FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY public ./public
# Pre-create the shares mount point owned by node — a named volume mounted here on first run
# inherits an empty directory's permissions from the image, so this avoids a root-owned volume
# the app can't write into.
RUN mkdir -p /data/shares/files && chown -R node:node /data/shares
USER node
EXPOSE 3000
CMD ["node", "server.js"]
