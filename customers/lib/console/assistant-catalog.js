// Sammel-Katalog des Assistenten (Paket P5): die Übergabe-Ziele ALLER Apps an einer Stelle,
// gefiltert auf das, was der angemeldete Nutzer darf. Der Assistent einer App (und das Widget)
// kennt so auch Aktionen anderer Apps — „Wissenseintrag anlegen", „Etikett drucken" — und schlägt
// sie als Übergabe vor (Deep-Link mit vorbefüllten Feldern, bestätigt wird in der Ziel-App).
//
// Quelle ist je App GET /api/internal/assistant-catalog (lib/assistant-catalog.js der App), im
// selben Fan-out-Muster wie /attention: parallel, je Modul ein Zeitbudget, ein Ausfall degradiert
// nur diese App. Die Antwort wird misstrauisch gelesen (assistant-handoff.js: bekannte App, bekannte
// Felder, wohlgeformtes Ziel; der Slug ist der des Moduls, nie der von der App behauptete) und 5
// Minuten gecacht. Der Kundenstamm führt seine eigenen Aktionen lokal, ohne Netzaufruf.
//
// Rechtefilter, serverseitig: ein Modul ohne Zugang (Authentik-Gruppe) wird gar nicht erst gefragt;
// eine Aktion mit `permission` bleibt nur, wenn der Nutzer das Recht hat (stack-perms; Admins
// immer). Was nicht erlaubt ist, wird nicht geliefert — nie als „gesperrt" angezeigt. Ist die
// Rechteauskunft nicht erreichbar, gilt der gesperrte Zustand (fail-closed): Aktionen mit Recht
// fallen weg, solche ohne Recht (z. B. nur öffnen) bleiben.
"use strict";

const H = require("@emha/stack-core/assistant-handoff");
const { fanout } = require("./fanout");
const { allowedWithCapability, bySlug, isAllowed, moduleUrl } = require("./modules");
const LOCAL = require("../assistant-catalog");

const TTL_MS = 5 * 60 * 1000;

function hostOf(slug, env) {
  try {
    return new URL(moduleUrl(slug, env)).host;
  } catch {
    return "";
  }
}

async function assistantCatalog({ groups = [], actor = "", uid = "", fetchImpl, cache, timeoutMs, env = process.env, permissionsFor } = {}) {
  const mods = allowedWithCapability("assistant", groups);
  const { results, degraded } = await fanout(mods, {
    capability: "assistant",
    pathname: "/api/internal/assistant-catalog",
    cache, ttlMs: TTL_MS, keyOf: (m) => `assistant:${m.slug}`,
    actor, groups, uid, timeoutMs, fetchImpl,
  });

  const raw = [];
  if (isAllowed(bySlug(LOCAL.APP), groups)) raw.push({ app: LOCAL.APP, actions: LOCAL.ACTIONS });
  // Der Slug ist der des Moduls — eine App darf nicht für eine andere sprechen.
  for (const r of results) raw.push({ app: r.slug, actions: r.data && typeof r.data === "object" ? r.data.actions : null });
  const entries = H.sanitizeCatalog(raw);

  const isAdmin = groups.includes("admins");
  let have = new Set();
  if (!isAdmin && entries.some((e) => e.actions.some((a) => a.permission))) {
    try {
      const answer = await permissionsFor(actor, uid || undefined);
      have = answer && answer.permissions instanceof Set ? answer.permissions : new Set();
    } catch {
      have = new Set();
    }
  }

  const catalog = [];
  for (const e of entries) {
    const actions = e.actions.filter((a) => !a.permission || isAdmin || have.has(a.permission));
    if (!actions.length) continue;
    catalog.push({ app: e.app, label: bySlug(e.app).label, host: hostOf(e.app, env), actions });
  }
  return { catalog, degraded };
}

module.exports = { assistantCatalog, TTL_MS };
