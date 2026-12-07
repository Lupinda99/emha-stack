"use strict";
// Kundenkreis für Mitteilungen über settings (/api/internal/notify, Spec „Rechte je Kunde" 4.5, P7).
//
// settings filtert die Mitglieder einer GRUPPE mit dem Kundenkreis, wenn die Mitteilung eine
// Kundenkennung trägt (customerId = ZENTRALE Kennung des Kundenstamms). Superuser und Konten mit
// „alle Kunden" bekommen jede Kennung. Daraus folgt für doku:
//   - Mitteilung über genau einen Kunden → dessen zentrale Kennung.
//   - Sammelmitteilung über mehrere Kunden (Fristen-Digest, Erinnerungen, Monatsberichte) → nur an
//     Unbeschränkte: eine Kennung, die zu keinem Kunden gehört (ONLY_UNRESTRICTED). Ein Beschränkter
//     hat sie nie im Kreis und fällt heraus; „alle"/Superuser bleiben. Eine je Empfänger gebaute
//     Sammelmail bräuchte die Gruppenmitglieder samt Kreis aus settings — das kann das Fundament
//     noch nicht (Wunsch im Bericht).
//   - Kunde ohne zentrale Kennung → ebenfalls nur an Unbeschränkte (strenger, nie offener).
// Feste Adressen, Rufnummern und Kanäle einer Regel laufen nicht über diese Gruppenauflösung und
// bleiben unverändert.
//
// Nur bei SCOPE_ENFORCE=on (Schalter von doku): bei off und log geht die Mitteilung wie bisher ohne
// Kennung hinaus — im Probebetrieb darf doku nichts sperren (Review W1 Nr. 8); was on ausfiltern
// würde, meldet der Probebetrieb über das Log.
const { scopeEnforce } = require("@emha/stack-core/stack-scope");

const ONLY_UNRESTRICTED = "nur-unbeschraenkt";

function modeOf(enforce) {
  return typeof enforce === "function" ? enforce() : enforce || scopeEnforce();
}

function report(mode, what, detail, log) {
  if (mode !== "log") return;
  (log || console).warn(`kundenkreis: würde Empfänger einschränken (${what}) ${detail}`);
}

// Kennung für eine Mitteilung über genau einen Kunden (zentrale Kennung oder leer).
function forCustomer(central, { enforce, what = "mitteilung", log } = {}) {
  const mode = modeOf(enforce);
  const id = central ? String(central) : ONLY_UNRESTRICTED;
  report(mode, what, `customer=${id}`, log);
  return mode === "on" ? id : undefined;
}

// Kennung für eine Mitteilung über die lokalen Kunden `localIds` (Sammelmail). centralOf(ids) →
// Map lokale ID → zentrale Kennung; wird nur bei genau einem Kunden gefragt.
async function forCustomers(localIds, centralOf, { enforce, what = "sammelmail", log } = {}) {
  const mode = modeOf(enforce);
  if (mode === "off") return undefined;
  const ids = [...new Set((localIds || []).filter((x) => x != null).map(Number))];
  let id = ONLY_UNRESTRICTED;
  if (ids.length === 1 && centralOf) {
    try {
      const m = await centralOf(ids);
      if (m && m.get(ids[0])) id = String(m.get(ids[0]));
    } catch {
      /* unbekannt = nur Unbeschränkte */
    }
  }
  report(mode, what, `kunden=${ids.length} customer=${id}`, log);
  return mode === "on" ? id : undefined;
}

// Map lokale Kunden-ID → zentrale Kennung (nicht gelöschte Kunden).
function centralLookup(db) {
  return async (ids) => {
    const { rows } = await db.query(`SELECT id, central_id FROM customers WHERE id = ANY($1::int[])`, [ids]);
    return new Map(rows.filter((r) => r.central_id).map((r) => [Number(r.id), r.central_id]));
  };
}

module.exports = { ONLY_UNRESTRICTED, forCustomer, forCustomers, centralLookup };
