// racks-portstatus.js — Abgleich mit dem Switch (2026-12-24), Rechenteil ohne DOM: was der Agent per SNMP über die Anschlüsse
// eines Switches meldet, gegen die Kabel in der Doku. „Hier frei, am Switch aktiv“ heißt: da steckt etwas, das niemand
// eingetragen hat. Umgekehrt ist „eingetragen, gerade ohne Verbindung“ nur ein Hinweis – abends sind viele Rechner aus.
//
// Der Agent kennt nur Namen (ifDescr), und jeder Hersteller schreibt sie anders: „GigabitEthernet1/0/7“, „7“, „ether7“,
// „Slot: 0 Port: 7 Gigabit - Level“ … Aus ihnen wird die Portnummer am Gerät; was kein Anschluss ist (VLAN, Trunk, CPU),
// fällt weg. Lässt sich nichts sicher zuordnen (Stapel aus mehreren Geräten), sagt das Ergebnis das, statt zu raten.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  // Keine Buchse am Gerät: VLANs, gebündelte und interne Schnittstellen.
  const LOGICAL = /vlan|loopback|^lo\d*$|null|port-?\s?channel|^po\d|^trk|\btrunk|\blag\b|^lag|link aggregate|\bbond|^br(idge|-|\d)|\bcpu\b|management|^mgmt|^oobm|stack|tunnel|^sup|console|virtual|^vif|^irb|^lt-|^cpp/i;
  const FAST = /ten-?gig|^te\d|^xe-|sfp|fiber|fibre|^tw(e|enty)|25g|^fo(r|ty)|^hu(ndred)?|10g/i;

  // „GigabitEthernet1/0/7“ → { group: "gigabitethernet1/0/", nr: 7 }; null, wenn keine Zahl darin steckt.
  function parseName(name) {
    const s = String(name || "").trim();
    const slot = /^(.*?)\bport\s*[:#]?\s*(\d+)\b/i.exec(s);
    if (slot) return { group: slot[1].trim().toLowerCase(), nr: Number(slot[2]) };
    const m = /^(.*?)(\d+)\s*(?:[-–(].*|gigabit.*|ethernet.*)?$/i.exec(s);
    return m ? { group: m[1].trim().toLowerCase(), nr: Number(m[2]) } : null;
  }

  // Schnittstellen den Anschlüssen eines Geräts zuordnen: { map: Map Portnummer → { up, enabled, name }, problem: '' | Text }.
  function mapInterfaces(device, interfaces) {
    const none = (problem) => ({ map: new Map(), problem });
    const real = (interfaces || []).filter((i) => i && i.name && !LOGICAL.test(i.name)).map((i) => ({ ...i, at: parseName(i.name) }));
    if (!real.length) return none("Der Switch meldet keine Anschlüsse.");
    const rj45 = device.port_count || 0;
    const sfp = device.sfp_port_count || 0;
    const entry = (i) => ({ up: !!i.operUp, enabled: !!i.adminUp, name: i.name });
    const groups = new Map();
    for (const i of real) if (i.at) groups.set(i.at.group, [...(groups.get(i.at.group) || []), i]);
    const sorted = [...groups.values()].map((list) => list.sort((a, b) => a.at.nr - b.at.nr)).sort((a, b) => b.length - a.length);

    // Alle heißen gleich oder tragen keine Zahl: nur wenn es genau so viele sind wie Anschlüsse, zählt die Reihenfolge.
    const numbered = sorted.reduce((n, g) => n + g.length, 0);
    const distinct = new Set(sorted.flatMap((g) => g.map((i) => `${i.at.group}|${i.at.nr}`))).size;
    if (numbered < real.length / 2 || distinct < numbered / 2) {
      if (real.length !== rj45 + sfp) return none("Die Namen der Anschlüsse am Switch lassen sich nicht zuordnen.");
      return { map: new Map(real.map((i, n) => [n + 1, entry(i)])), problem: "" };
    }
    // Zwei gleich große Gruppen, die sich nur in der ersten Zahl unterscheiden (1/0/…, 2/0/…): ein Stapel, die Doku kennt nur eines
    // seiner Geräte.
    const unit = (list) => list[0].at.group.replace(/\d+/, "#");
    if (sorted.length > 1 && sorted[1].length >= 8 && unit(sorted[0]) === unit(sorted[1]) && /\d/.test(sorted[0][0].at.group)) {
      return none("Der Switch meldet einen Stapel aus mehreren Geräten – welches davon in diesem Schrank steckt, ist nicht zu erkennen.");
    }
    const map = new Map();
    const [main, ...rest] = sorted;
    // Manche zählen ab 0 (Juniper): am Gerät steht dann trotzdem 1 … n in der Doku.
    const shift = (list) => (list[0].at.nr === 0 ? 1 : 0);
    for (const i of main) {
      const nr = i.at.nr + shift(main);
      if (nr >= 1 && nr <= rj45 + sfp) map.set(nr, entry(i));
    }
    // Eigene Gruppe der schnellen Anschlüsse (Te1/1/1 …): der Reihe nach auf SFP.
    for (const list of rest) {
      if (!FAST.test(list[0].name) && list.length !== sfp) continue;
      list.forEach((i, n) => {
        const nr = rj45 + n + 1;
        if (n < sfp && !map.has(nr)) map.set(nr, entry(i));
      });
    }
    return map.size ? { map, problem: "" } : none("Die Nummern am Switch passen nicht zu den Anschlüssen in der Doku.");
  }

  // Vergleich eines Geräts mit dem gemeldeten Stand. Rückgabe { deviceId, name, at, problem, open: [am Switch aktiv, hier frei],
  // planned: [am Switch aktiv, hier erst geplant], idle: [eingetragen, ohne Verbindung], off: [eingetragen, am Switch abgeschaltet], same,
  // known } – Einträge { portId, name, mark }.
  function compare(g, deviceId, status) {
    const d = g.devices.get(deviceId);
    if (!d) return null;
    const out = { deviceId, name: d.name, at: status.collected_at, problem: "", open: [], planned: [], idle: [], off: [], same: 0, known: 0 };
    if (!status.ok) return { ...out, problem: "Der Switch hat zuletzt nicht geantwortet." };
    const { map, problem } = mapInterfaces(d, status.interfaces);
    if (problem) return { ...out, problem };
    for (const p of [...d.ports].sort((a, b) => a.port_number - b.port_number)) {
      const s = p.kind === "power" ? null : map.get(p.port_number);
      if (!s) continue;
      out.known++;
      const conn = g.connByPort.get(p.id);
      const cable = !!conn && !P.isPlanned(conn);
      const row = { portId: p.id, name: M.portShort(p, d), mark: P.markOf(p) };
      if (s.up && !cable) out[conn ? "planned" : "open"].push(row);
      else if (cable && !s.enabled) out.off.push(row);
      else if (cable && !s.up) out.idle.push(row);
      else out.same++;
    }
    return out;
  }

  // Stand eines einzelnen Anschlusses als Wort; leer, wenn der Switch dazu nichts meldet.
  function portWord(g, portId, statuses) {
    const hit = g.ports.get(portId);
    const status = hit && (statuses || []).find((s) => s.device_id === hit.device.id && s.ok);
    if (!status || hit.port.kind === "power") return "";
    const s = mapInterfaces(hit.device, status.interfaces).map.get(hit.port.port_number);
    return !s ? "" : s.up ? "aktiv" : s.enabled ? "ohne Verbindung" : "abgeschaltet";
  }

  const api = { parseName, mapInterfaces, compare, portWord };
  if (NODE) module.exports = api;
  else root.dokuRackPortStatus = api;
})(typeof window !== "undefined" ? window : globalThis);
