// Loaded LAST: the router. window.go (core.js) and every render* function (view modules) already
// exist by now, so dispatching and the initial route() are safe.
const view = window.go.view;

function setActiveTab(nav) {
  document.querySelectorAll("#subnav [role=tab]").forEach((el) => {
    const active = (el.dataset.nav || "") === nav;
    el.setAttribute("aria-selected", active ? "true" : "false");
    el.tabIndex = active ? 0 : -1;
  });
}

function route() {
  window.go.clearTimers();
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
    setActiveTab("");
    return window.renderOverview();
  }
  if (q === "live") {
    setActiveTab("live");
    return window.renderLive();
  }
  if (q === "settings") {
    setActiveTab("settings");
    return window.renderSettings();
  }
  if (carrierTypes[q]) {
    setActiveTab(q);
    return window.renderCarrierList(carrierTypes[q], params.get("customer") || null);
  }
  if (detailTypes[q] && parts[1]) {
    setActiveTab(q + "s");
    return window.renderCarrierDetail(detailTypes[q], parts[1]);
  }
  if (q === "mailings") {
    setActiveTab("mailings");
    return window.renderMailingList();
  }
  if (q === "mailing" && parts[1] && parts[2] === "recipient" && parts[3]) {
    setActiveTab("mailings");
    return window.renderRecipientDetail(parts[1], parts[3]);
  }
  if (q === "mailing" && parts[1]) {
    setActiveTab("mailings");
    return window.renderMailingDetail(parts[1]);
  }
  if (q === "campaigns") {
    setActiveTab("campaigns");
    return window.renderCampaignList(params.get("customer") || null);
  }
  if (q === "campaign" && parts[1]) {
    setActiveTab("campaigns");
    return window.renderCampaignDetail(parts[1]);
  }
  if (q === "hit" && parts[1]) return window.renderHitDetail(parts[1]);
  if (q === "visitor" && parts[1]) return window.renderVisitor(parts[1]);
  view.innerHTML = `<div class="card"><p class="muted">Seite nicht gefunden.</p></div>`;
  window.go.announce("Seite nicht gefunden.");
}
window.addEventListener("hashchange", route);

if (window.wireTablist) {
  const sn = document.getElementById("subnav");
  window.wireTablist(sn, (tab) => {
    window.location.hash = tab.getAttribute("href").slice(1);
  });
}

route();
