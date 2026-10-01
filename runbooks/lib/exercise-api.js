// Notfallübungen aus emergency als Durchlauf (Tiefe-Runde emergency-tiefe, Audit S3 E6). Eigene
// Datei, damit server.js nur eine Zeile Verdrahtung bekommt. Auth wie alle /api/internal/*-Routen
// für andere Apps: CUSTOMERS_INTERNAL_SECRET, jede Form von „nicht erlaubt/unbekannt“ ist 404.
//
//   GET  /api/internal/exercise-templates   nicht archivierte Vorlagen mit „Übung“ im Namen
//   POST /api/internal/exercise-runs        Durchlauf für einen Kunden anlegen (nur auf Klick in emergency)
//   GET  /api/internal/runs/:id/summary     Stand eines Durchlaufs (Status, Fortschritt, Link)
//
// Der Durchlauf trägt source „emergency“ und im Feld „Verknüpftes Ticket“ den Link zurück zur
// Übung im Notfallhandbuch (wird in der Oberfläche als Link gezeigt, wie bei Tickets).
"use strict";

const EXERCISE_NAME_RE = /übung|uebung|exercise/i;

function isExerciseTemplate(t) {
  return !!t && !t.archived && EXERCISE_NAME_RE.test(String(t.name || ""));
}

// Fortschritt als Prozentzahl (runRow liefert ein Objekt { done, total, percent, label }).
function percentOf(p) {
  if (p && typeof p === "object") return Number.isFinite(p.percent) ? p.percent : null;
  return Number.isFinite(Number(p)) ? Number(p) : null;
}

function register(app, { express, db, secret, internalAuthOk, getQ, createRun, runDetail, runUrl }) {
  const customerByCentralId = db.prepare("SELECT * FROM customers WHERE central_id = ?");
  const json = express.json({ limit: "16kb" });

  app.get("/api/internal/exercise-templates", (req, res) => {
    if (!internalAuthOk(req, secret, ["emergency"])) return res.status(404).end();
    const templates = getQ().templates.all().filter(isExerciseTemplate).map((t) => ({ id: t.id, name: t.name }));
    res.json({ templates });
  });

  app.post("/api/internal/exercise-runs", json, (req, res) => {
    if (!internalAuthOk(req, secret, ["emergency"])) return res.status(404).end();
    const q = getQ();
    const body = req.body || {};
    const templateId = Number(body.templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return res.status(400).json({ error: "Vorlage erforderlich" });
    const centralId = String(body.customerCentralId || "").trim();
    if (!centralId) return res.status(400).json({ error: "Kunde erforderlich" });
    const customer = customerByCentralId.get(centralId);
    if (!customer || !customer.active) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const template = q.templateById.get(templateId);
    // Nur Übungsvorlagen — der Endpunkt startet nichts anderes als eine Notfallübung.
    if (!isExerciseTemplate(template)) return res.status(404).json({ error: "Übungsvorlage nicht gefunden" });
    const title = String(body.title || template.name).trim().slice(0, 200) || template.name;
    const exerciseUrl = typeof body.exerciseUrl === "string" && /^https?:\/\//.test(body.exerciseUrl) ? body.exerciseUrl.slice(0, 500) : "";
    let dueAt = null;
    if (typeof body.dueOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.dueOn)) {
      const t = Date.parse(`${body.dueOn}T12:00:00Z`);
      if (Number.isFinite(t) && t > Date.now() - 24 * 60 * 60 * 1000) dueAt = t;
    }
    const by = String(body.requestedBy || "emergency").slice(0, 120);
    const runId = createRun(
      { customerId: customer.id, title, subject: "", assignee: "", dueAt, notes: "Notfallübung aus dem Notfallhandbuch (emergency). Ergebnis und Maßnahmen dort als Nachweis eintragen." },
      template, by, { source: "emergency", ticketRef: exerciseUrl }
    );
    const detail = runDetail(runId);
    res.status(201).json({ runId, url: runUrl(runId, centralId), title: detail.title, status: detail.status, progress: percentOf(detail.progress) });
  });

  app.get("/api/internal/runs/:id/summary", (req, res) => {
    if (!internalAuthOk(req, secret, ["emergency"])) return res.status(404).end();
    const id = Number(req.params.id);
    const row = Number.isInteger(id) && id > 0 ? getQ().runById.get(id) : null;
    // Review: nur mit passender Kundenkennung (?customer=) — emergency sieht so nie den Durchlauf
    // eines anderen Kunden, auch nicht mit geratener ID. Kunde im Papierkorb: nicht sichtbar.
    const centralId = String(req.query.customer || "").trim();
    if (!row || !centralId || row.customer_central_id !== centralId || !row.customer_active) return res.status(404).json({ error: "Nicht gefunden" });
    const d = runDetail(id);
    res.json({ id, title: d.title, status: d.status, progress: percentOf(d.progress), progressLabel: d.progress && d.progress.label ? d.progress.label : "", url: runUrl(id, row.customer_central_id) });
  });
}

module.exports = { register, isExerciseTemplate, percentOf, EXERCISE_NAME_RE };
