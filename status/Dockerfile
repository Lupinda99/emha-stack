FROM node:24-alpine AS build
WORKDIR /app
# better-sqlite3 compiles a native addon; python3/make/g++ are build-time only and don't survive
# into the final stage below.
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-alpine
WORKDIR /app
# iputils' ping needs CAP_NET_RAW to open an ICMP socket. Alpine's package already ships /bin/ping
# setuid-root, so it works for the unprivileged `node` user below without any extra capability
# wiring on our part.
RUN apk add --no-cache iputils
COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server.js seed-demo.js ./
COPY bin ./bin
COPY lib ./lib
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
