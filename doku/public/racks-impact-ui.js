// racks-impact-ui.js — „Was hängt daran?“ (2026-12-24): vor einem Neustart oder Tausch sehen, was mit ausfällt. Dialog am „⋯“ des
// Geräts mit Geräten ohne Strom, ohne Netz, Dosen nach Raum und was weiterläuft; „Im Schrank zeigen“ markiert es in der
// Zeichnung, „Text kopieren“ gibt es zum Weitergeben. Gerechnet wird in racks-impact.js, gespeichert wird nichts.

let rackImpactId = null; // Gerät, dessen Ausfall die Zeichnung gerade zeigt
let rackImpactHosted = []; // was laut Inventar darauf läuft (Dialog → Zeile über dem Schrank)

const rackImpactNow = () => (rackImpactId === null || !patchUi.graph ? null : window.dokuRackImpact.impactOf(patchUi.graph, rackImpactId));

// Was laut Inventar auf den betroffenen Geräten läuft oder an ihnen hängt (Verknüpfungen „hostet“, „versorgt“, „läuft auf“,
// „hängt an“), z. B. virtuelle Maschinen. Rückgabe [Text]; ohne Inventar leer.
const RACK_HOSTED_MAX = 40; // so viele Geräte werden abgefragt, der Dialog nennt den Rest
async function rackHostedOn(result) {
  const IN = ["läuft auf", "hängt an"];
  const OUT = ["hostet", "versorgt"];
  const lists = await Promise.all(result.inventory.slice(0, RACK_HOSTED_MAX).map(({ deviceId, inventoryId }) =>
    api(`/api/general-devices/${inventoryId}/relations`)
      .then((res) => (res.items || []).filter((r) => (r.direction === "out" ? OUT : IN).includes(r.label))
        .map((r) => ({ id: r.device_id, text: `${r.device_name}${r.geraetetyp ? ` (${r.geraetetyp})` : ""}`, on: deviceId })))
      .catch(() => [])
  ));
  const seen = new Set();
  return lists.flat().filter((x) => !seen.has(x.id) && seen.add(x.id))
    .map((x) => (x.on === result.device.id ? x.text : `${x.text} – auf ${patchUi.graph.devices.get(x.on)?.name || "?"}`));
}

function rackImpactGroupsHtml(r) {
  const I = window.dokuRackImpact;
  const own = patchUi.graph.devices.get(r.device.id)?.rack_id;
  const line = (x) => `<li><strong>${escapeHtml(x.name)}</strong> <span class="muted">${escapeHtml([x.type === "outside" ? "nicht im Schrank" : TYPE_LABELS[x.type] || x.type, x.via, x.rack && x.rackId !== own ? `Schrank ${x.rack}` : ""].filter(Boolean).join(" · "))}</span></li>`;
  const group = (title, n, body) => (n ? `<section><h3>${title} <span class="chip-count">${n}</span></h3>${body}</section>` : "");
  const list = (rows) => `<ul class="impact-list">${rows.map(line).join("")}</ul>`;
  const leaves = I.leafGroups(r.leaves).map((x) => `<li><strong>${escapeHtml(x.title)}</strong> <span class="muted">${escapeHtml(x.items.join(", "))}</span></li>`);
  return `<div class="impact-groups">
    ${group("✕ Ohne Strom", r.noPower.length, list(r.noPower))}
    ${group("✕ Ohne Netz", r.offline.length, list(r.offline))}
    ${group("! Ohne Internet", r.noInternet.length, list(r.noInternet))}
    ${group("✕ Dosen und Anschlüsse ohne Netz", r.leaves.length, `<ul class="impact-list">${leaves.join("")}</ul>`)}
    <div data-impact-hosted></div>
    ${group("✓ Läuft weiter", r.stays.length, list(r.stays))}
    ${group("? Nicht sicher eingetragen", r.labelled.length, `<ul class="impact-list">${r.labelled.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`)}
  </div>`;
}

function openRackImpactDialog(deviceId, ctx) {
  const r = patchUi.graph && window.dokuRackImpact.impactOf(patchUi.graph, deviceId);
  if (!r) return;
  const I = window.dokuRackImpact;
  let hosted = [];
  openDialog(`
    <h2>Was hängt daran?</h2>
    <p>Fällt „${escapeHtml(r.device.name)}“ aus – Neustart, Tausch, kein Strom: <strong data-impact-sum>${escapeHtml(I.summary(r))}.</strong></p>
    ${rackImpactGroupsHtml(r)}
    <p class="muted text-sm">Gezählt wird, was in der Doku steht: Kabel, Stromkabel, Dosen und Verknüpfungen im Inventar.${r.inventory.length > RACK_HOSTED_MAX ? ` Verknüpfungen von ${r.inventory.length - RACK_HOSTED_MAX} weiteren Geräten sind hier nicht geprüft.` : ""}</p>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="ri-close">Schließen</button>
      <button type="button" class="btn btn-ghost" id="ri-copy">Text kopieren</button>
      ${[r.noPower, r.offline, r.noInternet, r.stays].some((x) => x.length) ? `<button type="button" class="btn btn-secondary" id="ri-show">Im Schrank zeigen</button>` : ""}
    </div>`, { wide: true });
  document.getElementById("ri-close").addEventListener("click", closeDialog);
  document.getElementById("ri-copy").addEventListener("click", (ev) => stackCopy(ev.currentTarget, I.impactText(r, hosted), { announce: "Liste kopiert", iconSize: 14 }));
  document.getElementById("ri-show")?.addEventListener("click", () => {
    rackImpactId = deviceId;
    rackImpactHosted = hosted;
    closeDialog();
    ctx.redraw();
    view.querySelector("[data-impact-clear]")?.focus({ preventScroll: true });
  });
  rackImpactAddHosted(dialogContent, r, (list) => {
    hosted = list;
    dialogContent.querySelector("[data-impact-sum]").textContent = `${I.summary(r, hosted)}.`;
  });
}

// Gruppe „Läuft darauf“ nachtragen, sobald das Inventar geantwortet hat; `found` nur, wenn es etwas gibt und der Dialog noch steht.
function rackImpactAddHosted(container, r, found) {
  const slot = container.querySelector("[data-impact-hosted]");
  if (!slot) return;
  rackHostedOn(r).then((list) => {
    if (!list.length || !slot.isConnected) return;
    slot.innerHTML = `<section><h3>✕ Läuft darauf <span class="chip-count">${list.length}</span></h3><ul class="impact-list">${list.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul></section>`;
    found(list);
  });
}

// --- In der Zeichnung ----------------------------------------------------------------------------------------------------

// Zeile über dem Schrank, solange der Ausfall markiert ist (neben der Zeile „Weg“).
function rackImpactBarHtml() {
  const r = rackImpactNow();
  if (!r) return "";
  return `<div class="hint-bar st-warn no-print">
    <span class="hint-bar-text"><strong>Fällt „${escapeHtml(r.device.name)}“ aus:</strong> ${escapeHtml(window.dokuRackImpact.summary(r, rackImpactHosted))} <span class="muted">· im Schrank markiert</span></span>
    <button type="button" class="btn btn-secondary btn-sm" data-impact-list>Liste</button>
    <button type="button" class="btn btn-ghost btn-sm" data-impact-clear>Ausblenden</button>
  </div>`;
}

function wireRackImpactBar(container, ctx) {
  container?.querySelector("[data-impact-list]")?.addEventListener("click", () => openRackImpactDialog(rackImpactId, ctx));
  container?.querySelector("[data-impact-clear]")?.addEventListener("click", () => {
    rackImpactId = null;
    ctx.redraw();
  });
}

// Geräte in der Zeichnung kennzeichnen: Umrandung an der Blende, das Wort am Namensschild (Zustand nie nur als Farbe).
function rackImpactMark(inner) {
  inner.querySelectorAll(".impact-word").forEach((el) => el.remove());
  inner.querySelectorAll("[data-impact]").forEach((el) => el.removeAttribute("data-impact"));
  const r = rackImpactNow();
  if (!r) return;
  const mark = (id, state, sign, word) => {
    inner.querySelectorAll(`.device[data-device-id="${id}"]`).forEach((el) => el.setAttribute("data-impact", state));
    const row = inner.querySelector(`.rack-tag-row[data-device-id="${id}"]`);
    if (!row) return;
    // Schild mit mehreren Geräten (Fachboden) oder sehr kleine Zeichnung: kein Platz für eine eigene Zeile, das Zeichen steht
    // vor dem Namen.
    if (row.closest(".is-tight") || row.parentElement.querySelectorAll(".rack-tag-row").length > 1) {
      row.querySelector(".device-name").insertAdjacentHTML("afterbegin", `<span class="impact-word is-${state}" title="${word}">${sign}<span class="sr-only"> ${word}:</span> </span>`);
    } else row.insertAdjacentHTML("afterend", `<div class="impact-word is-${state}">${sign} ${word}</div>`);
  };
  mark(r.device.id, "self", "✕", "fällt aus");
  r.stays.forEach((x) => mark(x.id, "stays", "✓", "läuft weiter"));
  r.noInternet.forEach((x) => mark(x.id, "net", "!", "ohne Internet"));
  r.offline.forEach((x) => mark(x.id, "down", "✕", "ohne Netz"));
  r.noPower.forEach((x) => mark(x.id, "down", "✕", "ohne Strom"));
}
