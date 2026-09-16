FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY lib ./lib
COPY public ./public
RUN chown -R node:node /app && mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
