FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY test ./test
USER node
EXPOSE 3000
CMD ["node", "server.js"]
