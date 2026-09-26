// IT-Notfall (emergency, Tiefe-Runde portal-inhalte): die zuletzt FREIGEGEBENE Notfallkarte des
// Kunden -- Anrufliste mit Telefonlinks und das Notfallhandbuch als PDF. Nur für Kontakte mit
// Zugang „alle Tickets“; ob etwas da ist, entscheidet emergency.
"use strict";
(function () {
  const C = window.portalCommon;

  function telHref(number) {
    const digits = String(number || "").replace(/[^\d+]/g, "");
    return digits ? `tel:${digits}` : null;
  }

  function contactCard(c) {
    const card = C.el("div", { className: "card card-sm" });
    const head = C.el("div", { className: "card-head" });
    head.appendChild(C.el("strong", {}, c.name || c.role));
    if (c.primary) head.appendChild(C.el("span", { className: "badge badge-info" }, "Zuerst anrufen"));
    card.appendChild(head);
    if (c.role && c.name) card.appendChild(C.el("div", { className: "muted" }, c.role));
    for (const [label, number] of [["Telefon", c.phone], ["Alternativ", c.phoneAlt]]) {
      if (!number) continue;
      const line = C.el("p");
      const href = telHref(number);
      line.appendChild(C.el("span", { className: "muted" }, `${label}: `));
      line.appendChild(href ? C.el("a", { href, className: "notfall-phone" }, number) : C.el("span", {}, number));
      card.appendChild(line);
    }
    if (c.availability) card.appendChild(C.el("div", { className: "muted" }, `Erreichbar: ${c.availability}`));
    return card;
  }

  async function load() {
    const r = await C.api("GET", "/api/notfall");
    document.getElementById("loading").hidden = true;
    if (!r.ok) {
      window.stackDialog.error(r.data.error || "Die Notfallkarte ist gerade nicht erreichbar.");
      return;
    }
    if (!r.data.available) {
      document.getElementById("empty").hidden = false;
      return;
    }
    const d = r.data;
    const valid = d.validUntil ? ` · gültig bis ${C.formatDate(`${d.validUntil}T00:00:00`)}` : "";
    document.getElementById("notfall-meta").textContent = `Freigegebene Fassung ${d.versionLabel}${d.approvedOn ? ` vom ${C.formatDate(`${d.approvedOn}T00:00:00`)}` : ""}${valid}`;
    const contactsEl = document.getElementById("contacts");
    for (const c of d.contacts || []) contactsEl.appendChild(contactCard(c));
    if (!(d.contacts || []).length) contactsEl.appendChild(C.el("p", { className: "muted" }, "Keine Kontakte hinterlegt."));
    const scenarios = d.scenarios || [];
    const list = document.getElementById("scenarios");
    for (const s of scenarios) list.appendChild(C.el("li", {}, s.kind && s.kind !== s.title ? `${s.title} (${s.kind})` : s.title));
    document.getElementById("scenarios-section").hidden = scenarios.length === 0;
    document.getElementById("notfall").hidden = false;
  }

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
