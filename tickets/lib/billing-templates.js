// Exportvorlagen aus settings (Einstellungen → Abrechnung) für die Abrechnungsläufe. Nie mit
// Geheimnis — die API-Übertragung (lexoffice/sevDesk) macht settings selbst.
//
// Ist settings nicht erreichbar, gilt die zuletzt gelesene Liste (in der tickets-Tabelle
// `settings`, Schlüssel billing.templates.cache): der Dateiexport bleibt möglich, nur „Übertragen"
// nicht. Ohne CSV-Vorlage gibt es ein eingebautes Standard-CSV; DATEV braucht immer eine Vorlage
// (Berater-/Mandantennummer, Erlöskonten).
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const F = require("@emha/stack-core/billing-formats");
const S = require("./settings");

const CACHE_KEY = "billing.templates.cache";
const TIMEOUT_MS = 4000;
const FORMAT_KIND = { datev: "datev_csv", csv: "csv" };
const BUILTIN_CSV = { id: "builtin-csv", name: "Standard-CSV (eingebaut)", kind: "csv", isDefault: false, config: {} };

// Übertragen/Zurücknehmen (POST /api/internal/billing/push|cancel) laufen seit dem Re-Audit R2
// (Paket R-S1) über ein EIGENES Geheimnis BILLING_PUSH_SECRET, das nur tickets und settings kennen —
// nicht über das breite SETTINGS_INTERNAL_SECRET (das kennen neun Container). Ohne dieses
// Geheimnis ist Übertragen aus (503 mit Hinweis); Lesen der Vorlagen bleibt am breiten Geheimnis.
// Der Übertragungsaufruf wartet länger als die übrigen (settings fragt drüben bis zu drei Mal je
// 10 s an); läuft er trotzdem ab, ist der Ausgang UNKLAR (unclear), nicht „fehlgeschlagen".
const PUSH_TIMEOUT_MS = 45000;

function createTemplateClient({ db, baseUrl = process.env.SETTINGS_URL || "http://settings:3000", secret = process.env.SETTINGS_INTERNAL_SECRET || "", pushSecret = process.env.BILLING_PUSH_SECRET || "", fetchImpl = null, log = console } = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));

  function cached() {
    try {
      const v = JSON.parse(S.readRaw(db, CACHE_KEY) || "null");
      return v && Array.isArray(v.templates) ? v : null;
    } catch {
      return null;
    }
  }

  async function call(method, path, body, { auth = secret, timeoutMs = TIMEOUT_MS, name = "SETTINGS_INTERNAL_SECRET" } = {}) {
    if (!auth) throw Object.assign(new Error(`${name} fehlt — ${name === "BILLING_PUSH_SECRET" ? "Übertragen an das Buchhaltungssystem ist nicht eingerichtet" : "Vorlagen aus den Einstellungen sind nicht erreichbar"}`), { status: 503, notConfigured: true });
    const res = await serviceFetch("settings", `${root}${path}`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: auth,
      method,
      headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `settings antwortete ${res.status}`), { status: res.status, data });
    return data;
  }

  // Liste der aktiven Vorlagen: { templates, stale, at }.
  async function list() {
    try {
      const data = await call("GET", "/api/internal/billing/templates");
      const templates = Array.isArray(data.templates) ? data.templates : [];
      S.writeRaw(db, CACHE_KEY, JSON.stringify({ at: Date.now(), templates }), null);
      return { templates, stale: false, at: Date.now() };
    } catch (err) {
      const c = cached();
      if (log && log.warn) log.warn(`tickets: Exportvorlagen nicht abrufbar (${err.message})${c ? " — zuletzt bekannte Liste" : ""}`);
      return { templates: c ? c.templates : [], stale: true, at: c ? c.at : null };
    }
  }

  async function get(id) {
    const { templates } = await list();
    return templates.find((t) => String(t.id) === String(id)) || null;
  }

  // Vorlage für ein Dateiformat: ausdrücklich gewählt → die des Laufs (Snapshot) → Standard dieser
  // Art → erste aktive dieser Art → (nur CSV) eingebaut.
  async function pick(kind, { templateId = null, snapshotTemplate = null } = {}) {
    const { templates } = await list();
    if (templateId) {
      const t = templates.find((x) => String(x.id) === String(templateId));
      if (!t) return { error: "Exportvorlage nicht gefunden", status: 404 };
      if (t.kind !== kind) return { error: "Die Vorlage passt nicht zum gewählten Format", status: 400 };
      return { template: t };
    }
    if (snapshotTemplate && snapshotTemplate.kind === kind) return { template: snapshotTemplate };
    const t = templates.find((x) => x.kind === kind && x.isDefault) || templates.find((x) => x.kind === kind);
    if (t) return { template: t };
    if (kind === "csv") return { template: BUILTIN_CSV };
    return { error: "Keine DATEV-Vorlage eingerichtet (Einstellungen → Abrechnung)", status: 400 };
  }

  // Datei eines festgeschriebenen Laufs. Deterministisch: der DATEV-Zeitstempel ist der Zeitpunkt
  // des Festschreibens, damit derselbe Lauf immer dieselbe Datei ergibt.
  async function render(snapshot, { format, templateId = null, storno = false }) {
    const kind = FORMAT_KIND[format];
    if (!kind) return null;
    const chosen = await pick(kind, { templateId, snapshotTemplate: snapshot.template });
    if (chosen.error) return chosen;
    const cfg = F.normalizeConfig(kind, chosen.template.config);
    if (cfg.errors) return { error: `Die Vorlage „${chosen.template.name}“ ist unvollständig: ${Object.values(cfg.errors)[0]}`, status: 400 };
    const file = F.renderFile(kind, F.document(snapshot, cfg.value), cfg.value, { storno, now: snapshot.finalizedAt });
    if (file.error) return { error: file.error, status: 400 };
    return file;
  }

  // P2: Rechnungsentwurf über settings anlegen (lexoffice/sevDesk). Die Vorlage muss aktuell in
  // settings existieren und übertragen können — ein zwischengespeicherter Stand reicht hier nicht.
  async function push(snapshot, { templateId, actor }) {
    if (!pushSecret) return { status: 503, error: "Übertragen ist nicht eingerichtet (BILLING_PUSH_SECRET fehlt) — bitte den Beleg exportieren." };
    let template;
    try {
      template = ((await call("GET", `/api/internal/billing/templates/${encodeURIComponent(templateId)}`)) || {}).template;
    } catch (err) {
      return { status: err.status === 404 ? 404 : 503, error: err.status === 404 ? "Exportvorlage nicht gefunden" : "Die Einstellungen sind gerade nicht erreichbar — Übertragen später erneut versuchen" };
    }
    if (!template || !template.capabilities || !template.capabilities.push) return { status: 400, error: "Diese Vorlage überträgt nicht (nur lexoffice, sevDesk)" };
    const cfg = F.normalizeConfig(template.kind, template.config);
    if (cfg.errors) return { status: 400, error: `Die Vorlage „${template.name}“ ist unvollständig` };
    try {
      const r = await call("POST", "/api/internal/billing/push", { runNo: snapshot.runNo, templateId: template.id, document: F.document(snapshot, cfg.value), actor }, { auth: pushSecret, timeoutMs: PUSH_TIMEOUT_MS, name: "BILLING_PUSH_SECRET" });
      return { ...r, template };
    } catch (err) {
      // Kein HTTP-Status (Zeitüberschreitung, Netz) oder 5xx: drüben kann trotzdem ein Entwurf
      // entstanden sein — unklar. 4xx: eindeutig abgelehnt.
      const unclear = !err.status || err.status >= 500;
      return { status: err.status || 504, error: unclear && !err.status ? "Keine Antwort der Einstellungen — Ausgang der Übertragung unklar. Bitte in einigen Minuten erneut „Übertragen“: es wird zuerst nach dem Entwurf gesucht, kein zweiter angelegt." : err.message, externalId: err.data && err.data.externalId, externalUrl: err.data && err.data.externalUrl, unclear };
    }
  }

  // Storno eines übertragenen Laufs drüben (sevDesk-Entwurf löschen, sonst Hinweis). Ohne
  // BILLING_PUSH_SECRET: null (die Route gibt dann den Hinweis zum Stornieren von Hand).
  async function cancelPush(runNo) {
    if (!pushSecret) return null;
    return call("POST", "/api/internal/billing/cancel", { runNo }, { auth: pushSecret, name: "BILLING_PUSH_SECRET" });
  }

  return { list, get, pick, render, call, push, cancelPush, pushConfigured: () => !!pushSecret };
}

module.exports = { createTemplateClient, BUILTIN_CSV, FORMAT_KIND };
