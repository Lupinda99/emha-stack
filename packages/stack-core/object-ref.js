// object-ref.js — eine Identität je Objekt über alle Apps: `emha:<app>:<typ>:<id>`
// (Paket objektref, 2026-10-01).
//
// Kunden haben seit dem Kundenstamm ihre zentrale Kennung; Geräte, Tickets, Wissenseinträge,
// Läufe, Freigaben und Monitore hatten keine gemeinsame Schreibweise. Diese Datei legt sie fest:
// Typtabelle je App, strenges Parsen, Formatieren und den Deep-Link je Objekt. Der Auflöser
// `GET /api/console/related` (customers) und die Module (`GET /api/internal/related`) benutzen sie,
// der Chip „Verknüpft" im Browser ebenfalls.
//
// VERTEILUNG: kanonisch hier in customers/client/, byte-identische Kopien unter <app>/lib/ und
// als Browser-Fassung unter shared/ (window.stackObjectRef). Geprüft von
// scripts/test/object-ref-copies.test.js. Nie eine Kopie einzeln ändern — hier ändern, kopieren.
//
// Sicherheit: eine Referenz ist eine Zeichenkette aus fremder Hand (Browser, andere App). Sie wird
// nur über parseRef() gelesen, nie als Pfad, SQL oder HTML verwendet. Die Kennung ist je Typ auf
// Ziffern, g/r-Geräteschlüssel, uuid oder ein kurzes Token beschränkt.
//
// Kein Hostname im Code (Bauregel 1): deepLinkFor() bekommt die Domain aus der Umgebung des Aufrufers.
// Nur Sprachmittel, keine Abhängigkeit — die Datei muss im nackten Node und im Browser laden.
(function (factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window === "object" && window && !window.stackObjectRef) window.stackObjectRef = api;
})(function () {
  "use strict";

  // Das Grundmuster der Spec. Alles Weitere (bekannte App, bekannter Typ, Form der Kennung) prüft
  // parseRef() zusätzlich.
  const REF_RE = /^emha:[a-z-]{2,20}:[a-z_]{2,30}:[A-Za-z0-9_-]{1,64}$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const NUM_RE = /^[1-9][0-9]{0,15}$/;
  const DEVICE_RE = /^[gr][1-9][0-9]{0,15}$/i;
  const TOKEN_RE = /^[A-Za-z0-9_-]{1,64}$/;
  // Domain aus der Umgebung (DOMAIN): Hostname mit optionalem Port, nichts, was die URL umbauen könnte.
  const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/i;

  // Kennungen je Typ: normalisieren oder null (ungültig).
  const ID = {
    num: (v) => (NUM_RE.test(v) ? v : null),
    uuid: (v) => (UUID_RE.test(v) ? v.toLowerCase() : null),
    token: (v) => (TOKEN_RE.test(v) ? v : null),
    // Zwei Gerätetabellen in doku: general_devices (g<id>) und Schrankgeräte (r<id>). Eine nackte
    // Zahl stammt von alten Etiketten und gilt als g<id> (doku/public/deep-link.js normalizeDeviceKey).
    device: (v) => (DEVICE_RE.test(v) ? v.toLowerCase() : NUM_RE.test(v) ? `g${v}` : null),
  };

  // Typtabelle je App. Der Kunde gehört dem Kundenstamm (customers): seine zentrale Kennung IST die
  // eine Identität, auf die alle Apps zeigen. labels hat nichts Eigenes (es druckt Objekte anderer
  // Apps), pass hat keinen Tresor (Zugangsdaten liegen in doku, docs/module/pass.md).
  const TYPES = {
    customers: { customer: "uuid" },
    doku: { device: "device", location: "num", credential: "num" },
    tickets: { ticket: "num", contract: "num", quote: "num", project: "num" },
    know: { entry: "num" },
    runbooks: { runbook: "num", run: "num" },
    share: { share: "token" },
    status: { monitor: "num" },
    portal: { contact: "uuid" },
    labels: {},
  };

  function typesOf(app) {
    return Object.prototype.hasOwnProperty.call(TYPES, app) ? Object.keys(TYPES[app]) : [];
  }

  function normalizeId(app, type, rawId) {
    const table = Object.prototype.hasOwnProperty.call(TYPES, app) ? TYPES[app] : null;
    if (!table || !Object.prototype.hasOwnProperty.call(table, type)) return null;
    return ID[table[type]](String(rawId));
  }

  // "emha:<app>:<typ>:<id>" -> { app, type, id, ref } oder null. Streng: keine Leerzeichen, keine
  // Großschreibung im Präfix, keine unbekannte App, kein unbekannter Typ, keine falsch geformte
  // Kennung. `ref` ist die normalisierte Schreibweise (g-Präfix, uuid klein).
  function parseRef(value) {
    if (typeof value !== "string" || value.length > 128 || !REF_RE.test(value)) return null;
    const parts = value.split(":");
    const app = parts[1];
    const type = parts[2];
    const id = normalizeId(app, type, parts[3]);
    if (!id) return null;
    return { app, type, id, ref: `emha:${app}:${type}:${id}` };
  }

  // { app, type, id } -> "emha:…" oder null. Null statt Ausnahme: im Browser baut eine Ansicht die
  // Referenz aus geladenen Daten — fehlt etwas, entfällt der Chip, die Seite bricht nicht.
  function formatRef(obj) {
    if (!obj || typeof obj !== "object") return null;
    const app = String(obj.app || "");
    const type = String(obj.type || "");
    if (obj.id == null) return null;
    const id = normalizeId(app, type, obj.id);
    if (!id) return null;
    const ref = `emha:${app}:${type}:${id}`;
    return REF_RE.test(ref) ? ref : null;
  }

  function asParsed(ref) {
    if (typeof ref === "string") return parseRef(ref);
    if (ref && typeof ref === "object") return parseRef(formatRef(ref) || "");
    return null;
  }

  // Deep-Link je Objekt, nach dem Schema, das die Ziel-App selbst schon baut (Inventar 11 und die
  // vorhandenen Console-Routen): doku `?customer=…&device=…#/geraet`, tickets `#/tickets/<id>?customer=`,
  // status `#/monitors?monitor=<id>&customer=` usw. Mit Kunde, wenn er bekannt ist — die Shell folgt
  // ihm dann (stackShell.followCustomer in der Ziel-App), sie setzt ihn nicht ungefragt.
  // Rückgabe null, wenn es kein sinnvolles Ziel gibt (kein Knopf ins Leere).
  function deepLinkFor(ref, opts) {
    const o = opts || {};
    const p = asParsed(ref);
    const domain = typeof o.domain === "string" ? o.domain.trim() : "";
    if (!p || !DOMAIN_RE.test(domain)) return null;
    const customer = typeof o.customer === "string" && UUID_RE.test(o.customer) ? o.customer.toLowerCase() : null;
    const c = customer ? encodeURIComponent(customer) : "";
    const base = (slug) => `https://${slug}.${domain}`;
    const inHash = (path) => `${path}${customer ? `${path.includes("?") ? "&" : "?"}customer=${c}` : ""}`;
    const id = encodeURIComponent(p.id);
    switch (`${p.app}:${p.type}`) {
      case "customers:customer":
        return `${base("customers")}/?customer=${id}#/kunden/${id}`;
      case "portal:contact":
        // Kontakte pflegt die Kundenakte; ohne Kunden gibt es keine Seite, die genau ihn zeigt.
        return customer ? `${base("customers")}/?customer=${c}#/kunden/${c}` : null;
      case "doku:device":
        return `${base("doku")}/?${customer ? `customer=${c}&` : ""}device=${id}#/geraet`;
      case "doku:location":
        return `${base("doku")}/${customer ? `?customer=${c}` : ""}#/kunde`;
      case "doku:credential":
        return `${base("doku")}/${customer ? `?customer=${c}` : ""}#/zugangsdaten`;
      case "tickets:ticket":
        return `${base("tickets")}/#${inHash(`/tickets/${id}`)}`;
      case "tickets:quote":
        return `${base("tickets")}/#${inHash(`/angebote/${id}`)}`;
      case "tickets:project":
        return `${base("tickets")}/#${inHash(`/projekte/${id}`)}`;
      case "tickets:contract":
        return `${base("tickets")}/#${inHash("/contracts")}`;
      case "know:entry":
        return `${base("know")}/?entry=${id}${customer ? `&customer=${c}` : ""}`;
      case "runbooks:run":
        return `${base("runbooks")}/#${inHash(`/runs/${id}`)}`;
      case "runbooks:runbook":
        return `${base("runbooks")}/#${inHash(`/templates/${id}`)}`;
      case "share:share":
        // share zeigt bewusst keinen Kundenkontext (data-shell-customer="off").
        return `${base("share")}/?share=${id}`;
      case "status:monitor":
        return `${base("status")}/#${inHash(`/monitors?monitor=${id}`)}`;
      default:
        return null;
    }
  }

  // Freitext aus fremder Hand: Steuerzeichen und Zeilenumbrüche zu Leerzeichen, gekürzt.
  function cleanText(value, max) {
    if (typeof value !== "string") return null;
    // eslint-disable-next-line no-control-regex
    const s = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    return s || null;
  }

  // Die Abfrage einer Modul-Route `GET /api/internal/related?ref=…&customer=…&label=…` als eigener,
  // ablehnender Schritt (Bauregel 16): `ref` Pflicht und gültig, `customer` nur als uuid (Anzeige-
  // und Eingrenzungskontext, nie Autorisierung), `label` ein kurzer Anzeigename (z. B. der
  // Gerätename für den Namensabgleich in know).
  function parseRelatedQuery(query) {
    const q = query || {};
    const ref = parseRef(q.ref);
    if (!ref) return { ok: false, error: "Ungültige Referenz" };
    let customer = null;
    if (q.customer !== undefined && q.customer !== "") {
      if (typeof q.customer !== "string" || !UUID_RE.test(q.customer)) return { ok: false, error: "Ungültiger Kunde" };
      customer = q.customer.toLowerCase();
    }
    const label = q.label === undefined ? null : cleanText(q.label, 80);
    return { ok: true, ref, customer, label };
  }

  // „1 Ticket", „3 offene Tickets" — die Zusammenfassung im Chip.
  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  return {
    REF_RE, UUID_RE, TYPES,
    typesOf, parseRef, formatRef, deepLinkFor, parseRelatedQuery, plural, cleanText,
  };
});
