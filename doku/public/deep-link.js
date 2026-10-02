// deep-link.js — die reine Auswertung der Deep-Link-Konvention der Ops-Console
// (`?customer=<zentrale uuid>`, Vertrag Punkt 4 / Architektur Z5).
//
// Eigene Datei und nicht ein Block in app.js, damit der Parser prüfbar ist: app.js ist ein
// 7500-Zeilen-Browser-Bundle, das beim Laden sofort ans DOM geht und deshalb in `node --test`
// nicht ladbar wäre. Hier steht nur Logik ohne DOM, ohne fetch, ohne Zustand — deep-link.test.js
// lädt sie unverändert, der Browser bekommt sie über `window.dokuDeepLink`.
//
// Warum überhaupt zwei ID-Welten: doku arbeitet intern mit einer lokalen, numerischen Kunden-ID
// (sie steckt in Fremdschlüsseln, Exporten, PDFs und alten Lesezeichen; Architektur Z5 sagt
// ausdrücklich, dass sie bleibt). Die Console kennt nur die zentrale uuid des Kundenstamms. Ein
// Link von dort trägt deshalb die uuid und wird hier auf die lokale Route abgebildet.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuDeepLink = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Hash-Routen ohne Kunden im Pfad. Genau diese Namen bauen `central-customers.js` (Summary,
  // Attention, Suche) in ihre URLs ein — wer hier etwas ergänzt, ergänzt es dort mit.
  const CUSTOMER_CONTEXT_ROUTES = {
    // Reiter „Dokumentation" der Kundenleiste (doku/?customer=…, Hash leer = "/"): direkt zum Kunden
    // statt auf die Übersicht ohne Kunde (Live-Test 2026-09-30, F14).
    "/": (id) => `/kunden/${id}`,
    "/kunde": (id) => `/kunden/${id}`,
    "/geraete": (id) => `/kunden/${id}/geraete`,
    "/dokumente": (id) => `/kunden/${id}/it-doku?tab=dokumente`,
    "/assets": (id) => `/kunden/${id}/it-doku?tab=assets`,
    "/agenten": (id) => `/kunden/${id}/geraete?filter=agent`,
    // Attention „n Geräte nicht abgleichbar (Fernsteuerung)“: die Geräteliste mit genau den betroffenen Geräten.
    "/fernsteuerung": (id) => `/kunden/${id}/geraete?filter=fernsteuerung`,
    // Dieselbe Attention, wenn alle Betroffenen Agenten ohne Geräteeintrag sind (Nachbesserung Welle J): genau diese Zeilen
    // („Agent ohne Gerät“), nicht alle Geräte mit Agent wie /agenten.
    "/ohne-geraet": (id) => `/kunden/${id}/geraete?filter=ohne-geraet`,
    // Einrichtung in der Kundenakte (Paket P13): „Agent-Registrierung" führt auf die Karte
    // Installation (Registrierungs-Profil anlegen) in Kunde › RMM-Einstellungen.
    "/agent-installieren": (id) => `/kunden/${id}/rmm?abschnitt=installation`,
    "/alarme": (id) => `/kunden/${id}/alarme`,
    "/it-doku": (id) => `/kunden/${id}/it-doku`,
    // „Zugangsdaten öffnen" aus dem Kundenchip: die vorhandene Ansicht, nicht eine neue. Die
    // Rechteprüfung bleibt serverseitig — dieser Link öffnet nur einen Reiter.
    "/zugangsdaten": (id) => `/kunden/${id}/it-doku?tab=access-credentials`,
    "/ablauf": (id) => `/datenpflege/fristen?kunde=${id}`,
    // RMM › Abgleich eines Kunden (Kachel „RMM-Abdeckung“ und Attention „Geräte ohne Agent“, Paket P6).
    "/rmm/abgleich": (id) => `/rmm/abgleich?kunde=${id}`,
    // Grundschutz des Kunden (Kachel „Grundschutz“ und Attention „Geräte mit verbotener Software“, Paket G2).
    "/grundschutz": (id) => `/kunden/${id}/rmm?abschnitt=grundschutz`,
    // Ein einzelnes Gerät (Geräteakte, Paket T 2026-09-24) — von labels' "Etiketten drucken"
    // gebaut (central-customers.js buildDevices, `key`), von doku selbst ("Etikett drucken" im
    // Mehr-Menü eines Geräts) und von jeder anderen App, die einen Deep-Link auf ein Gerät baut
    // (status' Monitor-Detail, tickets' Geräteanzeige). `device` ist eine zweite, ZUSAETZLICHE ID
    // neben `customer` (readDeviceParam unten) und trägt seit der Geräteakte den Schlüssel `g<id>`
    // (general_devices) oder `r<id>` (Schrankgerät aus `devices`) — ohne sie öffnet die Route nur
    // die Geräteliste des Kunden, mit ihr die Akte dieses einen Geräts. Eine nackte Zahl (alte
    // Links, z. B. labels vor Paket T) bleibt rückwärtskompatibel: sie gilt als `g<id>`, denn nur
    // general_devices hatte vorher einen eigenen Datensatz-Dialog.
    "/geraet": (id, deviceKey) =>
      // Seit dem Navigations-Umbau: g<id> = Geräteseite, r<id> = Schrankgerät als Zeile der Geräteliste.
      deviceKey ? `/kunden/${id}/geraete/${normalizeDeviceKey(deviceKey).replace(/^g/, "")}` : `/kunden/${id}/geraete`,
  };

  // `g<id>`/`r<id>` bleibt unverändert (klein geschrieben); eine nackte Zahl wird zu `g<id>` (siehe
  // Kommentar an CUSTOMER_CONTEXT_ROUTES["/geraet"] oben).
  function normalizeDeviceKey(value) {
    const v = String(value || "").trim();
    if (/^[gr][1-9][0-9]*$/i.test(v)) return v.toLowerCase();
    if (/^[1-9][0-9]*$/.test(v)) return `g${v}`;
    return v;
  }

  function looksLikeUuid(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ""));
  }

  // Liest `customer` aus beiden Stellen: der echten Query der Seite (`?customer=…#/…` — die Form,
  // die die Console baut) und der Query hinter dem Hash (`#/…?customer=…` — die Form, die ein
  // handgeschriebenes Lesezeichen haben kann). Die echte Query gewinnt.
  function readCustomerParam(search, hashQuery) {
    const fromSearch = new URLSearchParams(search || "").get("customer");
    if (fromSearch) return fromSearch;
    const fromHash = new URLSearchParams(hashQuery || "").get("customer");
    return fromHash || "";
  }

  // Wie readCustomerParam, nur für `device` — die optionale zweite ID der `/geraet`-Route oben.
  function readDeviceParam(search, hashQuery) {
    const fromSearch = new URLSearchParams(search || "").get("device");
    if (fromSearch) return fromSearch;
    const fromHash = new URLSearchParams(hashQuery || "").get("device");
    return fromHash || "";
  }

  // Was mit einem Deep-Link zu tun ist, als reines Ergebnisobjekt:
  //   { kind: "none" }      kein customer-Parameter — normal weiterrouten
  //   { kind: "context" }   uuid da, aber die Route trägt den Kunden schon im Pfad: nur merken
  //   { kind: "resolve" }   uuid + Kontextroute: lokale ID holen, dann `toHash(localId, deviceId)`
  // `kunde=<lokale id>` bleibt unangetastet — es ist kein `customer` und läuft hier nie durch.
  function planDeepLink(hash, search, hashQuery) {
    const raw = readCustomerParam(search, hashQuery);
    if (!raw) return { kind: "none" };
    // Eine reine Zahl ist eine LOKALE ID aus einem alten Link (z. B. tickets' `?customer=12`).
    // Sie darf nicht als zentrale ID aufgelöst werden; sie bedeutet in doku nichts und wird
    // ignoriert, statt auf einen fremden Kunden zu zeigen.
    if (!looksLikeUuid(raw)) return { kind: "none", ignored: raw };
    const route = CUSTOMER_CONTEXT_ROUTES[hash];
    if (!route) return { kind: "context", centralId: raw };
    return { kind: "resolve", centralId: raw, toHash: route, deviceId: readDeviceParam(search, hashQuery) };
  }

  return { CUSTOMER_CONTEXT_ROUTES, looksLikeUuid, readCustomerParam, readDeviceParam, planDeepLink, normalizeDeviceKey };
});
