'use strict';
const { createApp } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const app = createApp();

process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));

app.listen(PORT, () => console.log(`sites-admin listening on :${PORT}`));
