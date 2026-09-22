// Einstieg für den Authentik-Zugriff von `settings`.
//
//   const { getDirectory } = require("./lib/authentik");
//   const dir = getDirectory();              // Singleton aus der Umgebung
//   await dir.isSuperuser("a.schmidt");      // für requireAdmin (Vertrag 1), 60 s gecacht
//   await dir.usersInGroup("tool-tickets");  // für notify (Vertrag 5.3)
//
// Umgebung: AUTHENTIK_SETTINGS_TOKEN (Pflicht), AUTHENTIK_API_URL (Vorgabe
// http://authentik-server:9000), DOMAIN bzw. AUTHENTIK_PUBLIC_HOST (Vorgabe auth.<DOMAIN>).
"use strict";

const { createClient, AuthentikError } = require("./client");
const { createDirectory } = require("./directory");
const rules = require("./rules");
const modules = require("./modules");

let singleton = null;
function getDirectory() {
  if (!singleton) singleton = createDirectory({ client: createClient() });
  return singleton;
}

module.exports = { createClient, createDirectory, getDirectory, AuthentikError, rules, modules };
