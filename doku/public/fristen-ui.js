// Fristen-Leiste über den Reitern der IT-Dokumentation (Spec §4.1).
//
// Eine Zeile, eine Zahl, ein Wort: wie viel bei diesem Kunden in den nächsten 90 Tagen abläuft und
// wie viel davon schon überfällig ist. Mehr nicht — die Liste dahinter ist die Ablauf-Ansicht
// (#/datenpflege/fristen), und genau dorthin führt die Leiste. Sie ist ein Hinweis, keine Arbeitsfläche.
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel aus Spec §7). Geladen NACH app.js;
// beide sind klassische Skripte ohne Modulgrenze, `escapeHtml`/`api` kommen deshalb direkt aus
// app.js. Aufgerufen wird hier nichts beim Laden, sondern erst aus renderItDoku().
"use strict";

// 30 statt 90 Tage (Übersicht-Runde 2026-09-22): die Leiste erscheint nur noch, wenn etwas
// überfällig oder in höchstens 30 Tagen fällig ist. Alles Weitere steht unter „Mehr → Fristen".
const FRISTEN_DAYS = 30;

// Uhr-Symbol im Stil der übrigen Icons dieser App (Inline-SVG, keine Emojis — Hausregel 21).
const FRISTEN_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>';

// `el` darf fehlen (eine Ansicht ohne Leiste), der Aufruf ist dann folgenlos. Fehler beim Laden
// werden geschluckt: die Leiste ist Beiwerk, sie darf die Seite darunter nicht mitnehmen.
async function mountFristenBar(el, customerId) {
  if (!el) return;
  el.innerHTML = "";
  let data;
  try {
    data = await api(`/api/ablauf?customerId=${encodeURIComponent(customerId)}&days=${FRISTEN_DAYS}`);
  } catch (err) {
    // Kein sichtbarer Fehler: die Leiste ist Beiwerk, und ein roter Kasten über den Reitern wäre
    // schlimmer als eine fehlende Zeile. In der Konsole steht er trotzdem — sonst sucht man beim
    // nächsten Mal an der falschen Stelle, warum die Zeile fehlt.
    console.warn("Fristen-Leiste: /api/ablauf nicht erreichbar —", err.message);
    return;
  }
  const items = data.items || [];
  const total = items.length;
  const overdue = items.filter((i) => i.daysLeft < 0).length;
  // Bei 0/0 bleibt die Leiste weg (Spec §4.1): eine Zeile, die „nichts" sagt, kostet jeden Besuch
  // dieselbe Aufmerksamkeit wie eine, die etwas sagt.
  if (total === 0 && overdue === 0) return;

  // Zustand immer als Wort, nie nur über die Farbe (Hausregel).
  const word = overdue > 0 ? "überfällig" : "nichts überfällig";
  const badgeClass = overdue > 0 ? "badge badge-danger" : "badge badge-ok";
  const href = `#/datenpflege/fristen?tage=${FRISTEN_DAYS}&kunde=${encodeURIComponent(customerId)}`;

  el.innerHTML = `
    <div class="callout ${overdue > 0 ? "callout-danger" : ""} fristen-bar" role="status">
      <span class="fristen-bar-icon" aria-hidden="true">${FRISTEN_ICON}</span>
      <span class="fristen-bar-text">
        <strong>${total}</strong> ${total === 1 ? "Frist" : "Fristen"} in ${FRISTEN_DAYS} Tagen
        <span class="fristen-bar-sep" aria-hidden="true">·</span>
        <span class="${badgeClass}">${overdue > 0 ? `${overdue} ${word}` : word}</span>
      </span>
      <a class="btn btn-ghost btn-sm fristen-bar-link" href="${href}">Fristen ansehen</a>
    </div>`;
}
