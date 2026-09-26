// Übertragung eines festgeschriebenen Abrechnungslaufs als Rechnungs-ENTWURF nach lexoffice oder
// sevDesk (Tiefe-Audit A3 Paket 2, P2). Nie eine fertige Rechnung: die Rechnungsnummer vergibt das
// Buchhaltungssystem beim Finalisieren dort (GoBD).
//
// - Ziel-Hosts sind fest (nicht eingebbar): api.lexoffice.io, my.sevdesk.de.
// - Kontakt: Suche über die Kundennummer. Kein Treffer oder mehrere → Abbruch mit Hinweis
//   „Kontakt im Buchhaltungssystem anlegen oder zuordnen" — nie stilles Anlegen.
// - Doppelte Übertragung ist über billing_pushes.run_no gesperrt: ein erfolgreicher Lauf wird nie
//   ein zweites Mal übertragen, ein eindeutig fehlgeschlagener darf erneut. Ist der Ausgang unklar
//   (Zeitüberschreitung, Netz, 5xx beim Anlegen), sucht die Wiederholung zuerst drüben nach der
//   Laufnummer und übernimmt einen gefundenen Entwurf, statt einen zweiten anzulegen.
// - Demo-Modus: ohne API-Schlüssel wird nichts gesendet; die Übertragung wird simuliert
//   (externe Kennung demo-<Laufnummer>), damit sich der Ablauf ohne Zugangsdaten vorführen lässt.
"use strict";
const BT = require("./billing");

const HOSTS = { lexoffice: "https://api.lexoffice.io", sevdesk: "https://my.sevdesk.de/api/v1" };
const TIMEOUT_MS = 10000;
const RUN_NO = /^AB-\d{4}-\d{2}-\d{4}$/;

// Steuerart je Steuerfall (R-C1). Werte nach den öffentlichen API-Beschreibungen — mit echten
// Sandbox-Zugängen noch zu prüfen (siehe CHANGELOG).
const LEXOFFICE_TAX_TYPE = { inland: "net", eu_reverse_charge: "externalService13b", drittland: "thirdPartyCountryService" };
const SEVDESK_TAX_TYPE = { inland: "default", eu_reverse_charge: "eu", drittland: "noteu" };

function money(cents) {
  return Math.round(cents) / 100;
}

// Normalisierten Beleg aus tickets prüfen (ablehnend, vor jedem Netzaufruf).
function validateDocument(doc) {
  if (!doc || typeof doc !== "object") return "Beleg fehlt";
  if (!RUN_NO.test(String(doc.runNo || ""))) return "Ungültige Laufnummer";
  if (!doc.customer || typeof doc.customer.name !== "string" || !doc.customer.name.trim()) return "Kunde fehlt";
  if (!Array.isArray(doc.lines) || !doc.lines.length || doc.lines.length > 1000) return "Positionen fehlen";
  for (const l of doc.lines) {
    if (typeof l.text !== "string" || !Number.isInteger(l.qtyMilli) || !Number.isInteger(l.amountCents) || !Number.isInteger(l.taxRateBp)) return "Ungültige Position";
  }
  // Plausibilität (Re-Audit R2, Paket R-S1): die Nettosumme des Belegs ist die Summe der Positionen.
  if (doc.totals && doc.totals.netCents != null) {
    const sum = doc.lines.reduce((s, l) => s + l.amountCents, 0);
    if (!Number.isInteger(doc.totals.netCents) || sum !== doc.totals.netCents) return "Summe passt nicht zu den Positionen";
  }
  return null;
}

// Position für das Buchhaltungssystem, centgenau zum Snapshot (Review 2026-09-26, Punkt 4): ergibt
// Menge × echter Einzelpreis genau den Positionsbetrag, gehen beide so hinaus; sonst (Rundung je
// Position, z. B. 50 min × 95,50 €/h) Menge 1 zum Positionsbetrag, Menge und Satz stehen im Text.
// So ist die Summe drüben immer die Summe des Laufs.
function positionOf(l) {
  const text = l.text.slice(0, 255);
  if (l.unitPriceCents != null && Math.round((l.qtyMilli * l.unitPriceCents) / 1000) === l.amountCents) {
    return { name: text, quantity: l.qtyMilli / 1000, unit: l.unit, price: money(l.unitPriceCents) };
  }
  const qty = (l.qtyMilli / 1000).toLocaleString("de-DE", { maximumFractionDigits: 3 });
  const rate = l.unitPriceCents != null ? ` à ${(l.unitPriceCents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} €` : "";
  return { name: `${text} (${qty} ${l.unit}${rate})`.slice(0, 255), quantity: 1, unit: "Pausch.", price: money(l.amountCents) };
}

function createPush({ db, fetchImpl = null, now = () => Date.now() } = {}) {
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));

  async function request(kind, key, method, path, body) {
    const headers = kind === "lexoffice"
      ? { Authorization: `Bearer ${key}`, Accept: "application/json" }
      : { Authorization: key, Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${HOSTS[kind]}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && (data.message || (data.error && data.error.message))) || `HTTP ${res.status}`;
      throw Object.assign(new Error(`${kind === "lexoffice" ? "lexoffice" : "sevDesk"}: ${String(msg).slice(0, 200)}`), { status: res.status });
    }
    return data;
  }

  async function test(template) {
    const key = template.hasSecret ? BT.secretOf(db, template.id) : null;
    if (!key) return { ok: true, demo: true };
    try {
      if (template.kind === "lexoffice") await request("lexoffice", key, "GET", "/v1/profile");
      else await request("sevdesk", key, "GET", "/Contact?limit=1");
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // Abrechnungsstamm (customers, im Beleg unter customer.billing): eine dort hinterlegte
  // lexoffice-/sevDesk-Kontakt-Id gilt ohne Suche. Sonst sucht settings zuerst über die
  // Debitorennummer (sie steht im Buchhaltungssystem meist als Kundennummer), dann über die
  // Kundennummer des Kundenstamms (Re-Audit R2, Bug 13). Mehrere Treffer: Abbruch, nie raten.
  async function findContact(kind, key, number, billing) {
    const known = billing && (kind === "lexoffice" ? billing.lexofficeId : billing.sevdeskId);
    if (known) return { id: String(known) };
    const candidates = [...new Set([billing && billing.debtorNumber, number].filter(Boolean).map(String))];
    if (!candidates.length) return { error: "Der Kunde hat weder Debitoren- noch Kundennummer — Kontakt im Buchhaltungssystem anlegen oder zuordnen." };
    for (const n of candidates) {
      const list = kind === "lexoffice"
        ? ((await request("lexoffice", key, "GET", `/v1/contacts?number=${encodeURIComponent(n)}`)) || {}).content || []
        : ((await request("sevdesk", key, "GET", `/Contact?customerNumber=${encodeURIComponent(n)}&depth=1`)) || {}).objects || [];
      if (list.length === 1) return { id: String(list[0].id) };
      if (list.length > 1) return { error: `Mehrere Kontakte mit Nummer ${n} im Buchhaltungssystem — Kontakt-Id im Kundenstamm (Karte „Abrechnung“) eintragen.` };
    }
    return { error: `Kein Kontakt mit Nummer ${candidates.join(" oder ")} — Kontakt im Buchhaltungssystem anlegen oder zuordnen.` };
  }

  function lexofficeInvoice(doc, contactId) {
    return {
      voucherDate: `${doc.periodTo}T00:00:00.000+01:00`,
      address: { contactId },
      lineItems: doc.lines.map((l) => {
        const p = positionOf(l);
        return { type: "custom", name: p.name, quantity: p.quantity, unitName: p.unit, unitPrice: { currency: "EUR", netAmount: p.price, taxRatePercentage: l.taxRateBp / 100 } };
      }),
      totalPrice: { currency: "EUR" },
      // Steuerfall (Re-Audit R2, R-C1): Reverse Charge EU bzw. Drittland statt „net".
      taxConditions: { taxType: LEXOFFICE_TAX_TYPE[(doc.vat && doc.vat.treatment) || "inland"] || "net" },
      shippingConditions: { shippingType: "serviceperiod", shippingDate: `${doc.periodFrom}T00:00:00.000+01:00`, shippingEndDate: `${doc.periodTo}T00:00:00.000+01:00` },
      paymentConditions: { paymentTermLabel: `Zahlbar innerhalb von ${doc.paymentTermDays} Tagen`, paymentTermDuration: doc.paymentTermDays },
      title: "Rechnung",
      introduction: `Leistungen laut Abrechnung ${doc.runNo}`,
    };
  }

  function sevdeskInvoice(doc, contactId) {
    return {
      invoice: {
        objectName: "Invoice", mapAll: true, contact: { id: contactId, objectName: "Contact" },
        invoiceDate: doc.periodTo, deliveryDate: doc.periodFrom, deliveryDateUntil: doc.periodTo,
        status: 100, invoiceType: "RE", currency: "EUR", taxType: SEVDESK_TAX_TYPE[(doc.vat && doc.vat.treatment) || "inland"] || "default", timeToPay: doc.paymentTermDays,
        header: "Rechnung", headText: `Leistungen laut Abrechnung ${doc.runNo}`,
      },
      invoicePosSave: doc.lines.map((l) => {
        const p = positionOf(l);
        return { objectName: "InvoicePos", mapAll: true, name: p.name, quantity: p.quantity, price: p.price, taxRate: l.taxRateBp / 100, unity: { id: 1, objectName: "Unity" } };
      }),
      invoicePosDelete: null, takeDefaultAddress: true,
    };
  }

  // Liefert { externalId, externalUrl, status, demo } oder { status: http, error }.
  async function push({ runNo, templateId, document }) {
    const problem = validateDocument(document);
    if (problem) return { status: 400, error: problem };
    if (document.runNo !== runNo) return { status: 400, error: "Laufnummer passt nicht zum Beleg" };
    const template = BT.get(db, templateId);
    if (!template || !template.active) return { status: 404, error: "Vorlage nicht gefunden" };
    if (!template.capabilities.push) return { status: 400, error: "Diese Vorlage überträgt nicht (nur lexoffice, sevDesk)" };

    const t = now();
    const existing = db.prepare("SELECT * FROM billing_pushes WHERE run_no = ?").get(runNo);
    if (existing && existing.status === "entwurf") return { status: 409, error: `Lauf ${runNo} wurde bereits übertragen`, externalId: existing.external_id };
    if (existing && existing.status === "laeuft" && t - existing.updated_at < 5 * 60 * 1000) return { status: 409, error: "Die Übertragung läuft bereits" };
    // Ein stornierter Lauf wird nie (wieder) übertragen — die Laufnummer ist verbraucht.
    if (existing && existing.status === "storniert") return { status: 409, error: `Lauf ${runNo} wurde storniert und wird nicht übertragen` };
    // „unklar" (Zeitüberschreitung, Netz- oder Serverfehler beim Anlegen) und ein abgebrochenes
    // „läuft": der Entwurf kann drüben trotzdem entstanden sein — vor einer Wiederholung wird
    // deshalb nach der Laufnummer gesucht.
    const wasUnclear = !!existing && (existing.status === "unklar" || existing.status === "laeuft");
    db.prepare(
      `INSERT INTO billing_pushes (run_no, template_id, status, created_at, updated_at) VALUES (?, ?, 'laeuft', ?, ?)
       ON CONFLICT(run_no) DO UPDATE SET template_id = excluded.template_id, status = 'laeuft', error = NULL, updated_at = excluded.updated_at`
    ).run(runNo, template.id, t, t);

    const key = template.hasSecret ? BT.secretOf(db, template.id) : null;
    let creating = false;
    try {
      let externalId;
      let externalUrl = null;
      let recovered = false;
      if (!key) {
        externalId = `demo-${runNo}`;
      } else {
        const contact = await findContact(template.kind, key, document.customer.number, document.customer.billing);
        if (contact.error) throw Object.assign(new Error(contact.error), { status: 422 });
        const found = wasUnclear ? await findByRunNo(template.kind, key, contact.id, runNo) : null;
        if (found) {
          externalId = found;
          recovered = true;
        } else {
          creating = true;
          if (template.kind === "lexoffice") {
            externalId = String((await request("lexoffice", key, "POST", "/v1/invoices", lexofficeInvoice(document, contact.id))).id);
          } else {
            const r = await request("sevdesk", key, "POST", "/Invoice/Factory/saveInvoice", sevdeskInvoice(document, contact.id));
            externalId = String(((r && r.objects && r.objects.invoice) || {}).id || "");
            if (!externalId) throw Object.assign(new Error("sevDesk: keine Rechnungskennung in der Antwort"), { unclear: true });
          }
        }
        if (template.kind === "lexoffice") externalUrl = `https://app.lexoffice.de/permalink/invoices/edit/${encodeURIComponent(externalId)}`;
      }
      db.prepare("UPDATE billing_pushes SET status = 'entwurf', external_id = ?, external_url = ?, demo = ?, updated_at = ? WHERE run_no = ?")
        .run(externalId, externalUrl, key ? 0 : 1, now(), runNo);
      return { externalId, externalUrl, status: "entwurf", demo: !key, kind: template.kind, recovered };
    } catch (err) {
      // Unklar nur, wenn der Fehler beim Anlegen selbst auftrat und nicht eindeutig ist (kein
      // HTTP-Status = Zeitüberschreitung/Netz, oder 5xx). 4xx beim Anlegen und alles davor
      // (Kontaktsuche) heißt: drüben ist sicher nichts entstanden.
      const unclear = creating && (err.unclear || !err.status || err.status >= 500);
      db.prepare("UPDATE billing_pushes SET status = ?, error = ?, updated_at = ? WHERE run_no = ?").run(unclear ? "unklar" : "fehler", String(err.message).slice(0, 300), now(), runNo);
      if (unclear) return { status: 504, unclear: true, error: `Übertragung unklar (${err.message}). Beim nächsten Versuch wird zuerst im Buchhaltungssystem nach ${runNo} gesucht — es entsteht kein zweiter Entwurf.` };
      return { status: err.status === 422 ? 422 : 502, error: err.message };
    }
  }

  // Sucht einen schon angelegten Entwurf zur Laufnummer (steht im Einleitungs- bzw. Kopftext).
  // lexoffice: Rechnungsentwürfe des Kontakts, dann je Entwurf die Einleitung; sevDesk: Entwürfe
  // (Status 100) des Kontakts mit Kopftext. Liefert die externe Kennung oder null.
  async function findByRunNo(kind, key, contactId, runNo) {
    if (kind === "lexoffice") {
      const list = ((await request("lexoffice", key, "GET", `/v1/voucherlist?voucherType=invoice&voucherStatus=draft&contactId=${encodeURIComponent(contactId)}&size=100`)) || {}).content || [];
      for (const v of list) {
        const inv = await request("lexoffice", key, "GET", `/v1/invoices/${encodeURIComponent(v.id)}`);
        if (inv && String(inv.introduction || "").includes(runNo)) return String(v.id);
      }
      return null;
    }
    const list = ((await request("sevdesk", key, "GET", `/Invoice?contact[id]=${encodeURIComponent(contactId)}&contact[objectName]=Contact&status=100&limit=100`)) || {}).objects || [];
    const hit = list.find((i) => String(i.headText || "").includes(runNo));
    return hit ? String(hit.id) : null;
  }

  // Storno eines übertragenen Laufs: sevDesk-Entwurf löschen, sonst Hinweis zum Stornieren von Hand.
  async function cancel({ runNo }) {
    const row = db.prepare("SELECT * FROM billing_pushes WHERE run_no = ?").get(String(runNo || ""));
    // Ausgang einer Übertragung unklar oder noch nicht abgeschlossen (Re-Audit R2, Bug 8): drüben
    // kann ein Entwurf entstanden sein. Merken (ein späterer Übertragungsversuch lehnt ab) und
    // sagen, was von Hand zu prüfen ist — nie stillschweigend „nichts zu tun".
    if (row && (row.status === "unklar" || row.status === "laeuft")) {
      db.prepare("UPDATE billing_pushes SET status = 'storniert', updated_at = ? WHERE run_no = ?").run(now(), row.run_no);
      return { deleted: false, manual: true, hint: `Die Übertragung von ${row.run_no} war nicht abgeschlossen. Bitte im Buchhaltungssystem nach ${row.run_no} suchen und einen dort angelegten Entwurf löschen.` };
    }
    if (!row || row.status !== "entwurf") return { deleted: false, manual: false };
    const template = BT.get(db, row.template_id);
    const mark = () => db.prepare("UPDATE billing_pushes SET status = 'storniert', updated_at = ? WHERE run_no = ?").run(now(), row.run_no);
    if (row.demo) { mark(); return { deleted: true, demo: true }; }
    if (template && template.kind === "sevdesk") {
      const key = BT.secretOf(db, template.id);
      try {
        await request("sevdesk", key, "DELETE", `/Invoice/${encodeURIComponent(row.external_id)}`);
        mark();
        return { deleted: true };
      } catch (err) {
        return { deleted: false, manual: true, hint: `Entwurf ${row.external_id} in sevDesk von Hand löschen (${err.message})` };
      }
    }
    mark();
    return { deleted: false, manual: true, hint: `Beleg ${row.external_id} in lexoffice stornieren bzw. den Entwurf löschen` };
  }

  return { test, push, cancel };
}

module.exports = { createPush, validateDocument, positionOf, HOSTS, LEXOFFICE_TAX_TYPE, SEVDESK_TAX_TYPE };
