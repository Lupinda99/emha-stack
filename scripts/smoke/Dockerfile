# Browser-Smoke (scripts/smoke/smoke.mjs). Das Playwright-Image bringt Chromium samt Systembibliotheken
# mit; die npm-Version von playwright muss zur Image-Version passen (beide 1.64.1).
FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /smoke
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY smoke.mjs ./
USER pwuser
CMD ["node", "smoke.mjs"]
