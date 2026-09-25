FROM node:24-alpine
WORKDIR /app
# DejaVu Sans: an actual embeddable Unicode TTF for pdfkit-generated PDFs (see server.js's
# /api/entries/:id/pdf export). pdfkit's built-in "Helvetica" standard font only has
# WinAnsiEncoding and no ToUnicode CMap, so text extraction tools (pdftotext, copy-paste in some
# viewers) mangle non-ASCII characters like German umlauts into "�" even though the glyph itself
# is usually fine — an embedded TTF sidesteps the whole class of problem and gives full Unicode
# support besides.
RUN apk add --no-cache font-dejavu poppler-utils
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js schema.sql seed-demo.js ./
COPY lib ./lib
COPY public ./public
COPY handbuch ./handbuch
RUN mkdir -p /app/uploads && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
