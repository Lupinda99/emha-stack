'use strict';
const { createApp } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`sites-gateway listening on :${PORT} (suffix ${app.siteSuffix})`);
});
