// Durchlaufliste in SQL (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R6): Filter, Sortierung und
// Seitenweise-Laden in der Datenbank statt „alle Durchläufe + alle Schritte in den Speicher, dann in
// JS filtern“. Baut nur SQL-Text und Parameter (kein I/O), damit es direkt testbar ist.
"use strict";

const STATUSES = ["offen", "in_arbeit", "erledigt", "abgebrochen"];
// Herkunft (runs.source); „emergency“ = Übungsdurchlauf aus dem Notfallhandbuch (lib/exercise-api.js),
// „new_customer“ = Regel „Neuer Kunde → Vorlage“ (lib/customer-rules.js).
const SOURCES = ["manual", "schedule", "ticket", "emergency", "new_customer"];
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const EXPORT_MAX = 5000;

// Sortierungen: Schlüssel → ORDER BY. Immer mit r.id als letztem Kriterium (stabile Seiten).
const SORTS = {
  status: (dir) => `CASE r.status WHEN 'in_arbeit' THEN 0 WHEN 'offen' THEN 1 WHEN 'erledigt' THEN 2 ELSE 3 END ${dir},
                    COALESCE(r.due_at, 9223372036854775807) ASC, r.created_at DESC, r.id DESC`,
  due: (dir) => `r.due_at IS NULL ASC, r.due_at ${dir}, r.id DESC`,
  created: (dir) => `r.created_at ${dir}, r.id ${dir}`,
  completed: (dir) => `r.completed_at IS NULL ASC, r.completed_at ${dir}, r.id DESC`,
  title: (dir) => `r.title COLLATE NOCASE ${dir}, r.id DESC`,
  customer: (dir) => `c.name IS NULL ASC, c.name COLLATE NOCASE ${dir}, r.id DESC`,
};

const FROM = `FROM runs r
  LEFT JOIN customers c ON c.id = r.customer_id
  LEFT JOIN templates t ON t.id = r.template_id
  LEFT JOIN users_seen u ON u.username = r.assignee`;
const SELECT = `SELECT r.*, c.name AS customer_name, c.central_id AS customer_central_id, t.name AS template_name, u.name AS assignee_name`;

function likeEscape(s) {
  return String(s).replace(/[\\%_]/g, (m) => `\\${m}`);
}

// query: Anfrage-Parameter (status, overdue, customerId, assignee, templateId, q, source, sort, dir,
// limit, offset). Ergebnis { where, params, orderBy, limit, offset }.
function buildRunsQuery(query = {}, now = Date.now(), { maxLimit = PAGE_MAX } = {}) {
  const where = ["(r.customer_id IS NULL OR c.active = 1)"];
  const params = [];
  if (query.status && STATUSES.includes(query.status)) {
    where.push("r.status = ?");
    params.push(query.status);
  } else if (query.status === "aktiv") {
    where.push("r.status IN ('offen','in_arbeit')");
  }
  if (query.customerId) {
    where.push("r.customer_id = ?");
    params.push(Number(query.customerId) || 0);
  }
  if (query.assignee) {
    const a = String(query.assignee);
    if (a.startsWith("group:")) {
      where.push("r.assignee = '' AND r.assignee_group = ?");
      params.push(a.slice(6));
    } else if (a === "none") {
      where.push("r.assignee = '' AND r.assignee_group = ''");
    } else {
      where.push("r.assignee = ?");
      params.push(a);
    }
  }
  if (query.templateId) {
    where.push("r.template_id = ?");
    params.push(Number(query.templateId) || 0);
  }
  if (query.source && SOURCES.includes(query.source)) {
    where.push("r.source = ?");
    params.push(query.source);
  }
  if (query.overdue === "true" || query.overdue === "1" || query.overdue === true) {
    where.push("r.due_at IS NOT NULL AND r.due_at < ? AND r.status IN ('offen','in_arbeit')");
    params.push(now);
  }
  const text = String(query.q || "").trim().slice(0, 100);
  if (text) {
    const needle = `%${likeEscape(text.toLowerCase())}%`;
    const cols = ["r.title", "r.subject", "c.name", "t.name", "r.assignee", "u.name", "r.assignee_group"];
    where.push(`(${cols.map((col) => `lower(COALESCE(${col}, '')) LIKE ? ESCAPE '\\'`).join(" OR ")})`);
    for (let i = 0; i < cols.length; i++) params.push(needle);
  }
  // Nur eigene Schlüssel (Review: "constructor"/"__proto__" träfen sonst Object-Methoden → 500).
  if (query.sort != null && query.sort !== "" && !Object.hasOwn(SORTS, query.sort)) return { error: "Unbekannte Sortierung" };
  const sortKey = query.sort ? query.sort : "status";
  const dir = String(query.dir).toLowerCase() === "desc" ? "DESC" : String(query.dir).toLowerCase() === "asc" ? "ASC" : sortKey === "created" || sortKey === "completed" ? "DESC" : "ASC";
  const limitRaw = Number(query.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, maxLimit) : Math.min(PAGE_DEFAULT, maxLimit);
  const offsetRaw = Number(query.offset);
  const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;
  return { where: where.join(" AND "), params, orderBy: SORTS[sortKey](dir), limit, offset, sort: sortKey, dir };
}

// CSV-Zelle mit Formelschutz: Zellen, die mit = + - @ Tab oder CR beginnen, bekommen ein
// vorangestelltes Hochkomma (Tabellenkalkulationen führen sie sonst als Formel aus).
function csvCell(value) {
  if (value == null) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[";\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
function csvLine(values) {
  return values.map(csvCell).join(";");
}

module.exports = { buildRunsQuery, csvCell, csvLine, SORTS, FROM, SELECT, PAGE_DEFAULT, PAGE_MAX, EXPORT_MAX, STATUSES, SOURCES };
