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
    const expired = d.validity === "expired";
    const valid = d.validUntil ? ` · ${expired ? "Gültigkeit abgelaufen am" : "gültig bis"} ${C.formatDate(`${d.validUntil}T00:00:00`)}` : "";
    document.getElementById("notfall-meta").textContent = `Freigegebene Fassung ${d.versionLabel}${d.approvedOn ? ` vom ${C.formatDate(`${d.approvedOn}T00:00:00`)}` : ""}${valid}`;
    // Re-Audit S3 (niedrig): eine abgelaufene Fassung bleibt sichtbar (im Ernstfall besser als
    // nichts), trägt aber ein Warnwort statt nur des Datums.
    if (expired) {
      const box = document.getElementById("notfall-expired");
      box.textContent = "! Gültigkeit abgelaufen — diese Fassung ist nicht mehr aktuell geprüft. Telefonnummern im Zweifel bei uns nachfragen; eine aktualisierte Fassung ist in Arbeit.";
      box.hidden = false;
    }
    // Alarmierungsstufen der freigegebenen Fassung (emergency-tiefe).
    const levels = d.alarmLevels || [];
    const levelsEl = document.getElementById("alarm-levels");
    for (const l of levels) {
      const card = C.el("div", { className: "card card-sm" });
      card.appendChild(C.el("strong", {}, l.label));
      if (l.decidedBy) card.appendChild(C.el("div", { className: "muted" }, `Wer ruft aus: ${l.decidedBy}`));
      if (l.criteria) {
        const ul = C.el("ul");
        for (const line of String(l.criteria).split("\n").map((x) => x.trim()).filter(Boolean)) ul.appendChild(C.el("li", {}, line));
        card.appendChild(ul);
      }
      if ((l.chain || []).length) {
        const ol = C.el("ol");
        for (const c of l.chain) {
          const li = C.el("li");
          li.appendChild(C.el("span", {}, `${c.role ? `${c.role}: ` : ""}${c.name} `));
          const href = telHref(c.phone);
          li.appendChild(href ? C.el("a", { href, className: "notfall-phone" }, c.phone) : C.el("span", {}, c.phone));
          const extra = [c.reachMinutes != null ? `erreichbar binnen ${c.reachMinutes} min` : "", c.availability].filter(Boolean).join(" · ");
          if (extra) li.appendChild(C.el("span", { className: "muted" }, ` · ${extra}`));
          ol.appendChild(li);
        }
        card.appendChild(ol);
      }
      levelsEl.appendChild(card);
    }
    document.getElementById("alarm-section").hidden = levels.length === 0;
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
