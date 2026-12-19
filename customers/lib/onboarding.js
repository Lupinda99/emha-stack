// „Kunde einrichten" — Ablauf in der Kundenakte (Paket P13 on-offboarding, Teil A).
//
// Neun Schritte, jeder idempotent, Zustand je Schritt in `onboarding_steps` (Migration 18):
// offen | erledigt | übersprungen, mit Kurztext (`detail`), Zeitpunkt und Person. Die Schritte
// nutzen nur VORHANDENE Wege — keine neue Fachlogik in fremden Apps:
//   stammdaten, kontakte  lokal geprüft (Pflichtfelder, ≥ 1 Ansprechpartner mit E-Mail)
//   doku                  doku übernimmt jeden neuen Kunden per Abgleich; geprüft über die
//                         Cockpit-Route GET doku /api/internal/customers/:id/summary (200 = da)
//   vertrag               Deep-Link in tickets (Verträge, Vorlage „Standard"), erledigt, sobald
//                         tickets einen Vertrag meldet (summary, kind "contract")
//   portal                Portal einschalten + Einladung an den Hauptkontakt (eigene Wege von
//                         customers: updateCustomer + portal-admin/settings-mail)
//   monitore              status POST /api/internal/monitors/from-lookup (domain + ssl) für die
//                         Domain aus „Website" — dieselbe Übernahme-Route wie aus lookup
//   wissen                Deep-Link in know (neuer Eintrag, Kunde vorbefüllt — Muster P5),
//                         erledigt, sobald know Einträge zählt
//   notfall               Deep-Link in emergency (Szenarien aus Vorlage), erledigt, sobald das
//                         Notfallhandbuch > 0 % hat
//   enrollment            „Agent installieren“: Deep-Link in doku (Kunde › RMM › Installation: Registrierungs-Profil,
//                         30 Tage; Route /agent-installieren in doku/public/deep-link.js) — doku
//                         meldet Profile nicht nach außen, deshalb von Hand abhaken
// Pflicht sind stammdaten, kontakte, doku, vertrag (vertrag darf übersprungen werden). Sind alle
// Pflichtschritte erledigt/übersprungen, schreibt der Ablauf EINMAL die Zeile „abschluss" und das
// Ereignis `customer.onboarded` (P2-Katalog).
//
// Deep-Links tragen keinen Hostnamen: { app, path, params } — die Oberfläche baut daraus mit
// window.stack.url(app) die Adresse (Bauregel: kein Hostname im Code).
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const { plural } = require("@emha/stack-core/plural");
const { inApp, theApp } = require("../public/app-phrases");

const STEPS = [
  { key: "stammdaten", label: "Stammdaten vollständig", required: true, mode: "check", skippable: false, hint: "Name, Straße, PLZ, Ort und E-Mail oder Telefon im Stammsatz." },
  { key: "kontakte", label: "Ansprechpartner mit E-Mail", required: true, mode: "check", skippable: false, hint: "Mindestens ein Ansprechpartner mit E-Mail-Adresse — er bekommt Portal-Einladung und Benachrichtigungen." },
  { key: "doku", label: "Kunde in der IT-Dokumentation", required: true, mode: "check", app: "doku", skippable: false, hint: `${theApp("doku", true)} übernimmt neue Kunden beim nächsten Abgleich (wenige Minuten).` },
  { key: "vertrag", label: "Vertrag aus Vorlage „Standard“", required: true, mode: "open", app: "tickets", skippable: true, hint: `Vertrag ${inApp("tickets")} anlegen; gilt als erledigt, sobald ${theApp("tickets")} einen Vertrag dieses Kunden kennt.` },
  { key: "portal", label: "Kundenportal und Einladung an den Hauptkontakt", required: false, mode: "run", skippable: true, hint: "Schaltet das Portal ein und lädt den Hauptkontakt ein (Zugang: eigene Tickets, falls noch keiner gesetzt)." },
  { key: "monitore", label: "Domain- und Website-Überwachung", required: false, mode: "run", app: "status", skippable: true, hint: `Legt ${inApp("status")} Domain-Ablauf und Zertifikat für die Domain aus „Website“ an.` },
  { key: "wissen", label: "Wissensbereich", required: false, mode: "open", app: "know", skippable: true, hint: `Der Kundenbereich entsteht ${inApp("know")} mit dem ersten Eintrag.` },
  { key: "notfall", label: "Notfallkarte aus Vorlage", required: false, mode: "open", app: "emergency", skippable: true, hint: `${inApp("emergency", true)} die Szenarien aus der Vorlage übernehmen; erledigt, sobald das Notfallhandbuch begonnen ist.` },
  { key: "enrollment", label: "Agent installieren", required: false, mode: "open", app: "doku", skippable: true, manual: true, hint: `${inApp("doku", true)} bei „Agent installieren“ die Installationsdatei des Standorts erzeugen (Registrierungsprofil, 30 Tage gültig) und hier abhaken.` },
];
const KEYS = STEPS.map((s) => s.key);
const DONE_KEY = "abschluss";
const STATES = ["open", "done", "skipped"];
const STATE_WORDS = { open: "offen", done: "erledigt", skipped: "übersprungen" };
const STATE_SIGNS = { open: "–", done: "✓", skipped: "→" };
const PROBE_TIMEOUT_MS = 4000;

function stepDef(key) {
  return STEPS.find((s) => s.key === key) || null;
}

function customerRef(id) {
  return `emha:customers:customer:${id}`;
}

// Deep-Link je Schritt. `local` heißt: Aktion in der Kundenakte selbst.
function linkFor(key, customer) {
  const id = customer.id;
  const from = customerRef(id);
  switch (key) {
    case "stammdaten": return { local: "edit", label: "Stammdaten bearbeiten" };
    case "kontakte": return { local: "new-contact", label: "Ansprechpartner anlegen" };
    case "doku": return { app: "doku", path: "/#/it-doku", params: { customer: id }, label: `${inApp("doku", true)} öffnen` };
    case "vertrag": return { app: "tickets", path: "/#/contracts", params: { customer: id, vorlage: "standard", from }, label: `Vertrag ${inApp("tickets")} anlegen` };
    case "portal": return { local: "portal", label: "Kundenportal-Karte" };
    case "monitore": return { app: "status", path: "/#/monitors", params: { customer: id }, label: `${inApp("status", true)} öffnen` };
    case "wissen": return { app: "know", path: "/", params: { from, customer: id, title: `Kundenüberblick ${customer.name}` }, label: "Ersten Eintrag anlegen" };
    case "notfall": return { app: "emergency", path: "/#/kunden", params: { customer: id, vorlage: "standard" }, label: `Notfallkarte ${inApp("emergency")} anlegen` };
    case "enrollment": return { app: "doku", path: "/#/agent-installieren", params: { customer: id }, label: `Agent installieren ${inApp("doku")}` };
    default: return null;
  }
}

// --- lokale Prüfungen --------------------------------------------------------------------------------
function missingMasterData(c) {
  const missing = [];
  if (!String(c.name || "").trim()) missing.push("Name");
  if (!String(c.street || "").trim()) missing.push("Straße");
  if (!String(c.zip || "").trim()) missing.push("PLZ");
  if (!String(c.city || "").trim()) missing.push("Ort");
  if (!String(c.email || "").trim() && !String(c.phone || "").trim()) missing.push("E-Mail oder Telefon");
  return missing;
}

function localCheck(key, customer, contacts) {
  if (key === "stammdaten") {
    const missing = missingMasterData(customer);
    return missing.length ? { state: "open", detail: `Fehlt: ${missing.join(", ")}` } : { state: "done", detail: "Pflichtfelder ausgefüllt" };
  }
  if (key === "kontakte") {
    const list = contacts || [];
    const withMail = list.filter((k) => String(k.email || "").trim());
    if (!withMail.length) return { state: "open", detail: list.length ? `${list.length} Ansprechpartner, keiner mit E-Mail` : "Noch kein Ansprechpartner" };
    return { state: "done", detail: `${withMail.length} Ansprechpartner mit E-Mail` };
  }
  return null;
}

// Hostname aus „Website" (ohne Schema/Pfad/Port); Domain = ohne führendes www.
function domainOf(website) {
  const raw = String(website || "").trim();
  if (!raw) return null;
  let host;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
  return { host, domain: host.replace(/^www\./, "") };
}

// --- Fan-out (gleiches Geheimnis und Muster wie das Cockpit) -----------------------------------------
async function callApp(slug, pathname, { method = "GET", body, fetchImpl, timeoutMs = PROBE_TIMEOUT_MS }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Dienst-Token (aud = App, iss customers), im Übergang zusätzlich das Fan-out-Geheimnis.
    const res = await serviceFetch(slug, `http://${slug}:3000${pathname}`, {
      fetch: fetchImpl,
      iss: "customers",
      method,
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

// Ergebnistexte, die vor der Umstellung gespeichert wurden, nennen noch das Kürzel („In doku vorhanden“, „Noch kein Eintrag in know“).
// Beim Anzeigen übersetzt, die gespeicherten Daten bleiben unverändert.
const LEGACY_IN = new RegExp(`(^|[^\\w/.:#-])([Ii]n) (doku|tickets|status|know|emergency)(?![\\w/#@-]|[.:][\\w/])`, "g");
function modernDetail(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(LEGACY_IN, (m, pre, word, slug) => pre + inApp(slug, word === "In"));
}

function summaryItems(r) {
  return r && r.data && Array.isArray(r.data.items) ? r.data.items : [];
}
function countOf(items, label) {
  const it = items.find((i) => i && i.label === label);
  const n = it ? Number(String(it.value).replace(/[^\d.-]/g, "")) : NaN;
  return Number.isFinite(n) ? n : 0;
}

// Antwort der summary-Route → Zustand. null = nichts Neues (Zustand bleibt, z. B. App nicht erreichbar).
function interpretSummary(key, r, appLabel) {
  if (!r || r.status === 0 || r.status >= 500) return { keep: true, detail: `${appLabel} gerade nicht erreichbar` };
  if (r.status === 404) {
    return key === "doku"
      ? { state: "open", detail: `Noch nicht ${inApp("doku")} — der Kunde wird beim nächsten Abgleich übernommen` }
      : { keep: true, detail: `${appLabel} kennt den Kunden noch nicht (Abgleich läuft)` };
  }
  if (!r.ok) return { keep: true, detail: `${appLabel} antwortet mit Fehler ${r.status}` };
  const items = summaryItems(r);
  switch (key) {
    case "doku": return { state: "done", detail: `${inApp("doku", true)} vorhanden` };
    case "vertrag": {
      const contract = items.find((i) => i && i.kind === "contract");
      return contract ? { state: "done", detail: `Vertrag vorhanden: ${String(contract.label || "").slice(0, 80)}` } : { keep: true, detail: `Noch kein Vertrag ${inApp("tickets")}` };
    }
    case "monitore": {
      const n = countOf(items, "Überwachte Dienste");
      return n > 0 ? { state: "done", detail: `${n} überwachte Dienste ${inApp("status")}` } : { keep: true, detail: `Noch kein Monitor ${inApp("status")}` };
    }
    case "wissen": {
      const n = countOf(items, "KB-Einträge");
      return n > 0 ? { state: "done", detail: `${plural(n, "Eintrag", "Einträge")} ${inApp("know")}` } : { keep: true, detail: `Noch kein Eintrag ${inApp("know")}` };
    }
    case "notfall": {
      const n = countOf(items, "Notfallhandbuch");
      return n > 0 ? { state: "done", detail: `Notfallhandbuch zu ${n} % ausgefüllt` } : { keep: true, detail: "Notfallhandbuch noch leer" };
    }
    default: return { keep: true };
  }
}

const REMOTE = {
  doku: { slug: "doku" },
  vertrag: { slug: "tickets" },
  monitore: { slug: "status" },
  wissen: { slug: "know" },
  notfall: { slug: "emergency" },
};

// --- Ablauf -------------------------------------------------------------------------------------------
function createOnboarding({ db, fetchImpl, logChange, emit, enablePortal, setPortalAccess, invite, now = () => Date.now(), log = console }) {
  const q = {
    all: db.prepare("SELECT key, state, detail, done_at, by, updated_at FROM onboarding_steps WHERE customer_id = ?"),
    upsert: db.prepare(
      `INSERT INTO onboarding_steps (customer_id, key, state, detail, done_at, by, updated_at) VALUES (@customer_id, @key, @state, @detail, @done_at, @by, @updated_at)
       ON CONFLICT(customer_id, key) DO UPDATE SET state = excluded.state, detail = excluded.detail, done_at = excluded.done_at, by = excluded.by, updated_at = excluded.updated_at`
    ),
    detailOnly: db.prepare("UPDATE onboarding_steps SET detail = ?, updated_at = ? WHERE customer_id = ? AND key = ?"),
    contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, name COLLATE NOCASE ASC"),
  };

  function states(customerId) {
    return new Map(q.all.all(customerId).map((r) => [r.key, r]));
  }

  // Schreibt nur bei einer Änderung von Zustand oder Text; done_at/by bleiben bei gleichem Zustand.
  function save(customerId, key, { state, detail }, by, current) {
    const t = now();
    const prev = current || states(customerId).get(key);
    if (prev && prev.state === state) {
      if (detail != null && detail !== prev.detail) q.detailOnly.run(detail, t, customerId, key);
      return;
    }
    // "" löscht den Hinweis, null/undefined behält den bisherigen.
    let nextDetail;
    if (detail === "") nextDetail = null;
    else if (detail == null) nextDetail = (prev && prev.detail) || null;
    else nextDetail = String(detail).slice(0, 300);
    q.upsert.run({
      customer_id: customerId, key, state, detail: nextDetail,
      done_at: state === "open" ? null : t, by: state === "open" ? null : by || null, updated_at: t,
    });
  }

  function view(customer) {
    const map = states(customer.id);
    const contacts = q.contacts.all(customer.id);
    const steps = STEPS.map((def) => {
      const local = localCheck(def.key, customer, contacts);
      const row = map.get(def.key);
      const state = local ? local.state : row ? row.state : "open";
      const detail = local ? local.detail : row ? row.detail : null;
      return {
        key: def.key, label: def.label, required: def.required, mode: def.mode, app: def.app || null, hint: def.hint,
        skippable: def.skippable, manual: !!def.manual, state, stateWord: STATE_WORDS[state], sign: STATE_SIGNS[state],
        detail: modernDetail(detail) || null, doneAt: state === "open" ? null : row ? row.done_at : null, by: state === "open" ? null : row ? row.by : null,
        link: linkFor(def.key, customer),
      };
    });
    const done = map.get(DONE_KEY);
    const requiredOpen = steps.filter((s) => s.required && s.state === "open").map((s) => s.key);
    return { steps, complete: !!done, completedAt: done ? done.done_at : null, completedBy: done ? done.by : null, requiredOpen, progress: { done: steps.filter((s) => s.state !== "open").length, total: steps.length } };
  }

  // Lokale Prüfungen festschreiben und — wenn alle Pflichtschritte stehen — EINMAL abschließen.
  function settle(customer, by) {
    const contacts = q.contacts.all(customer.id);
    const map = states(customer.id);
    for (const key of ["stammdaten", "kontakte"]) save(customer.id, key, localCheck(key, customer, contacts), by, map.get(key));
    const after = states(customer.id);
    if (after.has(DONE_KEY)) return false;
    const allSet = STEPS.filter((s) => s.required).every((s) => {
      const r = after.get(s.key);
      return r && (r.state === "done" || r.state === "skipped");
    });
    if (!allSet) return false;
    const t = now();
    q.upsert.run({ customer_id: customer.id, key: DONE_KEY, state: "done", detail: "Pflichtschritte erledigt", done_at: t, by: by || null, updated_at: t });
    if (logChange) logChange(customer.id, { actor: by, summary: "Einrichtung abgeschlossen (alle Pflichtschritte erledigt)" });
    if (emit) {
      try {
        emit("customer.onboarded", customer, { actor: by }, { steps: STEPS.filter((s) => (after.get(s.key) || {}).state === "done").map((s) => s.key) });
      } catch (err) {
        if (log && log.error) log.error("customers: Ereignis customer.onboarded fehlgeschlagen:", err && err.message);
      }
    }
    return true;
  }

  async function checkRemote(customer, key, by) {
    const spec = REMOTE[key];
    if (!spec) return;
    const r = await callApp(spec.slug, `/api/internal/customers/${encodeURIComponent(customer.id)}/summary`, { fetchImpl });
    const res = interpretSummary(key, r, theApp(spec.slug, true));
    const map = states(customer.id);
    const cur = map.get(key);
    if (res.keep) {
      // Nichts Neues: ein erledigter/übersprungener Schritt bleibt, ein offener bekommt den Hinweis.
      if (!cur || cur.state === "open") save(customer.id, key, { state: "open", detail: res.detail || null }, by, cur);
      return;
    }
    // Ein übersprungener Schritt wird durch einen späteren Fund zu „erledigt", nie zurück zu „offen".
    if (res.state === "open" && cur && cur.state !== "open") return;
    save(customer.id, key, res, by, cur);
  }

  async function check(customer, { by } = {}) {
    await Promise.all(Object.keys(REMOTE).map((key) => checkRemote(customer, key, by)));
    settle(customer, by);
    return view(customer);
  }

  async function runPortal(customer, ctx) {
    if (!ctx.canPortal) return { status: 403, error: "Das Kundenportal einzuschalten braucht das Recht „Kundenportal freischalten“." };
    const cur = states(customer.id).get("portal");
    if (cur && cur.state === "done") return { ok: true, already: true };
    const contacts = q.contacts.all(customer.id).filter((k) => String(k.email || "").trim());
    const main = contacts.find((k) => k.is_primary) || contacts[0];
    if (!main) return { status: 400, error: "Kein Ansprechpartner mit E-Mail — zuerst den Schritt „Ansprechpartner“ erledigen." };
    let row = customer;
    if (!row.portal_enabled) row = enablePortal(row, ctx) || row;
    const fresh = db.prepare("SELECT * FROM contacts WHERE id = ?").get(main.id);
    if (!fresh.portal_access || fresh.portal_access === "none") setPortalAccess(fresh, "own", ctx);
    const contact = db.prepare("SELECT * FROM contacts WHERE id = ?").get(main.id);
    const sent = await invite(contact, ctx);
    if (!sent.ok) {
      save(customer.id, "portal", { state: "open", detail: `Portal an, Einladung fehlgeschlagen: ${sent.error}` }, ctx.by);
      return { status: sent.status || 502, error: sent.error };
    }
    save(customer.id, "portal", { state: "done", detail: `Portal an, Einladung an ${contact.name} gesendet` }, ctx.by);
    return { ok: true };
  }

  async function runMonitors(customer, ctx) {
    if (!ctx.isAdmin) return { status: 403, error: `Monitore anlegen dürfen nur Administratoren (wie ${inApp("status")}).` };
    const cur = states(customer.id).get("monitore");
    if (cur && cur.state === "done") return { ok: true, already: true };
    const d = domainOf(customer.website);
    if (!d) return { status: 400, error: "Im Stammsatz steht keine gültige Website — Domain fehlt." };
    const known = await callApp("status", `/api/internal/customers/${encodeURIComponent(customer.id)}/summary`, { fetchImpl });
    if (known.status === 404) return { status: 409, error: `${theApp("status", true)} kennt den Kunden noch nicht (Abgleich läuft). Bitte in ein paar Minuten erneut ausführen.` };
    if (!known.ok) return { status: 503, error: `${theApp("status", true)} ist gerade nicht erreichbar.` };
    const made = [];
    for (const [type, host, label] of [["domain", d.domain, "Domain-Ablauf"], ["ssl", d.host, "Zertifikat"]]) {
      const r = await callApp("status", "/api/internal/monitors/from-lookup", { method: "POST", body: { type, host, customerCentralId: customer.id }, fetchImpl });
      if (!r.ok) return { status: 502, error: `${theApp("status", true)} hat „${label} ${host}“ abgelehnt${r.data && r.data.error ? `: ${r.data.error}` : ""}.` };
      made.push(`${label} ${host}${r.data && r.data.existing ? " (schon da)" : ""}`);
    }
    save(customer.id, "monitore", { state: "done", detail: made.join(", ") }, ctx.by);
    if (logChange) logChange(customer.id, { actor: ctx.by, summary: `Einrichtung: Überwachung ${inApp("status")} angelegt (${made.join(", ")})` });
    return { ok: true };
  }

  // „Ausführen": Prüfschritte prüfen neu, Ausführschritte führen aus. Idempotent.
  async function run(customer, key, ctx) {
    const def = stepDef(key);
    if (!def) return { status: 404, error: "Unbekannter Schritt" };
    let r = { ok: true };
    if (key === "portal") r = await runPortal(customer, ctx);
    else if (key === "monitore") r = await runMonitors(customer, ctx);
    else if (REMOTE[key]) await checkRemote(customer, key, ctx.by);
    const fresh = ctx.reload ? ctx.reload() || customer : customer;
    settle(fresh, ctx.by);
    return { ...r, view: view(fresh) };
  }

  // Von Hand: „erledigt" (nur Schritte zum Öffnen/Ausführen), „übersprungen" (wenn erlaubt), „offen".
  function mark(customer, key, state, ctx) {
    const def = stepDef(key);
    if (!def) return { status: 404, error: "Unbekannter Schritt" };
    if (!STATES.includes(state)) return { status: 400, error: "Zustand muss offen, erledigt oder übersprungen sein" };
    if (def.mode === "check") return { status: 400, error: "Dieser Schritt wird geprüft, nicht abgehakt." };
    if (state === "skipped" && !def.skippable) return { status: 400, error: "Dieser Schritt lässt sich nicht überspringen." };
    const note = String(ctx.note || "").trim().slice(0, 200);
    const detail = state === "done" ? note || "von Hand abgehakt" : state === "skipped" ? note || "übersprungen" : ""; // "" = Hinweis löschen (Wieder öffnen)
    save(customer.id, key, { state, detail }, ctx.by);
    if (logChange) logChange(customer.id, { actor: ctx.by, summary: `Einrichtung: „${def.label}“ ${STATE_WORDS[state]}${note ? ` — ${note}` : ""}` });
    settle(customer, ctx.by);
    return { ok: true, view: view(customer) };
  }

  return { view, check, run, mark, settle, states };
}

module.exports = { STEPS, KEYS, DONE_KEY, STATE_WORDS, createOnboarding, localCheck, interpretSummary, domainOf, linkFor, missingMasterData, callApp, modernDetail };
