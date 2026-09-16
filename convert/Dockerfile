FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache ffmpeg
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js contacts.js ./
COPY public ./public
RUN mkdir -p /tmp/convert-jobs && chown -R node:node /tmp/convert-jobs /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
