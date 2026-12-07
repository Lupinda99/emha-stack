// Cockpit-Endpunkt für den zentralen Kundenstamm (`customers`): docs/module/customers.md §"Für
// App-Entwickler" Schritt 6 / docs/superpowers/specs/2026-09-21-kundenstamm-design.md
// §"Kunden-Cockpit". Der Kundenstamm ruft GET /api/internal/customers/:centralId/summary direkt
// im Docker-Netz auf (kein Caddy, kein Login) und stempelt dabei ausschliesslich
// ein Dienst-Token — NICHT das app-eigene INTERNAL_SECRET, das Caddy nach dem
// forward_auth setzt. Diese Datei registriert deshalb eine EIGENE Auth-Sperre für /api/internal/*
// und wird in server.js VOR der normalen Internal-Auth-Sperre gemountet, damit der Kundenstamm
// diese eine Route erreicht, ohne go's eigenes Geheimnis zu kennen.
//
// go hat keine lokale Kundentabelle (Variante B im Integrations-Auftrag) — es gibt daher keinen
// lokalen "kennen wir diese central_id"-Check wie bei den Cache-Apps (Variante A). Die central_id
// kommt vom Kundenstamm selbst (der sie beim Aufruf schon als gültig kennt), ein zusätzlicher
// Netzwerk-Rundweg zur Validierung wäre zirkulär. Die Kacheln zeigen deshalb immer 0 statt 404,
// wenn go schlicht noch keine Kampagnen/Links für diesen Kunden hat — siehe Abgabe/Befunde.
"use strict";

const serviceAuth = require("@emha/stack-core/service-auth");
const { headerUtf8 } = require("@emha/stack-core/http");
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
const { pool } = require("../lib/db");
const { BASE_URL } = require("../lib/util");
const { sharedCustomersProxy } = require("../lib/customers");
const { withoutTrashed } = require("../lib/customer-trash");
const { BROKEN_ALERT_AFTER } = require("../lib/link-health");

// Gemeinsame Proxy-Instanz (lib/customers.js) für die Existenzprüfung (Wunsch 3) und die
// Papierkorb-Kennungen — ein 60-s-Cache für alle Routen.
const customersProxy = sharedCustomersProxy();

// Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.5): die Oberfläche von go ist für beschränkte
// Konten gesperrt (scopeLock in server.js), die Dienstpfade hier aber nicht. Fragt der Kundenstamm MIT
// genanntem Benutzer (X-Console-Actor, -Groups, -Uid), gilt dessen Kundenkreis: go speichert die zentrale
// Kundenkennung direkt an jeder Zeile (idType "text", lokale = zentrale ID); Zeilen fremder Kunden und —
// für Beschränkte — ohne Kunden fallen weg. OHNE Benutzer: SYSTEM (ungefiltert); verantwortlich ist dann
// die aufrufende Route im Kundenstamm (Kundenakte hinter dem Riegel).
const scopes = createScope({ app: "go", idType: "text", isAdmin: () => false, username: () => "" });
function consoleScope(req) {
  const actor = headerUtf8(req, "X-Console-Actor");
  if (!actor) return Promise.resolve(SYSTEM);
  const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
  return scopes.forUser(actor, groups, headerUtf8(req, "X-Console-Uid") || undefined);
}
const customerIdOf = (entry) => (entry && entry.customer ? entry.customer.id : null);

// Reine Zähl-Logik, unabhängig vom echten Pool testbar (jedes Objekt mit `.query(sql, params)`
// reicht).
async function buildSummary(db, centralId, baseUrl = BASE_URL) {
  const [campaigns, links] = await Promise.all([
    db.query("SELECT COUNT(*)::int AS n FROM campaigns WHERE customer_central_id = $1", [centralId]),
    db.query("SELECT COUNT(*)::int AS n FROM links WHERE customer_central_id = $1", [centralId]),
  ]);
  return {
    items: [
      { label: "Kampagnen", value: campaigns.rows[0].n, url: `${baseUrl}/app/#/campaigns?customer=${encodeURIComponent(centralId)}` },
      { label: "Links", value: links.rows[0].n, url: `${baseUrl}/app/#/links?customer=${encodeURIComponent(centralId)}` },
    ],
  };
}

function mount(app) {
  // Seit Paket service-auth: Dienst-Token vom Kundenstamm (alle drei Routen fragt nur customers an);
  // ohne gültiges Token 404.
  app.use("/api/internal", (req, res, next) => {
    if (!serviceAuth.authenticateService(req, { app: "go", allow: ["customers"] }).ok) return res.status(404).end();
    next();
  });

  app.get("/api/internal/customers/:centralId/summary", async (req, res) => {
    const centralId = String(req.params.centralId || "").trim();
    if (!centralId) return res.status(404).json({ error: "Nicht gefunden" });
    // Wunsch 3: eine central_id, die der Kundenstamm selbst nicht (mehr) kennt, ist 404 — vorher
    // lieferte go hier immer 0 (siehe Kommentar oben). `null` (Kundenstamm nicht erreichbar) bleibt
    // absichtlich beim alten Verhalten, sonst würde ein Netzfehler wie ein gelöschter Kunde aussehen.
    // Fremder Kunde des genannten Benutzers: dieselbe 404 wie ein unbekannter, vor jeder Abfrage.
    const scope = await consoleScope(req);
    if (!scope.has(centralId)) return res.status(404).json({ error: "Nicht gefunden" });
    const known = await customersProxy.exists(centralId);
    if (known === false) return res.status(404).json({ error: "Nicht gefunden" });
    res.json(await buildSummary(pool, centralId));
  });

  // --- Console-Fan-out: attention/search ------------------------------------------------------
  app.get("/api/internal/attention", async (req, res) => {
    const scope = await consoleScope(req);
    const out = await buildAttention(pool, BASE_URL, await customersProxy.trashedIds());
    res.json({ ...out, items: scope.filterRows(out.items, customerIdOf) });
  });
  app.get("/api/internal/search", async (req, res) => {
    const q = String(req.query.q || "").trim();
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 20));
    const scope = await consoleScope(req);
    const out = await buildSearch(pool, q, limit, BASE_URL, await customersProxy.trashedIds());
    res.json({ ...out, results: scope.filterRows(out.results, customerIdOf) });
  });
}

// Vertrag 2.2: URLs absolut MIT ?customer=<centralId> (Review 1, Befund 18) — sonst verliert die
// Shell beim Sprung den Kundenkontext.
function withCustomer(url, centralId) {
  return centralId ? `${url}?customer=${encodeURIComponent(centralId)}` : url;
}

// Fehlgeschlagene Sendungen (mailing_recipients.send_error) und abgelaufene Links = info (Auftrag).
// `trashed`: Kennungen der Kunden im zentralen Papierkorb — deren Zeilen fallen weg.
async function buildAttention(db, baseUrl = BASE_URL, trashed = null) {
  const [failed, expired, broken] = await Promise.all([
    db.query(
      `SELECT mr.id, mr.email, m.id AS mailing_id, m.name AS mailing_name, m.customer_central_id, m.customer_name
       FROM mailing_recipients mr JOIN mailings m ON m.id = mr.mailing_id
       WHERE mr.send_error IS NOT NULL AND m.archived_at IS NULL
       ORDER BY mr.id DESC LIMIT 200`
    ),
    db.query(
      `SELECT id, title, short_code, expires_at, customer_central_id, customer_name FROM links
       WHERE expires_at IS NOT NULL AND expires_at < now() AND archived_at IS NULL
       ORDER BY expires_at DESC LIMIT 200`
    ),
    // Link-Gesundheit (G-6): Ziel mindestens zweimal in Folge kaputt → Hinweis (auch in „Heute“,
    // kind "alarm" mit `since`). Ein einzelner Aussetzer des Ziels ist kein Befund.
    db.query(
      `SELECT id, title, short_code, target_url, health_detail, health_broken_since, customer_central_id, customer_name FROM links
       WHERE health_status = 'kaputt' AND health_fail_count >= $1 AND archived_at IS NULL AND (expires_at IS NULL OR expires_at > now())
       ORDER BY health_broken_since ASC LIMIT 200`,
      [BROKEN_ALERT_AFTER]
    ),
  ]);
  const items = [];
  for (const r of withoutTrashed(failed.rows, trashed)) {
    const url = withCustomer(`${baseUrl}/app/#/mailing/${r.mailing_id}`, r.customer_central_id);
    items.push({
      id: `go:mailing-failed-${r.id}`,
      severity: "info",
      module: "go",
      customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name || null } : null,
      object: { type: "mailing", label: r.mailing_name, url },
      problem: `Versand an ${r.email} fehlgeschlagen`,
      since: null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Öffnen", url },
    });
  }
  for (const l of withoutTrashed(expired.rows, trashed)) {
    const url = withCustomer(`${baseUrl}/app/#/link/${l.id}`, l.customer_central_id);
    items.push({
      id: `go:link-expired-${l.id}`,
      severity: "info",
      module: "go",
      customer: l.customer_central_id ? { id: l.customer_central_id, name: l.customer_name || null } : null,
      object: { type: "link", label: l.title || l.short_code, url },
      problem: `Link abgelaufen seit ${new Date(l.expires_at).toLocaleDateString("de-DE")}`,
      since: new Date(l.expires_at).toISOString(),
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Öffnen", url },
    });
  }
  for (const l of withoutTrashed(broken.rows, trashed)) {
    const url = withCustomer(`${baseUrl}/app/#/link/${l.id}`, l.customer_central_id);
    const since = l.health_broken_since ? new Date(l.health_broken_since).toISOString() : null;
    items.push({
      id: `go:link-broken-${l.id}`,
      severity: "warning",
      kind: "alarm",
      module: "go",
      customer: l.customer_central_id ? { id: l.customer_central_id, name: l.customer_name || null } : null,
      object: { type: "link", label: l.title || l.short_code, url },
      problem: `Link-Ziel kaputt: ${l.health_detail || "nicht erreichbar"}`,
      since,
      dueAt: since,
      impact: "Wer den Link anklickt, landet auf einer Fehlerseite.",
      owner: null,
      ownerName: null,
      action: { label: "Ziel prüfen", url },
    });
  }
  return { items };
}

// Kampagnen + Links (Auftrag: "search (Kampagnen/Links)"). q < 2 Zeichen liefert leer.
async function buildSearch(db, q, limit, baseUrl = BASE_URL, trashed = null) {
  if (String(q || "").trim().length < 2) return { results: [] };
  const needle = `%${q.trim()}%`;
  const [campaigns, links] = await Promise.all([
    db.query(
      `SELECT id, name, customer_central_id, customer_name FROM campaigns WHERE name ILIKE $1 ORDER BY created_at DESC LIMIT $2`,
      [needle, limit]
    ),
    db.query(
      `SELECT id, title, short_code, target_url, customer_central_id, customer_name FROM links
       WHERE archived_at IS NULL AND (title ILIKE $1 OR short_code ILIKE $1 OR target_url ILIKE $1)
       ORDER BY created_at DESC LIMIT $2`,
      [needle, limit]
    ),
  ]);
  const results = [];
  for (const c of withoutTrashed(campaigns.rows, trashed)) {
    results.push({
      type: "go-campaign",
      label: c.name,
      sub: null,
      url: withCustomer(`${baseUrl}/app/#/campaign/${c.id}`, c.customer_central_id),
      customer: c.customer_central_id ? { id: c.customer_central_id, name: c.customer_name || null } : null,
      score: c.name.toLowerCase().startsWith(q.trim().toLowerCase()) ? 2 : 1,
    });
  }
  for (const l of withoutTrashed(links.rows, trashed)) {
    results.push({
      type: "go-link",
      label: l.title || l.short_code,
      sub: l.target_url,
      url: withCustomer(`${baseUrl}/app/#/link/${l.id}`, l.customer_central_id),
      customer: l.customer_central_id ? { id: l.customer_central_id, name: l.customer_name || null } : null,
      score: (l.title || l.short_code).toLowerCase().startsWith(q.trim().toLowerCase()) ? 2 : 1,
    });
  }
  results.sort((a, b) => b.score - a.score);
  return { results: results.slice(0, limit) };
}

module.exports = { mount, buildSummary, buildAttention, buildSearch };
