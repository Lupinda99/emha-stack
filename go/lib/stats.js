const { hitsTrashClause } = require("./customer-trash");
// Shared query-building for the analytics endpoints. parseRange turns ?range=/from=/to= into a
// concrete window + bucket; buildHitWhere assembles the WHERE clause every aggregate shares so the
// bot filter and customer filter can never be forgotten on one chart but not another.
function parseRange(query) {
  const q = query || {};
  const now = Date.now();
  const preset = String(q.range || "30d");
  const dayMs = 86400000;
  let from = null;
  let to = null;
  if (preset === "all") {
    from = null;
  } else if (preset === "custom") {
    const f = q.from ? new Date(q.from) : null;
    const t = q.to ? new Date(q.to) : null;
    if (f && !Number.isNaN(f.getTime())) from = f;
    else from = new Date(now - 30 * dayMs);
    if (t && !Number.isNaN(t.getTime())) to = t;
  } else {
    const days = preset === "7d" ? 7 : preset === "90d" ? 90 : preset === "1d" ? 1 : preset === "2d" ? 2 : 30;
    from = new Date(now - days * dayMs);
  }
  const spanMs = (to ? to.getTime() : now) - (from ? from.getTime() : now - 3650 * dayMs);
  const bucket = spanMs <= 2 * dayMs ? "hour" : "day";
  return { from, to, bucket, label: preset };
}

// Returns {clause, params, next} where clause starts with the fixed carrier/event predicate the
// caller supplies via `base`. Caller passes the starting param index.
// `trashed`: Kennungen der Kunden im zentralen Papierkorb — ihre Treffer zählen in keiner Kennzahl
// (lib/customer-trash.js). Leer oder fehlend: kein Filter.
function buildHitWhere({ carrierType, carrierId, event, range, bots, customerId, trashed }, startIdx = 1) {
  const where = [];
  const params = [];
  let i = startIdx;
  if (carrierType) {
    where.push(`carrier_type = $${i++}`);
    params.push(carrierType);
  }
  if (carrierId != null) {
    where.push(`carrier_id = $${i++}`);
    params.push(carrierId);
  }
  if (event) {
    where.push(`event = $${i++}`);
    params.push(event);
  }
  if (range && range.from) {
    where.push(`occurred_at >= $${i++}`);
    params.push(range.from.toISOString());
  }
  if (range && range.to) {
    where.push(`occurred_at <= $${i++}`);
    params.push(range.to.toISOString());
  }
  if (!bots) where.push(`is_bot = false`);
  if (trashed && trashed.size) {
    const t = hitsTrashClause(trashed, i);
    where.push(t.sql);
    params.push(...t.params);
    i = t.next;
  }
  return { clause: where.length ? "WHERE " + where.join(" AND ") : "", params, next: i };
}

// CSV-Zelle für den Treffer-Export. Viele Spalten stammen aus fremden Anfragen (referrer_host,
// city, bot_reason, user agent …): beginnt ein Text mit = + - @ Tab oder CR, wertet Excel/LibreOffice
// ihn als Formel aus (CSV-Injektion). Solche Werte bekommen ein führendes Hochkomma. Reine Zahlen
// (auch negative wie -33.86) bleiben unverändert.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
function csvEscape(v) {
  if (v == null) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (typeof v !== "number" && FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

module.exports = { parseRange, buildHitWhere, csvEscape };
