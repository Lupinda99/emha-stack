'use strict'; require('@emha/stack-core/log-scrub').install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Dienst-Tokens (Paket service-auth 2026-10-01): eigene Identität für lib/service-auth.js.
require('@emha/stack-core/service-auth').configure({ app: 'sites' });
const { createApp } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`sites-gateway listening on :${PORT} (suffix ${app.siteSuffix})`);
});
