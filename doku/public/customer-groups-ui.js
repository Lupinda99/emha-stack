// customer-groups-ui.js — Filter „Kundengruppe“ (Mehrfachauswahl) für Kundenliste, RMM › Kunden und die Geräteliste
// über alle Kunden (Paket rl-sms-kundengruppen). Die Gruppen kommen aus dem Kundenstamm (GET /api/customer-groups);
// hier wird nur ausgewählt und gefiltert. Ein Kunde passt, wenn er in MINDESTENS einer gewählten Gruppe ist.
//
// Reine Logik + eine kleine Einhängefunktion (mount): customer-groups-ui.test.js lädt die Datei unverändert in
// `node --test` (Muster customer-list.js). Im Browser: window.dokuCustomerGroups. Wird VOR app.js geladen.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuCustomerGroups = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // „a,b“ → ["a","b"] (nur Kennungszeichen, höchstens 20) und zurück.
  function parseIds(value) {
    return String(value || "").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]{1,64}$/.test(s)).slice(0, 20);
  }
  function serializeIds(ids) {
    return (ids || []).join(",");
  }

  // Passt der Kunde zur Auswahl? Ohne Auswahl passt jeder. members: { "<kundenId>": ["<gruppenId>", …] }.
  function matches(customerId, selected, members) {
    if (!selected || !selected.length) return true;
    const mine = (members && members[String(customerId)]) || [];
    return selected.some((id) => mine.includes(id));
  }

  function filterRows(rows, selected, members, idOf = (r) => r.id) {
    return selected && selected.length ? rows.filter((r) => matches(idOf(r), selected, members)) : rows;
  }

  // Auswahl auf vorhandene Gruppen beschränken (eine gelöschte Gruppe aus einer alten Adresse filtert nichts weg).
  function knownOnly(selected, groups) {
    return (selected || []).filter((id) => (groups || []).some((g) => g.id === id));
  }

  // Der Zustand steht als Wort/Zeichen im Chip (✓ bei gewählt), nie nur als Farbe.
  function chipsHtml({ groups, selected = [], label = "Kundengruppe" }) {
    if (!groups || !groups.length) return "";
    return `<div class="chips scroll-row" role="group" aria-label="${esc(label)}" data-group-chips>
      <span class="chip-group-label">${esc(label)}</span>
      ${groups.map((g) => {
        const on = selected.includes(g.id);
        return `<button type="button" class="chip" aria-pressed="${on}" data-group-id="${esc(g.id)}" title="${esc(g.name)}: ${g.count} ${g.count === 1 ? "Kunde" : "Kunden"}">${on ? "✓ " : ""}${esc(g.name)} <span class="chip-count">${g.count}</span></button>`;
      }).join("")}
    </div>`;
  }

  // In ein Element einhängen und verdrahten. Rückgabe: { get, set }.
  function mount(el, { groups, selected = [], label, onChange } = {}) {
    let current = knownOnly(selected, groups);
    const draw = () => { el.innerHTML = chipsHtml({ groups, selected: current, label }); };
    draw();
    el.addEventListener("click", (ev) => {
      const btn = ev.target.closest && ev.target.closest("[data-group-id]");
      if (!btn || !el.contains(btn)) return;
      const id = btn.dataset.groupId;
      current = current.includes(id) ? current.filter((x) => x !== id) : current.concat(id);
      draw();
      const again = el.querySelector(`[data-group-id="${id}"]`);
      if (again) again.focus();
      if (onChange) onChange(current.slice());
    });
    return { get: () => current.slice(), set: (ids) => { current = knownOnly(ids, groups); draw(); } };
  }

  // Gruppen laden: { groups, members } oder null (Fehler — der Filter erscheint dann einfach nicht).
  async function load(apiFn) {
    try {
      const data = await apiFn("/api/customer-groups");
      return data && Array.isArray(data.groups) ? { groups: data.groups, members: data.members || {} } : null;
    } catch {
      return null;
    }
  }

  return { parseIds, serializeIds, matches, filterRows, knownOnly, chipsHtml, mount, load };
});
