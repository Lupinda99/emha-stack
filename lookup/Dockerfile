FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js seed-demo.js ./
COPY lib ./lib
COPY data ./data
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data
# ping/mtr for the Pfad-Diagnose tab — both work unprivileged in this base image (Alpine's default
# ping_group_range lets any UID open ICMP sockets), verified against the non-root "node" user below.
RUN apk add --no-cache iputils-ping mtr
USER node
EXPOSE 3000
CMD ["node", "server.js"]
