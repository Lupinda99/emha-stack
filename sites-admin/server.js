'use strict'; require('@emha/stack-core/log-scrub').install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
const { createApp } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const app = createApp();

process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));

app.listen(PORT, () => console.log(`sites-admin listening on :${PORT}`));
