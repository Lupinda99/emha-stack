# Werkzeug-Image für die statischen Prüfungen in scripts/ci.sh (ESLint, tsc). Enthält nur die
# Werkzeuge; der Quelltext wird beim Lauf schreibgeschützt unter /repo eingehängt.
FROM node:24-alpine
WORKDIR /lint
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# eslint.config.cjs und run.cjs liegen im Repo (/repo/scripts/lint) und finden die Pakete über
# NODE_PATH; tsconfig.json über typeRoots /lint/node_modules/@types.
ENV NODE_PATH=/lint/node_modules
WORKDIR /repo
USER node
