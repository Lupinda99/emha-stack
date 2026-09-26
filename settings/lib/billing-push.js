// Übertragung eines festgeschriebenen Abrechnungslaufs als Rechnungs-ENTWURF nach lexoffice oder
// sevDesk (Tiefe-Audit A3 Paket 2, P2). Nie eine fertige Rechnung: die Rechnungsnummer vergibt das
// Buchhaltungssystem beim Finalisieren dort (GoBD).
//
// - Ziel-Hosts sind fest (nicht eingebbar): api.lexoffice.io, my.sevdesk.de.
// - Kontakt: Suche über die Kundennummer. Kein Treffer oder mehrere → Abbruch mit Hinweis
//   „Kontakt im Buchhaltungssystem anlegen oder zuordnen" — nie stilles Anlegen.
// - Doppelte Übertragung ist über billing_pushes.run_no gesperrt (Timeout/Wiederholung): ein
//   erfolgreicher Lauf wird nie ein zweites Mal übertragen, ein fehlgeschlagener darf erneut.
// - Demo-Modus: ohne API-Schlüssel wird nichts gesendet; die Übertragung wird simuliert
//   (externe Kennung demo-<Laufnummer>), damit sich der Ablauf ohne Zugangsdaten vorführen lässt.
"use strict";
const BT = require("./billing");

const HOSTS = { lexoffice: "https://api.lexoffice.io", sevdesk: "https://my.sevdesk.de/api/v1" };
const TIMEOUT_MS = 10000;
const RUN_NO = /^AB-\d{4}-\d{2}-\d{4}$/;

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
  return null;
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

  async function findContact(kind, key, number) {
    if (!number) return { error: "Der Kunde hat keine Kundennummer — Kontakt im Buchhaltungssystem anlegen oder zuordnen." };
    const list = kind === "lexoffice"
      ? ((await request("lexoffice", key, "GET", `/v1/contacts?number=${encodeURIComponent(number)}`)) || {}).content || []
      : ((await request("sevdesk", key, "GET", `/Contact?customerNumber=${encodeURIComponent(number)}&depth=1`)) || {}).objects || [];
    if (list.length !== 1) return { error: `Kein eindeutiger Kontakt mit Kundennummer ${number} — Kontakt im Buchhaltungssystem anlegen oder zuordnen.` };
    return { id: String(list[0].id) };
  }

  function lexofficeInvoice(doc, contactId) {
    return {
      voucherDate: `${doc.periodTo}T00:00:00.000+01:00`,
      address: { contactId },
      lineItems: doc.lines.map((l) => ({
        type: "custom", name: l.text.slice(0, 255), quantity: l.qtyMilli / 1000, unitName: l.unit,
        unitPrice: { currency: "EUR", netAmount: money(l.qtyMilli ? Math.round((l.amountCents * 1000) / l.qtyMilli) : 0), taxRatePercentage: l.taxRateBp / 100 },
      })),
      totalPrice: { currency: "EUR" },
      taxConditions: { taxType: "net" },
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
        status: 100, invoiceType: "RE", currency: "EUR", taxType: "default", timeToPay: doc.paymentTermDays,
        header: "Rechnung", headText: `Leistungen laut Abrechnung ${doc.runNo}`,
      },
      invoicePosSave: doc.lines.map((l) => ({
        objectName: "InvoicePos", mapAll: true, name: l.text.slice(0, 255), quantity: l.qtyMilli / 1000,
        price: money(l.qtyMilli ? Math.round((l.amountCents * 1000) / l.qtyMilli) : 0), taxRate: l.taxRateBp / 100, unity: { id: 1, objectName: "Unity" },
      })),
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
    db.prepare(
      `INSERT INTO billing_pushes (run_no, template_id, status, created_at, updated_at) VALUES (?, ?, 'laeuft', ?, ?)
       ON CONFLICT(run_no) DO UPDATE SET template_id = excluded.template_id, status = 'laeuft', error = NULL, updated_at = excluded.updated_at`
    ).run(runNo, template.id, t, t);

    const key = template.hasSecret ? BT.secretOf(db, template.id) : null;
    try {
      let externalId;
      let externalUrl = null;
      if (!key) {
        externalId = `demo-${runNo}`;
      } else {
        const contact = await findContact(template.kind, key, document.customer.number);
        if (contact.error) throw Object.assign(new Error(contact.error), { status: 422 });
        if (template.kind === "lexoffice") {
          const r = await request("lexoffice", key, "POST", "/v1/invoices", lexofficeInvoice(document, contact.id));
          externalId = String(r.id);
          externalUrl = `https://app.lexoffice.de/permalink/invoices/edit/${encodeURIComponent(externalId)}`;
        } else {
          const r = await request("sevdesk", key, "POST", "/Invoice/Factory/saveInvoice", sevdeskInvoice(document, contact.id));
          externalId = String(((r && r.objects && r.objects.invoice) || {}).id || "");
          if (!externalId) throw new Error("sevDesk: keine Rechnungskennung in der Antwort");
        }
      }
      db.prepare("UPDATE billing_pushes SET status = 'entwurf', external_id = ?, external_url = ?, demo = ?, updated_at = ? WHERE run_no = ?")
        .run(externalId, externalUrl, key ? 0 : 1, now(), runNo);
      return { externalId, externalUrl, status: "entwurf", demo: !key, kind: template.kind };
    } catch (err) {
      db.prepare("UPDATE billing_pushes SET status = 'fehler', error = ?, updated_at = ? WHERE run_no = ?").run(String(err.message).slice(0, 300), now(), runNo);
      return { status: err.status === 422 ? 422 : 502, error: err.message };
    }
  }

  // Storno eines übertragenen Laufs: sevDesk-Entwurf löschen, sonst Hinweis zum Stornieren von Hand.
  async function cancel({ runNo }) {
    const row = db.prepare("SELECT * FROM billing_pushes WHERE run_no = ?").get(String(runNo || ""));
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

module.exports = { createPush, validateDocument, HOSTS };
