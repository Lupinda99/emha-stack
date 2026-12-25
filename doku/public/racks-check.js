// racks-check.js — Schrank vor Ort prüfen (2026-12-24), Rechenteil ohne DOM: was steht in der Doku an einem Anschluss, wie weit
// ist die Prüfung je Gerät, welche Abweichungen sind offen. Der Server (rack-check-routes.js) zählt mit denselben Funktionen,
// gezeichnet wird in racks-check-ui.js.
//
// Ergebnisse: { "<port_id>": { r: 'ok' | 'abw', note, by, at } }; was fehlt, ist noch nicht geprüft.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;
  const CABLES = NODE ? require("./racks-cables.js") : root.dokuRackCables;

  const MAX_NOTE = 300;
  // Abstände, die die Auswahl „Nächste Prüfung“ anbietet (Monate); der Server nimmt jede ganze Zahl von 1 bis 60.
  const INTERVAL_CHOICES = [3, 6, 12, 24];

  // Zählung über die Anschlüsse, die es (noch) gibt.
  function countResults(results, portIds) {
    const r = results || {};
    const n = { total: 0, ok: 0, issues: 0, done: 0 };
    for (const id of portIds) {
      n.total++;
      const hit = r[id];
      if (!hit) continue;
      n.done++;
      if (hit.r === "abw") n.issues++;
      else n.ok++;
    }
    return n;
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // „36 stimmen, 2 Abweichungen, 12 nicht geprüft“
  // carried = Abweichungen aus der vorigen Prüfung, die diesmal niemand angesehen hat.
  function countText(n, carried = 0) {
    if (!n.total && !carried) return "keine Anschlüsse eingetragen";
    const open = n.total - n.done;
    return [`${plural(n.ok, "Anschluss stimmt", "Anschlüsse stimmen")}`, n.issues ? plural(n.issues, "Abweichung", "Abweichungen") : `keine ${carried ? "neue " : ""}Abweichung`, carried ? `${carried} von früher noch offen` : "", open ? `${open} nicht geprüft` : ""].filter(Boolean).join(", ");
  }

  // Was laut Doku an einem Anschluss ist: { main: „→ PF1/7“ oder „frei“ bzw. „frei, reserviert: Kamera“, more: „Blau · 1 m ·
  // VLAN 10 · Dose 2.14, Büro“ }. Zuerst, was man am Schrank sieht (Farbe, Länge).
  function expectedParts(g, portId) {
    const hit = g.ports.get(portId);
    if (!hit) return { main: "", more: "" };
    const known = g.connByPort.get(portId);
    const c = P.isPlanned(known) ? null : known; // ein geplantes Kabel steckt noch nicht
    const rear = P.rearOf(g, portId);
    const mark = P.markText(hit.port);
    const label = String(hit.port.label || "").trim();
    const own = label && label !== M.modelPortName(hit.port, hit.device) ? `„${label}“` : "";
    const extra = [own, rear ? `hinten ${rear.text}` : ""];
    const join = (list) => list.filter(Boolean).join(" · ");
    if (!c) return { main: mark ? `frei, ${mark}` : "frei", more: join([known ? "Kabel nur geplant" : "", ...extra]) };
    const other = c.port_a_id === portId ? c.port_b_id : c.port_a_id;
    const peer = g.ports.get(other);
    const rack = peer && peer.device.rack_id !== hit.device.rack_id ? (g.racks.get(peer.device.rack_id) || {}).name : "";
    return { main: `→ ${P.hopPortText(g, other)}${rack ? ` (${rack})` : ""}`, more: join([c.cable_no ? `Nr. ${c.cable_no}` : "", P.colorLabel(c.cable_color), CABLES.lengthText(c.length_cm), CABLES.vlanText(c), ...extra, mark]) };
  }
  // Dasselbe in einer Zeile.
  const expected = (g, portId) => Object.values(expectedParts(g, portId)).filter(Boolean).join(" · ");

  // Ob laut Doku ein Kabel steckt (ein geplantes noch nicht).
  const plugged = (g, portId) => g.connByPort.has(portId) && !P.isPlanned(g.connByPort.get(portId));

  // Geräte eines Schranks in der Reihenfolge der Handy-Liste (racks-patch-mobile.js deviceRows) mit ihrem Stand, ohne die geplanten.
  function deviceProgress(g, rows, results) {
    return rows.filter((row) => !row.planned).map((row) => ({ ...row, ...countResults(results, g.devices.get(row.id).ports.map((p) => p.id)) }));
  }

  // Anschlüsse eines Geräts: { id, name, display, power, expect, busy, result }.
  function portRows(g, deviceId, results) {
    const d = g.devices.get(deviceId);
    if (!d) return [];
    return [...d.ports].sort((a, b) => a.port_number - b.port_number).map((p) => ({
      id: p.id, name: M.portShort(p, d), display: M.portDisplay(p, d), power: p.kind === "power", expect: expectedParts(g, p.id), busy: plugged(g, p.id), result: (results || {})[p.id] || null,
    }));
  }

  // Offene Abweichungen, nach Gerät und Anschluss; ein Anschluss, den es nicht mehr gibt, bleibt mit seiner Notiz stehen.
  function issues(g, results) {
    return Object.entries(results || {}).filter(([, x]) => x.r === "abw").map(([id, x]) => {
      const hit = g.ports.get(Number(id));
      return {
        portId: Number(id), note: x.note || "", by: x.by, at: x.at, gone: !hit,
        device: hit ? hit.device.name : x.name || "", port: hit ? M.portDisplay(hit.port, hit.device) : x.name ? "" : "Anschluss", nr: hit ? hit.port.port_number : 0, expect: hit ? expected(g, Number(id)) : "",
      };
    }).sort((a, b) => a.gone - b.gone || a.device.localeCompare(b.device, "de", { numeric: true }) || a.nr - b.nr);
  }

  // Abstand der Prüfung vor Ort in Worten: für den Verlauf, die Auswahl und den Satz am Schrank.
  const intervalText = (months) => (!months ? "ohne Erinnerung" : months === 1 ? "jeden Monat" : `alle ${months} Monate`);
  // „2027-03-05“ → „5.3.2027“, wie toLocaleDateString in derselben Zeile.
  const germanDay = (iso) => String(iso || "").replace(/^(\d{4})-0?(\d+)-0?(\d+).*$/, "$3.$2.$1");

  // Termin der nächsten Prüfung, wie ihn GET /api/racks/:id liefert ({ due, days_left, never }): überfällig oder noch Zeit, mit dem
  // Satz dazu. Überfällig steht mit Ausrufezeichen und Wort da, nie nur als Farbe.
  function dueStatus(due) {
    if (!due || !due.due) return null;
    const left = due.days_left;
    if (Number.isInteger(left) && left <= 0) {
      return { overdue: true, text: left === 0 ? "Prüfung vor Ort heute fällig" : `Prüfung vor Ort fällig seit ${-left} ${left === -1 ? "Tag" : "Tagen"}`, day: germanDay(due.due) };
    }
    return { overdue: false, text: `nächste Prüfung ${germanDay(due.due)}`, day: germanDay(due.due) };
  }

  // Häufige Antworten auf „Was ist anders?“, je nachdem, was die Doku sagt (planned: dort ist ein Kabel nur geplant).
  const suggestions = (busy, planned = false) => (planned ? ["Das geplante Kabel steckt schon", "Hier steckt ein anderes Kabel", "Anschluss ist beschädigt"] : busy ? ["Hier steckt kein Kabel", "Kabel geht woanders hin", "Andere Farbe oder Länge"] : ["Hier steckt ein Kabel", "Anschluss ist beschädigt", "Beschriftung fehlt"]);

  const api = { MAX_NOTE, INTERVAL_CHOICES, intervalText, germanDay, dueStatus, countResults, countText, expected, plugged, deviceProgress, portRows, issues, suggestions };
  if (NODE) module.exports = api;
  else root.dokuRackCheck = api;
})(typeof window !== "undefined" ? window : globalThis);
