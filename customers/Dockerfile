FROM node:24-alpine AS build
WORKDIR /app
# better-sqlite3 compiles a native addon; python3/make/g++ are build-time only and don't survive
# into the final stage below.
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server.js console-api.js seed-demo.js ./
COPY lib ./lib
COPY client ./client
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
