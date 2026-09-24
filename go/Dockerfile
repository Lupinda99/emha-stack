FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js schema.sql seed-demo.js ./
COPY lib ./lib
COPY routes ./routes
COPY data ./data
COPY test ./test
COPY public ./public
RUN mkdir -p /data/uploads/images /data/uploads/files && chown -R node:node /app /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
