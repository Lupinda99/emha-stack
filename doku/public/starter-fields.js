// Feldliste des Kunden-Starters (docs/superpowers/specs/2026-11-20-kunden-starter-design.md).
//
// EINE Definition für Browser (window.STARTER_FIELDS, Seite #/kunde-einrichten) und Server
// (require: lib/starter-validate.js). Neues Feld = ein Eintrag hier + ggf. die Zuordnung im
// Schreibschritt (lib/starter-commit.js).
//
// Gestalt des Entwurfs (payload, jsonb in starter_drafts):
//   kunde:      { name, kurzname, branche, status, telefon, email, website, debitorennummer, notizen }
//   kontakte:   [{ name, rolle, email, telefon, portal }]        einladungen: true|false
//   standorte:  [{ name, strasse, plz, ort, zugang, arbeitsplaetze, firmenadresse }]
//   netzwerk:   [{ standortIndex, internet: {…}, lan: {…}, vlans: [{…}], wlans: [{…}] }]
//   zugaenge:   [{ wofuer, adresse, benutzer }]
//   schraenke:  [{ name, standortIndex, height_u }]
//   geraete:    [{ name, typ, modell, ip, schrankIndex, he }]    schrankIndex "" = kein Schrank
//   vertrag:    { vertrag, sla, gruppe, rmmPaket, monitore }
//   uebernehmen: <central_id>  (nur wenn der Nutzer „Bestehenden Kunden übernehmen" gewählt hat)
//
// Felder vom Typ "secret" stehen NIE im payload, sondern im getrennten Objekt `secrets`
// (verschlüsselt als ein Blob), Schlüssel = Pfad wie im payload, z. B. "zugaenge.2.passwort" oder
// "netzwerk.0.wlans.1.passwort". secretPaths() unten listet die Pfade eines Entwurfs.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.STARTER_FIELDS = api.STARTER_FIELDS;
    root.STARTER = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Rack-Typen aus server.js DEVICE_TYPES plus drei, die im Schrank als "other" landen.
  const DEVICE_TYPE_OPTIONS = [
    { value: "firewall", label: "Firewall", rackType: "firewall" },
    { value: "router", label: "Router", rackType: "router" },
    { value: "switch", label: "Switch", rackType: "switch" },
    { value: "server", label: "Server", rackType: "server" },
    { value: "ups", label: "USV", rackType: "ups" },
    { value: "patchpanel", label: "Patchpanel", rackType: "patchpanel" },
    { value: "nas", label: "NAS", rackType: "other" },
    { value: "drucker", label: "Drucker", rackType: "other" },
    { value: "sonstiges", label: "Sonstiges", rackType: "other" },
  ];

  const STARTER_FIELDS = [
    {
      key: "kunde", title: "Kunde", lead: "Stammdaten der Firma.", kind: "form",
      fields: [
        { key: "name", label: "Firmenname", type: "text", required: true },
        { key: "kurzname", label: "Kurzname", type: "text" },
        { key: "branche", label: "Branche", type: "text", suggest: ["Steuerberatung", "Handwerk", "Arztpraxis"] },
        { key: "status", label: "Status", type: "select", options: [{ value: "aktiv", label: "aktiv" }, { value: "interessent", label: "Interessent" }] },
        { key: "telefon", label: "Telefon Zentrale", type: "tel" },
        { key: "email", label: "E-Mail allgemein", type: "email" },
        { key: "website", label: "Website", type: "text" },
        { key: "debitorennummer", label: "Debitorennummer", type: "text", placeholder: "optional" },
        { key: "notizen", label: "Notizen", type: "textarea", placeholder: "Was du beim Erstgespräch erfahren hast …" },
      ],
    },
    {
      key: "kontakte", title: "Ansprechpartner", kind: "table",
      lead: "Mindestens einer mit E-Mail. Rolle bestimmt, wer bei Störung, Rechnung oder Notfall angerufen wird.",
      fields: [
        { key: "name", label: "Name", type: "text" },
        { key: "rolle", label: "Rolle", type: "select", options: [
          { value: "Entscheider", label: "Entscheider" }, { value: "Technik", label: "Technik" },
          { value: "Buchhaltung", label: "Buchhaltung" }, { value: "Notfall", label: "Notfall" }] },
        { key: "email", label: "E-Mail", type: "email" },
        { key: "telefon", label: "Telefon", type: "tel" },
        { key: "portal", label: "Portal-Zugang", type: "select", options: [
          { value: "all", label: "alles der Firma" }, { value: "own", label: "nur eigene" }, { value: "none", label: "kein Zugang" }] },
      ],
      switches: [{ key: "einladungen", label: "Portal-Einladungen nach dem Anlegen verschicken" }],
    },
    {
      key: "standorte", title: "Standorte", kind: "repeat",
      lead: "Jeder Standort bekommt im nächsten Schritt sein eigenes Netzwerk.",
      fields: [
        { key: "name", label: "Bezeichnung", type: "text", placeholder: "Hauptsitz" },
        { key: "strasse", label: "Straße", type: "text" },
        { key: "plz", label: "PLZ", type: "text" },
        { key: "ort", label: "Ort", type: "text" },
        { key: "zugang", label: "Zugang / Schlüssel", type: "text" },
        { key: "arbeitsplaetze", label: "Arbeitsplätze ca.", type: "number" },
        { key: "firmenadresse", label: "ist Firmenadresse", type: "checkbox" },
      ],
    },
    {
      key: "netzwerk", title: "Netzwerk", kind: "repeat", per: "standorte",
      lead: "Je Standort. Was du nicht weißt, leer lassen – der Netzwerk-Scan des Agenten füllt später nach.",
      groups: [
        { key: "internet", title: "Internet", kind: "form", fields: [
          { key: "provider", label: "Provider", type: "text" },
          { key: "anschluss", label: "Anschluss", type: "select", options: [
            { value: "", label: "–" }, { value: "Glasfaser", label: "Glasfaser" }, { value: "VDSL", label: "VDSL" }, { value: "Kabel", label: "Kabel" }] },
          { key: "bandbreite", label: "Bandbreite", type: "text", placeholder: "500/100" },
          { key: "oeffentliche_ip", label: "Öffentliche IP", type: "text", placeholder: "203.0.113.7", hint: "Leer lassen, wenn die Adresse dynamisch ist." },
          { key: "kundennummer", label: "Kundennummer Provider", type: "text", placeholder: "optional" },
        ] },
        { key: "lan", title: "LAN", kind: "form", fields: [
          { key: "netz", label: "Netz", type: "text", placeholder: "192.168.10.0/24" },
          { key: "gateway", label: "Gateway", type: "text" },
          { key: "dns", label: "DNS", type: "text" },
          { key: "dhcp", label: "DHCP-Bereich", type: "text" },
          { key: "domaene", label: "Domäne", type: "text" },
        ] },
        { key: "vlans", title: "VLANs", kind: "table", fields: [
          { key: "vlan_id", label: "ID", type: "number" },
          { key: "name", label: "Name", type: "text" },
          { key: "netz", label: "Netz", type: "text" },
          { key: "zweck", label: "Zweck", type: "text" },
        ] },
        { key: "wlans", title: "WLAN", kind: "table", fields: [
          { key: "ssid", label: "SSID", type: "text" },
          { key: "vlan", label: "VLAN", type: "text" },
          { key: "passwort", label: "Passwort", type: "secret" },
        ] },
      ],
    },
    {
      key: "zugaenge", title: "Zugangsdaten", kind: "table",
      lead: "Werden verschlüsselt in der Doku abgelegt. Häufige Einträge sind schon vorgeschlagen – leere Zeilen werden ignoriert.",
      fields: [
        { key: "wofuer", label: "Wofür", type: "text", placeholder: "Switch, NAS, Provider-Portal …" },
        { key: "adresse", label: "Adresse / Host", type: "text" },
        { key: "benutzer", label: "Benutzer", type: "text" },
        { key: "passwort", label: "Passwort", type: "secret" },
      ],
      rowsSuggest: [{ wofuer: "Router / Firewall" }, { wofuer: "Domänen-Admin" }, { wofuer: "Microsoft 365 Admin" }],
    },
    {
      key: "schraenke", title: "Schränke", kind: "table",
      lead: "Serverschrank, Netzwerkverteiler … Geräte können im nächsten Schritt einem Schrank und einer Höheneinheit zugeordnet werden.",
      fields: [
        { key: "name", label: "Name", type: "text" },
        { key: "standortIndex", label: "Standort", type: "select", optionsFrom: "standorte" },
        { key: "height_u", label: "Höheneinheiten", type: "number" },
      ],
    },
    {
      key: "geraete", title: "Geräte", kind: "table",
      lead: "Netzwerk- und Servergeräte. PCs und Laptops musst du nicht abtippen – die meldet der Agent nach der Installation selbst.",
      fields: [
        { key: "name", label: "Name", type: "text" },
        { key: "typ", label: "Typ", type: "select", options: DEVICE_TYPE_OPTIONS.map(({ value, label }) => ({ value, label })) },
        { key: "modell", label: "Hersteller / Modell", type: "text" },
        { key: "ip", label: "IP", type: "text" },
        { key: "schrankIndex", label: "Schrank", type: "select", optionsFrom: "schraenke", emptyLabel: "– kein Schrank –" },
        { key: "he", label: "HE", type: "he", placeholder: "10–14" },
      ],
    },
    {
      key: "vertrag", title: "Vertrag & Dienste", kind: "form",
      lead: "Was nach dem Anlegen gleich mit eingerichtet werden soll.",
      fields: [
        { key: "vertrag", label: "Vertrag", type: "select", options: [
          { value: "", label: "– später –" },
          { value: "managed-basis", label: "Managed Service Basis", kind: "flatrate" },
          { value: "managed-premium", label: "Managed Service Premium", kind: "flatrate" },
          { value: "stundenpaket", label: "Stundenpaket", kind: "stundenpaket" }] },
        // tickets verlangt bei kind "stundenpaket" die enthaltenen Stunden (hoursIncluded).
        { key: "stunden", label: "Stunden im Paket", type: "number", placeholder: "z. B. 10", showIf: { vertrag: "stundenpaket" } },
        { key: "sla", label: "SLA", type: "select", options: [
          { value: "standard", label: "Standard (8 h)", responseHours: 8 },
          { value: "premium", label: "Premium (4 h)", responseHours: 4 }] },
        { key: "gruppe", label: "Kundengruppe", type: "select", optionsFrom: "kundengruppen", emptyLabel: "– keine –" },
        { key: "rmmPaket", label: "RMM-Installationspaket für diesen Kunden erzeugen (Link zum Agent-Download)", type: "checkbox" },
        { key: "monitore", label: "Website und Mail-Domain in „status“ überwachen", type: "checkbox" },
      ],
    },
  ];

  // Alle Geheimnis-Pfade, die ein Entwurf haben KANN (für vorhandene Zeilen) — die Seite und der
  // Server benutzen dieselbe Liste.
  function secretPaths(payload) {
    const p = payload || {};
    const out = [];
    (Array.isArray(p.zugaenge) ? p.zugaenge : []).forEach((_, i) => out.push(`zugaenge.${i}.passwort`));
    (Array.isArray(p.netzwerk) ? p.netzwerk : []).forEach((n, i) => {
      (Array.isArray(n && n.wlans) ? n.wlans : []).forEach((_, j) => out.push(`netzwerk.${i}.wlans.${j}.passwort`));
    });
    return out;
  }

  return { STARTER_FIELDS, DEVICE_TYPE_OPTIONS, secretPaths };
});
