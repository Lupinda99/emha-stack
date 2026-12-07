// Routen der Abrechnungsläufe (#/abrechnung). Logik: lib/billing.js; Rechte: lib/permissions.js
// („Abrechnungsläufe" für alles, zusätzlich „Stornieren" fürs Storno; Beträge nur mit „Preise sehen").
//
//   GET    /api/billing/overview?month=JJJJ-MM      Kunden mit offenen Positionen + Läufe im Monat
//   GET    /api/billing/preview?month=&customerId=  Vorschau ohne Schreiben (legt keinen Entwurf an)
//   GET    /api/billing/runs?month=&customerId=     Läufe (ohne Positionen)
//   POST   /api/billing/runs                        { customerId, from, to } oder { month, all: true }
//   GET    /api/billing/runs/:id                    Lauf mit Positionen
//   POST   /api/billing/runs/:id/refresh            Entwurf neu rechnen
//   POST   /api/billing/runs/:id/finalize           { sha256 } → festschreiben
//   POST   /api/billing/runs/:id/push               { templateId } → Rechnungsentwurf (P2)
//   POST   /api/billing/runs/:id/cancel             { reason } → stornieren
//   DELETE /api/billing/runs/:id                    nur Entwurf
//   GET    /api/billing/runs/:id/export?format=pdf  Beleg aus dem Snapshot
//   GET    /api/billing/runs/:id/zaehlliste         Zählliste der Geräte-/Benutzerpauschalen (CSV)
//   GET    /api/billing/unit-classes                Zuordnung Gerätetyp → Klasse (Begriffe)
//   PUT    /api/billing/unit-classes                { server: [...], netzwerk: [...], arbeitsplatz: [...] }
"use strict";
const B = require("./billing");
const CT = require("./contracts");
const VIS = require("./visibility");
const billingPdf = require("./billing-pdf");
const F = require("@emha/stack-core/billing-formats");
const PRICING = require("./pricing");
const UP = require("./unit-pricing");
const PROJECTS = require("./projects");

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthRange(key) {
  if (!MONTH_RE.test(String(key || ""))) return null;
  const from = `${key}-01`;
  return { from, to: CT.addDays(CT.addMonths(from, 1), -1) };
}

function previousMonthKey(now = Date.now()) {
  const d = new Date(now);
  const y = d.getUTCMonth() === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
  const m = d.getUTCMonth() === 0 ? 12 : d.getUTCMonth();
  return `${y}-${String(m).padStart(2, "0")}`;
}

function registerBillingRoutes(app, { db, authUser, sendAsAttachment, pdfBuffer, brandName, branding, drawLogos, templates = null, onFinalized = null, centralBilling = null, ensureUnitCounts = null }) {
  const fail = (res, err) => {
    if (err instanceof B.BillingError) return res.status(err.status).json({ error: err.message, ...err.extra });
    throw err;
  };
  const getRun = (id) => db.prepare("SELECT * FROM billing_runs WHERE id = ?").get(Number(id) || 0);
  // Gerätezählungen (Pauschalen je Gerät/Benutzer) vor dem Rechnen sicherstellen. Ein Fehler hier
  // bricht nichts ab: fehlt die Zählung, meldet der Entwurf das als offenen Punkt.
  const ensureCounts = async (customerId, from, to, actor) => {
    if (!ensureUnitCounts) return;
    try {
      await ensureUnitCounts(customerId, from, to, actor);
    } catch (err) {
      console.error("tickets: Gerätezählung fehlgeschlagen:", err && err.message);
    }
  };

  app.get("/api/billing/overview", (req, res) => {
    const month = req.query.month ? String(req.query.month) : previousMonthKey();
    const range = monthRange(month);
    if (!range) return res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein" });
    const runs = db.prepare(`SELECT * FROM billing_runs WHERE period_from <= ? AND period_to >= ? AND ${req.scope.sql("customer_ref")} ORDER BY id DESC`).all(range.to, range.from).map((r) => B.runRow(db, r));
    const customers = db.prepare(`SELECT id FROM customers WHERE ${VIS.activeCustomerSql("id", req.scope)} ORDER BY name COLLATE NOCASE`).all();
    const rows = [];
    for (const c of customers) {
      const draft = B.computeDraft(db, { customerId: c.id, from: range.from, to: range.to });
      const mine = runs.filter((r) => r.customerId === c.id);
      if (!draft || (!draft.items.length && !mine.length)) continue;
      const sum = (kind) => draft.items.filter((i) => i.kind === kind).reduce((s, i) => s + (i.amountCents || 0), 0);
      rows.push({
        customerId: c.id, customer: draft.customer,
        open: {
          positions: draft.items.length,
          minutes: draft.totals.minutesBilled,
          materials: draft.items.filter((i) => i.kind === "material").length,
          timeCents: sum("zeit"), materialCents: sum("material"), feeCents: sum("pauschale"), overageCents: sum("mehrstunden"),
          unitCents: sum("geraete") + sum("benutzer"),
          netCents: draft.totals.netCents,
        },
        warnings: draft.warnings, blocking: draft.blocking,
        runs: mine.map((r) => ({ id: r.id, runNo: r.runNo, status: r.status, netCents: r.netCents })),
      });
    }
    // Nachzügler (offene Zeit/Material aus schon abgerechneten Zeiträumen, Mehrstunden-
    // Nachberechnung) sichtbar machen, damit sie nicht liegen bleiben.
    const late = rows.filter((r) => r.warnings.some((w) => w.code === "nachzuegler" || w.code === "nachberechnung")).map((r) => r.customer.name);
    res.json({ month, from: range.from, to: range.to, customers: rows, runs, lateCustomers: late });
  });

  // Vorschau (W0-1): was würde für diesen Kunden im Monat abgerechnet? Schreibt NICHTS — einen
  // Entwurf legt erst POST /api/billing/runs an (ausdrücklicher Knopf „Entwurf anlegen“). Vorher
  // erzeugte schon das bloße Ansehen einer Kundenzeile einen Entwurf.
  app.get("/api/billing/preview", async (req, res) => {
    const range = monthRange(req.query.month ? String(req.query.month) : previousMonthKey());
    if (!range) return res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein" });
    const customerId = Number(req.query.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ error: "Kunde erforderlich" });
    req.scope.require(customerId); // Kundenkreis vor der Existenzprüfung: fremd = unbekannt
    if (!db.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, customerId, res, req.scope)) return undefined;
    // Die Vorschau schreibt keinen Entwurf — eine Gerätezählung darf sie anlegen (sie ist Stand
    // der Daten, keine Abrechnung; vor dem Stichtag vorläufig).
    await ensureCounts(customerId, range.from, range.to, authUser(req).username);
    const b = await billingFor(customerId);
    const draft = B.computeDraft(db, { customerId, from: range.from, to: range.to, billing: b.billing, billingUnknown: b.unknown });
    if (!draft) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const existing = db.prepare("SELECT id FROM billing_runs WHERE customer_ref = ? AND period_from = ? AND period_to = ? AND status = 'entwurf'").get(customerId, range.from, range.to);
    res.json({
      customer: draft.customer, from: range.from, to: range.to, totals: draft.totals, warnings: draft.warnings, blocking: draft.blocking,
      existingDraftId: existing ? existing.id : null,
      items: PROJECTS.annotateItems(db, draft.items).map((it) => ({ projectId: it.projectId, projectName: it.projectName, position: it.position, kind: it.kind, day: it.day, text: it.text, qtyMilli: it.qtyMilli, unit: it.unit, unitPriceCents: it.unitPriceCents, amountCents: it.amountCents, ticketId: it.ticketId, mode: it.mode, countId: it.detail && it.detail.countId ? it.detail.countId : null })),
    });
  });

  // Vorlagen für die Auswahl beim Festschreiben und im Export-Menü (ohne Geheimnisse). `stale`:
  // settings war nicht erreichbar, es gilt die zuletzt bekannte Liste.
  app.get("/api/billing/templates", async (req, res) => {
    if (!templates) return res.json({ templates: [], stale: true });
    const { templates: list, stale } = await templates.list();
    res.json({
      stale,
      templates: list.map((t) => ({ id: t.id, name: t.name, kind: t.kind, kindLabel: t.kindLabel || t.kind, isDefault: !!t.isDefault, capabilities: t.capabilities || {}, hasSecret: !!t.hasSecret })),
    });
  });

  app.get("/api/billing/runs", (req, res) => {
    const where = [req.scope.sql("customer_ref")];
    const params = [];
    if (req.query.month) {
      const range = monthRange(req.query.month);
      if (!range) return res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein" });
      where.push("period_from <= ? AND period_to >= ?");
      params.push(range.to, range.from);
    }
    if (req.query.customerId) { req.scope.require(Number(req.query.customerId) || null); where.push("customer_ref = ?"); params.push(Number(req.query.customerId) || 0); }
    const rows = db.prepare(`SELECT * FROM billing_runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT 500`).all(...params);
    res.json({ runs: rows.map((r) => B.runRow(db, r)) });
  });

  // Validierung als eigener, ablehnender Schritt vor dem Schreiben.
  function validateCreate(body) {
    const b = body || {};
    if (b.all === true || b.month) {
      const range = monthRange(b.month);
      if (!range) return { error: "Monat muss im Format JJJJ-MM sein" };
      if (b.all === true) return { value: { all: true, ...range } };
      const customerId = Number(b.customerId);
      if (!Number.isInteger(customerId) || customerId <= 0) return { error: "Kunde erforderlich" };
      return { value: { customerIds: [customerId], ...range } };
    }
    const customerId = Number(b.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) return { error: "Kunde erforderlich" };
    if (!CT.isIsoDay(b.from) || !CT.isIsoDay(b.to)) return { error: "Zeitraum from/to als JJJJ-MM-TT angeben" };
    if (b.to < b.from) return { error: "Ende liegt vor dem Anfang" };
    if (b.to > CT.addMonths(b.from, 12)) return { error: "Ein Abrechnungslauf umfasst höchstens ein Jahr" };
    return { value: { customerIds: [customerId], from: b.from, to: b.to } };
  }

  // Abrechnungsstamm für den Entwurf (Steuerfall, R-C1). Ohne Anbindung: null; nicht erreichbar:
  // null plus Hinweis — das Festschreiben prüft ohnehin noch einmal (und lehnt dann ab).
  async function billingFor(customerId) {
    if (!centralBilling) return { billing: null, unknown: false };
    const local = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(customerId);
    if (!local || !local.central_id) return { billing: null, unknown: false };
    try {
      return { billing: await centralBilling(local.central_id), unknown: false };
    } catch {
      return { billing: null, unknown: true };
    }
  }

  app.post("/api/billing/runs", async (req, res) => {
    const v = validateCreate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const { from, to } = v.value;
    const u = authUser(req);
    const now = Date.now();
    let ids = v.value.customerIds;
    // „Alle“ heißt: alle Kunden im Kundenkreis; einzelne Ziele müssen im Kreis liegen (sonst 404).
    if (!v.value.all) req.scope.require(ids);
    if (v.value.all) ids = db.prepare(`SELECT id FROM customers WHERE ${VIS.activeCustomerSql("id", req.scope)}`).all().map((r) => r.id).filter((id) => !B.isDemoCustomer(db, id));
    const created = [];
    for (const customerId of ids) {
      if (!v.value.all) {
        if (!db.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
        if (!VIS.guardCustomer(db, customerId, res, req.scope)) return undefined;
      }
      await ensureCounts(customerId, from, to, u.username);
      const b = await billingFor(customerId);
      const draft = B.computeDraft(db, { customerId, from, to, billing: b.billing, billingUnknown: b.unknown });
      // „Alle mit Aktivität": Kunden ohne offene Positionen bekommen keinen leeren Entwurf.
      if (!draft || (v.value.all && !draft.items.length)) continue;
      created.push(B.saveDraft(db, draft, { actor: u.username, now }));
    }
    const runs = created.map((id) => B.runRow(db, getRun(id)));
    res.status(201).json({ runs, run: runs.length === 1 ? B.runRow(db, getRun(created[0]), { withItems: true }) : undefined });
  });

  app.get("/api/billing/runs/:id", (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    // Projekt je Position nur zur Anzeige (aus dem aktuellen Ticket, nie im Beleg gespeichert).
    const row = B.runRow(db, run, { withItems: true });
    if (row.items) row.items = PROJECTS.annotateItems(db, row.items);
    res.json(row);
  });

  app.post("/api/billing/runs/:id/refresh", async (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    if (run.status !== "entwurf") return res.status(409).json({ error: "Nur ein Entwurf lässt sich neu rechnen" });
    if (!VIS.guardCustomer(db, run.customer_ref, res, req.scope)) return undefined;
    await ensureCounts(run.customer_ref, run.period_from, run.period_to, authUser(req).username);
    const b = await billingFor(run.customer_ref);
    const draft = B.computeDraft(db, { customerId: run.customer_ref, from: run.period_from, to: run.period_to, billing: b.billing, billingUnknown: b.unknown });
    if (!draft) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const id = B.saveDraft(db, draft, { actor: authUser(req).username, now: Date.now() });
    res.json(B.runRow(db, getRun(id), { withItems: true }));
  });

  app.post("/api/billing/runs/:id/finalize", async (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    const body = req.body || {};
    // Vorlage (ohne Geheimnisse) aus settings. Festschreiben OHNE Vorlage geht immer, auch wenn
    // settings ausfällt; der Export wählt dann die Vorlage (Standard der Art). Wurde eine Vorlage
    // ausdrücklich gewählt, muss es sie geben — in der aktuellen Liste oder, bei einem Ausfall, in
    // der zuletzt bekannten (lib/billing-templates.js). Fehlt sie, gibt es 400 statt stillschweigend
    // ohne sie festzuschreiben: eine bewusste Wahl darf nicht unbemerkt wegfallen, denn die Vorlage
    // wird Teil des unveränderlichen Snapshots (Review 2026-09-26, Punkt 8).
    let template = null;
    if (templates && body.templateId) {
      template = await templates.get(String(body.templateId)).catch(() => null);
      if (!template) return res.status(400).json({ error: "Exportvorlage nicht gefunden — ohne Vorlage festschreiben und beim Export wählen, oder später erneut versuchen" });
    }
    // Abrechnungsstamm des Kunden (customers). Er wird Teil des unveränderlichen Snapshots — ist
    // customers gerade nicht erreichbar, wird NICHT still ohne ihn festgeschrieben (Review
    // 2026-09-26), sondern abgelehnt: sonst ginge der Beleg an den falschen Debitor.
    const local = db.prepare("SELECT number, central_id FROM customers WHERE id = ?").get(run.customer_ref);
    let customerBilling = null;
    if (centralBilling && local && local.central_id) {
      try {
        customerBilling = await centralBilling(local.central_id);
      } catch {
        return res.status(503).json({ error: "Kundenstamm nicht erreichbar, bitte später festschreiben." });
      }
    }
    // Mit DATEV-Vorlage gleich prüfen, ob der Debitor passt — ein ausdrücklich gesetztes, aber
    // unpassendes Debitorenkonto fällt beim Festschreiben auf, nicht erst beim Export.
    if (template && template.kind === "datev_csv") {
      const cfg = F.normalizeConfig("datev_csv", template.config);
      if (cfg.value) {
        const d = F.datevDebtor({ number: local ? local.number : null, billing: customerBilling }, cfg.value);
        if (d.error) return res.status(409).json({ error: d.error });
        // Nahtstellen R3 (S2-Audit Bug 2): Reverse Charge/Drittland braucht ein eigenes Erlöskonto,
        // alte Vorlagen haben keins. Ohne diese Prüfung ließe sich der Lauf mit der Vorlage im
        // unveränderlichen Snapshot festschreiben, aber nie exportieren. Der Steuerfall wie in
        // B.finalize (ohne EU-USt-ID blockiert der Entwurf ohnehin).
        let treatment = PRICING.vatTreatmentOf(customerBilling);
        if (treatment === "eu_reverse_charge" && !PRICING.isEuForeignVatId(customerBilling && customerBilling.vatId)) treatment = "inland";
        const problem = F.datevAccountProblem(cfg.value, treatment);
        if (problem) return res.status(409).json({ error: problem });
      }
    }
    try {
      B.finalize(db, run.id, { sha256: typeof body.sha256 === "string" ? body.sha256 : null, actor: authUser(req).username, now: Date.now(), template, customerBilling });
    } catch (err) {
      return fail(res, err);
    }
    const out = B.runRow(db, getRun(run.id), { withItems: true });
    if (onFinalized) onFinalized(out);
    res.json(out);
  });

  // P2: festgeschriebenen Lauf als Rechnungsentwurf übertragen (lexoffice/sevDesk über settings).
  // Doppelt ist ausgeschlossen: hier über den Status, in settings über die Laufnummer.
  // Re-Audit R2 (Bug 8, Paket R-T2): Übertragen und Storno schließen sich aus. Die Sperre
  // push_started_at wird atomar VOR dem Aufruf an settings gesetzt (lib/billing.js PUSH_LOCK_MS);
  // solange gilt Storno 409. Ist der Ausgang unklar (Zeitüberschreitung, 5xx), bleibt die Sperre
  // bis zu ihrem Ablauf stehen. Wurde der Lauf trotzdem storniert, bevor die Antwort kam (Sperre
  // abgelaufen), wird die externe Kennung gespeichert und der Entwurf drüben sofort wieder
  // gelöscht bzw. ein Hinweis zum Stornieren von Hand gegeben — nie ein stiller verwaister Beleg.
  app.post("/api/billing/runs/:id/push", async (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    if (run.status === "uebertragen") return res.status(409).json({ error: `Bereits übertragen (${run.external_id || "extern"})` });
    if (run.status !== "festgeschrieben") return res.status(409).json({ error: "Nur ein festgeschriebener Lauf lässt sich übertragen" });
    const templateId = (req.body || {}).templateId;
    if (!templateId) return res.status(400).json({ error: "Bitte eine Vorlage (lexoffice oder sevDesk) wählen" });
    if (!templates || !templates.push) return res.status(503).json({ error: "Übertragen ist nicht eingerichtet" });
    const u = authUser(req);
    const started = Date.now();
    const lock = db.prepare(
      "UPDATE billing_runs SET push_started_at = ?, push_started_by = ?, updated_at = ? WHERE id = ? AND status = 'festgeschrieben' AND (push_started_at IS NULL OR push_started_at < ?)"
    ).run(started, u.username || null, started, run.id, started - B.PUSH_LOCK_MS);
    if (lock.changes !== 1) return res.status(409).json({ error: "Die Übertragung läuft bereits. Bitte einen Moment warten und die Seite neu laden.", code: "wird_uebertragen" });
    const unlock = () => db.prepare("UPDATE billing_runs SET push_started_at = NULL, push_started_by = NULL WHERE id = ? AND push_started_at = ?").run(run.id, started);
    let r;
    try {
      r = await templates.push(B.snapshotOf(run), { templateId, actor: u.username });
    } catch (err) {
      r = { status: 502, error: err.message, unclear: true };
    }
    // settings kennt den Lauf schon als übertragen (z. B. nach einer Zeitüberschreitung hier):
    // dann die dort gespeicherte Kennung übernehmen statt 409 ohne Kennung.
    if (r.error && r.status === 409 && r.externalId) r = { externalId: r.externalId, externalUrl: r.externalUrl || null, recovered: true };
    if (r.error) {
      if (!r.unclear) unlock();
      return res.status(r.status || 502).json({ error: r.error, ...(r.unclear ? { code: "unklar" } : {}) });
    }
    const now = Date.now();
    const done = db.prepare(
      `UPDATE billing_runs SET status = 'uebertragen', external_id = ?, external_url = ?, transferred_by = ?, transferred_at = ?, push_started_at = NULL, push_started_by = NULL, updated_at = ?
        WHERE id = ? AND status = 'festgeschrieben'`
    ).run(r.externalId, r.externalUrl || null, u.username || null, now, now, run.id);
    if (done.changes !== 1) {
      // Inzwischen storniert: Kennung festhalten, Entwurf drüben zurücknehmen.
      db.prepare("UPDATE billing_runs SET external_id = ?, external_url = ?, transferred_by = ?, transferred_at = ?, push_started_at = NULL, push_started_by = NULL, updated_at = ? WHERE id = ?")
        .run(r.externalId, r.externalUrl || null, u.username || null, now, now, run.id);
      const remote = templates.cancelPush ? await templates.cancelPush(run.run_no).catch(() => null) : null;
      const hint = remote && remote.deleted
        ? `Der Lauf wurde während der Übertragung storniert. Der dabei angelegte Rechnungsentwurf ${r.externalId} wurde wieder gelöscht.`
        : `Der Lauf wurde während der Übertragung storniert. Bitte den Rechnungsentwurf ${r.externalId} im Buchhaltungssystem löschen bzw. stornieren.`;
      return res.status(409).json({ ...B.runRow(db, getRun(run.id), { withItems: true }), error: hint, hint, code: "storniert_waehrend_uebertragung" });
    }
    res.json({ ...B.runRow(db, getRun(run.id), { withItems: true }), demo: !!r.demo, recovered: !!r.recovered });
  });

  app.post("/api/billing/runs/:id/cancel", async (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    let result;
    try {
      result = B.cancel(db, run.id, { reason: (req.body || {}).reason, actor: authUser(req).username, now: Date.now() });
    } catch (err) {
      return fail(res, err);
    }
    let hint = null;
    // Übertragen — oder eine Übertragung mit unklarem Ausgang (abgelaufene Sperre): settings
    // entfernt den Entwurf drüben (sevDesk, Demo) oder sagt, was von Hand zu tun ist.
    if (result.wasTransferred || result.pushAttempted) {
      const remote = templates && templates.cancelPush ? await templates.cancelPush(run.run_no).catch(() => null) : null;
      if (remote && remote.deleted) hint = "Der Rechnungsentwurf im Buchhaltungssystem wurde gelöscht.";
      else if (remote && remote.hint) hint = remote.hint;
      else if (result.wasTransferred || (remote && remote.manual)) {
        hint = `Bitte den Beleg${result.externalId ? ` ${result.externalId}` : ` zu ${run.run_no}`} im Buchhaltungssystem stornieren — ein übertragener Beleg wird dort nicht automatisch entfernt.`;
      } else if (!remote) {
        hint = `Die Übertragung von ${run.run_no} war nicht abgeschlossen und die Einstellungen sind gerade nicht erreichbar. Bitte im Buchhaltungssystem nach ${run.run_no} suchen und einen dort angelegten Entwurf löschen.`;
      }
    }
    res.json({ ...B.runRow(db, getRun(run.id), { withItems: true }), hint });
  });

  app.delete("/api/billing/runs/:id", (req, res) => {
    try {
      B.deleteDraft(db, Number(req.params.id) || 0);
    } catch (err) {
      return fail(res, err);
    }
    res.json({ ok: true });
  });

  // Zählliste als Anlage zum Lauf: festgeschrieben/storniert die an den Lauf gebundenen Zählungen,
  // im Entwurf die offenen Zählungen, auf die seine Positionen zeigen.
  app.get("/api/billing/runs/:id/zaehlliste", (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    let rows = db.prepare("SELECT * FROM device_counts WHERE billing_run_id = ? ORDER BY contract_id, period_start").all(run.id);
    if (!rows.length) {
      const items = run.snapshot_json ? (B.snapshotOf(run) || {}).items || [] : db.prepare("SELECT detail_json FROM billing_run_items WHERE run_id = ?").all(run.id).map((r) => ({ detail: JSON.parse(r.detail_json || "{}") }));
      const ids = [...new Set(items.map((it) => it.detail && it.detail.countId).filter(Boolean))];
      rows = ids.map((id) => db.prepare("SELECT * FROM device_counts WHERE id = ?").get(id)).filter(Boolean);
    }
    if (!rows.length) return res.status(404).json({ error: "Dieser Lauf enthält keine Geräte- oder Benutzerpauschalen" });
    const names = new Map(db.prepare("SELECT id, name FROM contracts").all().map((c) => [c.id, c.name]));
    sendAsAttachment(res, `Zaehlliste_${run.run_no || `Entwurf-${run.id}`}.csv`, "text/csv; charset=utf-8");
    res.send(UP.listCsv(rows, names));
  });

  app.get("/api/billing/unit-classes", (req, res) => {
    res.json({ terms: UP.readTerms(db), defaults: UP.DEFAULT_TERMS });
  });

  app.put("/api/billing/unit-classes", (req, res) => {
    const v = UP.validateTerms(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    UP.writeTerms(db, v.value, authUser(req).username);
    res.json({ terms: UP.readTerms(db) });
  });

  app.get("/api/billing/runs/:id/export", async (req, res) => {
    const run = getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "Abrechnungslauf nicht gefunden" });
    const snap = B.snapshotOf(run);
    if (!snap) return res.status(409).json({ error: "Ein Entwurf wird nicht exportiert — erst festschreiben" });
    const format = String(req.query.format || "pdf");
    const u = authUser(req);
    let file = null;
    if (format === "pdf") {
      const logos = branding ? await branding.load(snap.customer.centralId).catch(() => null) : null;
      const texts = snap.template && snap.template.kind === "pdf" ? snap.template.config || {} : {};
      const buffer = await pdfBuffer((doc) => billingPdf.render(doc, snap, { brandName, branding: logos, drawLogos, status: run.status, cancelReason: run.cancel_reason, headerText: texts.headerText, footerText: texts.footerText }));
      file = { name: `${snap.runNo}.pdf`, type: "application/pdf", body: buffer };
    } else if (templates && templates.render) {
      const out = await templates.render(snap, { format, templateId: req.query.templateId ? String(req.query.templateId) : null, storno: run.status === "storniert" }).catch((err) => ({ error: err.message }));
      if (out && out.error) return res.status(out.status || 400).json({ error: out.error });
      if (out) file = out;
    }
    if (!file) return res.status(400).json({ error: "Unbekanntes Format" });
    const at = Date.now();
    db.prepare("UPDATE billing_runs SET exported_at = ?, exported_by = ?, last_export_format = ? WHERE id = ?").run(at, u.username || null, format, run.id);
    // Nur CSV/DATEV gehen in die Buchhaltung — ein PDF zum Nachsehen darf die Warnung vor einem
    // zweiten Import nicht löschen (Nahtstellen R3, S2-Audit Bug 1).
    if (format === "csv" || format === "datev") {
      db.prepare("UPDATE billing_runs SET accounting_exported_at = ?, accounting_exported_by = ? WHERE id = ?").run(at, u.username || null, run.id);
    }
    sendAsAttachment(res, file.name, file.type);
    res.send(file.body);
  });
}

module.exports = { registerBillingRoutes, monthRange, previousMonthKey };
