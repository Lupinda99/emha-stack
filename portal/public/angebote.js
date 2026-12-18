// Angebote im Kundenportal (Welle 4): Liste, Ansicht mit Positionen und Summen, PDF, Annehmen oder
// Ablehnen mit Name und ausdrücklicher Bestätigung. Alle Texte gehen über textContent. Was der Kunde
// sehen und entscheiden darf, bestimmt tickets (Kunde und Ansprechpartner aus dem signierten Kontext);
// diese Seite zeigt nur an. Nur Endkunden-Texte: Sie-Form.
"use strict";
(function () {
  const C = window.portalCommon;
  const STATUS = {
    versendet: { sign: "→", word: "Wartet auf Ihre Antwort" },
    angenommen: { sign: "✓", word: "Angenommen" },
    abgelehnt: { sign: "✕", word: "Abgelehnt" },
    abgelaufen: { sign: "!", word: "Abgelaufen" },
    storniert: { sign: "✕", word: "Zurückgezogen" },
  };
  const $ = (id) => document.getElementById(id);
  const euro = (cents) => (cents == null ? "" : (cents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" }));
  const qty = (q) => Number(q).toLocaleString("de-DE", { maximumFractionDigits: 3 });
  const pct = (bp) => `${(bp / 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`;
  const day = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "");
  const statusText = (s) => `${(STATUS[s] || {}).sign || "–"} ${(STATUS[s] || {}).word || s}`;
  const td = (text, attrs) => C.el("td", attrs || {}, text);

  async function showList() {
    const r = await C.api("GET", "/api/angebote");
    $("loading").hidden = true;
    if (!r.ok) {
      window.stackDialog.error(r.error);
      return;
    }
    const list = r.data.quotes || [];
    const body = $("quotes");
    for (const q of list) {
      const tr = C.el("tr");
      const first = td("", { "data-label": "Angebot" });
      first.appendChild(C.el("a", { className: "row-link", href: `/angebote.html?ref=${encodeURIComponent(q.ref)}` }, q.number));
      tr.appendChild(first);
      tr.appendChild(td(q.subject || "", { "data-label": "Betreff" }));
      tr.appendChild(td(statusText(q.status), { "data-label": "Status" }));
      tr.appendChild(td(day(q.validUntil) || "–", { "data-label": "Gültig bis" }));
      tr.appendChild(td(euro(q.grossCents), { className: "num", "data-label": "Betrag brutto" }));
      const open = td("", { "data-label": "Öffnen" });
      open.appendChild(C.el("a", { className: "btn btn-ghost btn-sm", href: `/angebote.html?ref=${encodeURIComponent(q.ref)}` }, q.canDecide ? "Ansehen und antworten" : "Ansehen"));
      tr.appendChild(open);
      body.appendChild(tr);
    }
    $("quotes-table").hidden = list.length === 0;
    $("list-empty").hidden = list.length > 0;
    $("list-view").hidden = false;
  }

  function line(label, value, strong) {
    const tr = C.el("tr");
    tr.appendChild(C.el("th", { scope: "row" }, label));
    const cell = C.el("td", { className: "num" });
    cell.appendChild(strong ? C.el("strong", {}, value) : document.createTextNode(value));
    tr.appendChild(cell);
    return tr;
  }

  async function showDetail(ref, me) {
    const r = await C.api("GET", `/api/angebote/${encodeURIComponent(ref)}`);
    $("loading").hidden = true;
    if (!r.ok) {
      $("page-title").textContent = "Angebot nicht gefunden";
      $("page-intro").textContent = r.status === 404 ? "Dieses Angebot gibt es nicht (mehr) oder es ist nicht für Sie freigegeben." : "Das Angebot ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.";
      $("quotes-table").hidden = true;
      $("list-empty").hidden = true;
      $("list-view").hidden = false;
      $("list-title").textContent = "Zurück zur Übersicht";
      $("list-view").appendChild(C.el("a", { className: "btn btn-secondary", href: "/angebote.html" }, "Alle Angebote"));
      return;
    }
    const q = r.data;
    document.title = `${q.number} · Kundenportal`;
    // Zurück-Verweis wie auf den anderen Detailseiten (Vorgang, Anleitung, Nachweis): über dem Titel im Kopf.
    $("detail-crumb").hidden = false;
    $("page-title").textContent = `Angebot ${q.number}`;
    $("page-intro").textContent = q.subject || "";
    $("detail-title").textContent = q.subject || q.number;
    $("detail-meta").textContent = `${statusText(q.status)} · Version ${q.version} · Gültig bis ${day(q.validUntil) || "–"}${q.company && q.company.name ? ` · ${q.company.name}` : ""}`;
    $("detail-intro").textContent = [q.contactName ? `Guten Tag ${q.contactName},` : "", q.introText].filter(Boolean).join("\n\n");
    $("detail-closing").textContent = q.closingText || "";
    $("pdf-link").href = `/api/angebote/${encodeURIComponent(q.ref)}/pdf`;
    const items = $("items");
    for (const it of q.items) {
      const tr = C.el("tr");
      tr.appendChild(td(String(it.position), { className: "num", "data-label": "Pos." }));
      const name = td("", { "data-label": "Bezeichnung", "data-card": "title" });
      name.appendChild(C.el("strong", {}, it.name));
      if (it.optional) name.appendChild(C.el("span", { className: "badge" }, q.status === "angenommen" ? (it.selected ? "optional · gewählt" : "optional · nicht gewählt") : "optional"));
      if (it.articleNo) name.appendChild(C.el("div", { className: "muted" }, `Art.-Nr. ${it.articleNo}`));
      if (it.description) name.appendChild(C.el("div", { className: "muted" }, it.description));
      tr.appendChild(name);
      tr.appendChild(td(`${qty(it.quantity)} ${it.unit}`, { className: "num", "data-label": "Menge" }));
      tr.appendChild(td(euro(it.unitPriceCents), { className: "num", "data-label": "Einzelpreis" }));
      tr.appendChild(td(it.discountBp ? pct(it.discountBp) : "–", { className: "num", "data-label": "Rabatt" }));
      tr.appendChild(td(euro(it.lineNetCents), { className: "num", "data-label": "Betrag netto" }));
      items.appendChild(tr);
    }
    const totals = $("totals");
    totals.appendChild(line("Summe netto", euro(q.totals.netCents)));
    for (const t of q.totals.taxLines || []) totals.appendChild(line(`zzgl. USt ${pct(t.rateBp)} auf ${euro(t.netCents)}`, euro(t.taxCents)));
    totals.appendChild(line("Gesamtsumme brutto", euro(q.totals.grossCents), true));
    if (q.totals.optionalNetCents) totals.appendChild(line("Optionale Positionen, nicht enthalten (netto)", euro(q.totals.optionalNetCents)));

    const statusLine = $("status-line");
    if (q.decided) {
      statusLine.textContent = `${q.status === "angenommen" ? "✓ Sie haben dieses Angebot" : "✕ Dieses Angebot wurde"} am ${C.formatDate(q.decided.at, true)} ${q.status === "angenommen" ? "angenommen" : "abgelehnt"} (${q.decided.by}). Vielen Dank.`;
      statusLine.hidden = false;
    } else if (q.status === "abgelaufen") {
      statusLine.textContent = "! Dieses Angebot ist abgelaufen. Bitte sprechen Sie uns an, wenn Sie es noch wünschen.";
      statusLine.hidden = false;
    } else if (q.status === "storniert") {
      statusLine.textContent = "✕ Dieses Angebot wurde von uns zurückgezogen.";
      statusLine.hidden = false;
    }
    $("detail-view").hidden = false;
    if (q.canDecide) setupDecision(q, me);
  }

  function setupDecision(q, me) {
    $("decision-card").hidden = false;
    $("decision-customer").textContent = (me && me.customerName) || "Ihr Unternehmen";
    $("decision-name").value = (me && me.name) || "";
    const optionals = q.items.filter((i) => i.optional);
    if (optionals.length) {
      const list = $("optional-list");
      for (const o of optionals) {
        const label = C.el("label", { className: "check" });
        label.appendChild(C.el("input", { type: "checkbox", "data-key": o.key }));
        label.appendChild(document.createTextNode(` ${o.name} (${euro(o.lineNetCents)} netto)`));
        list.appendChild(label);
      }
      $("optional-box").hidden = false;
    }
    const form = $("decision-form");
    const chosen = () => [...document.querySelectorAll("#optional-list input[type=checkbox]")].filter((b) => b.checked).map((b) => b.dataset.key);

    async function send(action, extra) {
      const r = await C.api("POST", `/api/angebote/${encodeURIComponent(q.ref)}/entscheidung`, {
        action, name: $("decision-name").value.trim() || (me && me.name) || "", confirm: true, optional: action === "annehmen" ? chosen() : [], version: q.version, ...extra,
      });
      if (!r.ok) {
        // 409: das Angebot hat sich inzwischen geändert – Hinweis und neu laden; sonst steht der Fehler in der Formularzeile.
        if (r.status === 409) { await window.stackDialog.error(r.error); location.reload(); } else window.stackDialog.fieldError(form, r.error);
        return;
      }
      await window.stackDialog.notice(action === "annehmen" ? "Vielen Dank, Sie haben das Angebot angenommen. Wir melden uns mit dem weiteren Vorgehen." : "Vielen Dank für Ihre Rückmeldung. Das Angebot ist als abgelehnt vermerkt.");
      location.reload();
    }

    $("decision-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      window.stackDialog.clearFieldError(form);
      const name = $("decision-name").value.trim();
      if (name.length < 2) { window.stackDialog.fieldError(form, "Bitte geben Sie Ihren vollständigen Namen an.", $("decision-name")); return; }
      if (!$("decision-confirm").checked) { window.stackDialog.fieldError(form, "Bitte bestätigen Sie, dass Sie zur Annahme berechtigt sind.", $("decision-confirm")); return; }
      const ok = await window.stackDialog.confirm(`Möchten Sie das Angebot ${q.number} verbindlich annehmen?`, { title: "Angebot annehmen", confirmLabel: "Ja, annehmen" });
      if (ok) send("annehmen");
    });
    $("decline-btn").addEventListener("click", async () => {
      const reason = await window.stackDialog.prompt("Möchten Sie das Angebot ablehnen? Optional können Sie uns kurz den Grund nennen:", { value: "", title: "Angebot ablehnen", confirmLabel: "Ablehnen", maxLength: 1000, required: false });
      if (reason === null) return;
      send("ablehnen", { reason });
    });
  }

  C.requireMe().then((me) => {
    if (!me) return;
    const ref = new URLSearchParams(location.search).get("ref");
    if (ref) showDetail(ref, me);
    else showList();
  });
})();
