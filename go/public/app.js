// Loaded LAST: the router. window.go (core.js) and every render* function (view modules) already
// exist by now, so dispatching and the initial route() are safe.
const view = window.go.view;


function route() {
  window.go.clearTimers();
  // Offene Dialoge (z. B. „Link bearbeiten“) hängen am body, nicht in der Ansicht: bei einem
  // Adresswechsel (Zurück-Taste) sonst läge das Overlay samt Fokusfalle über der neuen Ansicht.
  if (window.stackDialog && stackDialog.closeAll) stackDialog.closeAll();
  const hash = window.location.hash.slice(1) || "/";
  // Kunden-Cockpit-Deep-Link (docs/module/customers.md): "#/campaigns?customer=<centralId>" bzw.
  // "#/links?customer=<centralId>" — vor dem Segment-Split abtrennen, sonst würde "campaigns?…"
  // nie auf den Routen-Namen "campaigns" matchen.
  const [hashPath, hashQuery] = hash.split("?");
  const parts = hashPath.split("/").filter(Boolean);
  // Vertrag 2.5: die Shell hängt ?customer= an die Wurzel-URL (vor dem #), nicht an den Hash —
  // location.search zuerst einlesen, der Hash (falls er selbst eine Query trägt, ältere Deep-Links)
  // gewinnt bei Überschneidung. Ohne das ginge der Kundenkontext beim Klick aus der Shell verloren.
  const params = new URLSearchParams(window.location.search);
  for (const [key, value] of new URLSearchParams(hashQuery || "")) params.set(key, value);
  const q = parts[0] || "";
  const carrierTypes = { links: "link", pixels: "pixel", images: "image", files: "file", sites: "site" };
  const detailTypes = { link: "link", pixel: "pixel", image: "image", file: "file", site: "site" };

  if (parts.length === 0) {
    // Wurzel-URL mit Kundenkontext (Shell-Klick auf "Kampagnen", kein eigener Hash): landet sonst
    // ungefiltert auf der Übersicht und der Kunde geht still verloren — stattdessen direkt in die
    // Kampagnenliste springen, wie es das Modul-Label "Kampagnen" in der Shell verspricht.
    if (params.get("customer")) {
      const customer = params.get("customer");
      history.replaceState(null, "", window.location.pathname);
      window.location.hash = `/campaigns?customer=${encodeURIComponent(customer)}`;
      return;
    }
    return window.renderOverview();
  }
  if (q === "live") {
    return window.renderLive();
  }
  if (q === "settings") {
    return window.renderSettings();
  }
  if (carrierTypes[q]) {
    return window.renderCarrierList(carrierTypes[q], params.get("customer") || null);
  }
  if (detailTypes[q] && parts[1]) {
    return window.renderCarrierDetail(detailTypes[q], parts[1]);
  }
  if (q === "mailings") {
    return window.renderMailingList();
  }
  if (q === "mailing" && parts[1] && parts[2] === "recipient" && parts[3]) {
    return window.renderRecipientDetail(parts[1], parts[3]);
  }
  if (q === "mailing" && parts[1]) {
    return window.renderMailingDetail(parts[1]);
  }
  if (q === "campaigns") {
    return window.renderCampaignList(params.get("customer") || null);
  }
  if (q === "campaign" && parts[1]) {
    return window.renderCampaignDetail(parts[1]);
  }
  // Berichte (G-5): #/report?campaign=<id> oder #/report?customer=<zentrale Kennung>.
  if (q === "report" && (params.get("campaign") || params.get("customer"))) {
    return window.renderReport(params);
  }
  if (q === "hit" && parts[1]) return window.renderHitDetail(parts[1]);
  if (q === "visitor" && parts[1]) return window.renderVisitor(parts[1]);
  view.innerHTML = `${window.go.pageHead("Seite nicht gefunden")}<div class="card"><p class="muted">Diese Adresse gibt es hier nicht.</p></div>`;
  window.go.announce("Seite nicht gefunden.");
}
window.addEventListener("hashchange", route);


// Rechte (shared/perms-ui.js, Rechte-Katalog 2026-09-26): deaktiviert Knöpfe mit data-perm, auch in
// später gerenderten Ansichten. Der Server prüft ohnehin; ohne Antwort bleibt alles wie gerendert.
fetch("/api/me")
  .then((r) => (r.ok ? r.json() : null))
  .then((me) => me && window.stackPerms && window.stackPerms.init(me))
  .catch(() => {});
route();
