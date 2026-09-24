// Logos in Druckansichten (window.print()) — Gegenstück zur PDF-Kopfzeile aus lib/stack-branding.js.
//
// Legt beim Laden eine Kopfzeile an, die nur im Druck sichtbar ist: links das Logo des
// IT-Betriebs, rechts das des Kunden. Die Bilder lädt die App selbst aus
// (GET /api/branding/company-logo bzw. /api/branding/customer-logo/<central_id>, siehe
// stack-branding.js mountRoutes) — dieselbe Origin, CSP img-src 'self'. Sie werden sofort geladen,
// nicht erst beim Drucken: window.print() wartet nicht auf Bilder.
//
// Kunde: aus dem Kundenkontext der Shell (stack:customer) oder ausdrücklich per
//   window.stackPrintBrand.setCustomer(centralId)   // null = kein Kundenlogo
// Fehlt ein Logo (404), bleibt seine Stelle leer.
(function () {
  if (window.stackPrintBrand) return;
  const UUIDISH = /^[\w-]{1,100}$/;
  let bar = null;
  let customerImg = null;
  let current = null;

  function img(cls, alt) {
    const i = document.createElement("img");
    i.className = cls;
    i.alt = alt;
    i.hidden = true;
    i.addEventListener("load", () => { i.hidden = false; });
    i.addEventListener("error", () => { i.hidden = true; });
    return i;
  }

  function ensure() {
    if (bar || !document.body) return;
    bar = document.createElement("div");
    bar.className = "print-brand";
    bar.setAttribute("aria-hidden", "true");
    const company = img("print-brand-company", "");
    company.src = "/api/branding/company-logo";
    customerImg = img("print-brand-customer", "");
    bar.appendChild(company);
    bar.appendChild(customerImg);
    document.body.insertBefore(bar, document.body.firstChild);
  }

  function setCustomer(centralId) {
    ensure();
    const id = centralId && UUIDISH.test(String(centralId)) ? String(centralId) : null;
    if (id === current || !customerImg) return;
    current = id;
    customerImg.hidden = true;
    if (id) customerImg.src = "/api/branding/customer-logo/" + encodeURIComponent(id);
    else customerImg.removeAttribute("src");
  }

  function fromShell() {
    const c = window.stackShell && window.stackShell.customer;
    if (c && c.id) setCustomer(c.id);
  }

  function init() {
    ensure();
    fromShell();
  }

  document.addEventListener("stack:customer", (ev) => setCustomer(ev.detail && ev.detail.id));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.stackPrintBrand = Object.freeze({ setCustomer });
})();
