// racks-plan.js — Planliste (2026-12-25), Rechenteil ohne DOM: was in einem Schrank (oder allen des Kunden) geplant ist, was davon schon
// abgehakt wurde, und welche Patchkabel man dafür mitnimmt. Oberfläche racks-plan-ui.js, gespeichert über rack-plan-routes.js.
//
// Geplant = devices.planned bzw. connections.planned. Abgehaktes bleibt DONE_DAYS Tage in der Liste stehen: so sieht man den Fortschritt
// und kann einen falschen Haken wieder wegnehmen.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const C = NODE ? require("./racks-cables.js") : root.dokuRackCables;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  const DONE_DAYS = 14;
  const listed = (x, now) => P.isPlanned(x) || (!!x.plan_done_at && now - new Date(x.plan_done_at).getTime() < DONE_DAYS * 86400000);
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // Wieder geplant (Haken am Gerät weg): der alte Haken bleibt in der Datenbank stehen, zählt hier aber nicht.
  const state = (x) => (P.isPlanned(x) ? { done: false, at: null, by: "" } : { done: true, at: x.plan_done_at || null, by: x.plan_done_by || "" });

  function placeText(g, d) {
    const shelf = d.shelf_id && g.devices.get(d.shelf_id);
    if (shelf) return `auf „${shelf.name}“`;
    return `HE ${d.height_u > 1 ? `${d.position_u}–${d.position_u + d.height_u - 1}` : d.position_u}${M.sideOf(d) === "rear" ? ", hinten" : ""}`;
  }

  // rackIds = Schränke, um die es geht (ein Kabel zählt, sobald eines seiner Enden darin steckt); null = alle des Kunden.
  // Rückgabe { devices, cables, material, open: { devices, cables }, done }, sortiert nach Schrank, HE und Anschluss.
  function planOf(g, rackIds, now = Date.now()) {
    const wanted = rackIds && new Set(rackIds);
    const here = (d) => !!d && !d.outside && (!wanted || wanted.has(d.rack_id));
    const rackName = (d) => (d && g.racks.get(d.rack_id)?.name) || "";
    const place = (d, p) => [rackName(d), d.position_u || 0, M.sideOf(d) === "rear" ? 1 : 0, d.shelf_id ? 1 : 0, d.id, p ? p.port_number : 0];
    const cmp = (a, b) => {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return typeof a[i] === "string" ? a[i].localeCompare(b[i], "de", { numeric: true }) : a[i] - b[i];
      return 0;
    };
    const devices = [...g.devices.values()].filter((d) => here(d) && listed(d, now)).sort((a, b) => cmp(place(a), place(b)))
      .map((d) => ({ id: d.id, name: d.name, type: d.type, rackId: d.rack_id, rack: rackName(d), place: placeText(g, d), note: d.plan_note || "", ...state(d) }));
    const cables = [...g.conns.values()].filter((c) => listed(c, now))
      .map((c) => {
        const ends = [c.port_a_id, c.port_b_id].map((id) => ({ id, hit: g.ports.get(id) })).filter((e) => e.hit);
        // Leserichtung wie in der Kabelübersicht: Patchfeld zuerst, sonst was weiter oben sitzt; ein Gerät außerhalb steht hinten.
        ends.sort((x, y) => !!x.hit.device.outside - !!y.hit.device.outside || (x.hit.device.type !== "patchpanel") - (y.hit.device.type !== "patchpanel") || cmp(place(x.hit.device, x.hit.port), place(y.hit.device, y.hit.port)));
        return { c, ends };
      })
      .filter(({ ends }) => ends.length && ends.some((e) => here(e.hit.device)))
      .sort((x, y) => cmp(place(x.ends[0].hit.device, x.ends[0].hit.port), place(y.ends[0].hit.device, y.ends[0].hit.port)))
      .map(({ c, ends }) => {
        const [from, to] = ends;
        const racks = new Set(ends.map((e) => rackName(e.hit.device)).filter(Boolean));
        const text = (e) => (e ? `${P.portText(g, e.id)}${racks.size > 1 && rackName(e.hit.device) ? ` (${rackName(e.hit.device)})` : ""}` : "");
        const purpose = M.effectivePurpose(c);
        const power = from.hit.port.kind === "power";
        return {
          id: c.id, no: c.cable_no || "", portId: from.id, rackId: from.hit.device.rack_id, rack: rackName(from.hit.device), from: text(from), to: text(to),
          kind: c.cable_type || (power ? "Stromkabel" : ""), lengthCm: Number.isInteger(c.length_cm) ? c.length_cm : null, length: C.lengthText(c.length_cm),
          color: c.cable_color ? P.colorLabel(c.cable_color) : "", purpose: purpose === "daten" ? "" : M.PURPOSE_LABELS[purpose], vlan: C.vlanText(c), note: c.note || "", ...state(c),
        };
      });
    return {
      devices, cables, material: materialOf(cables.filter((c) => !c.done)),
      open: { devices: devices.filter((d) => !d.done).length, cables: cables.filter((c) => !c.done).length },
      done: devices.filter((d) => d.done).length + cables.filter((c) => c.done).length,
    };
  }

  // Patchkabel zum Mitnehmen: gleiche Art, Länge und Farbe zusammengezählt, kurze zuerst; ohne Länge am Ende.
  function materialOf(cables) {
    const rows = new Map();
    for (const c of cables) {
      const key = [c.kind, c.lengthCm, c.color].join("|");
      if (!rows.has(key)) rows.set(key, { kind: c.kind, lengthCm: c.lengthCm, length: c.length, color: c.color, count: 0 });
      rows.get(key).count++;
    }
    return [...rows.values()].sort((a, b) => a.kind.localeCompare(b.kind, "de") || (a.lengthCm ?? Infinity) - (b.lengthCm ?? Infinity) || a.color.localeCompare(b.color, "de"));
  }

  // „2 Geräte und 5 Kabel“; leer, wenn beides null ist.
  const itemsText = ({ devices, cables }, and = " und ") => [devices ? count(devices, "Gerät", "Geräte") : "", cables ? `${cables} Kabel` : ""].filter(Boolean).join(and);

  // Was mit diesem Gerät als geplant gälte: was an ihm steckt und, bei einem Fachboden, was darauf steht und dort steckt.
  function boundTo(g, device) {
    const on = [...g.devices.values()].filter((d) => d.shelf_id === device.id);
    const ids = new Set([device.id, ...on.map((d) => d.id)]);
    const at = (portId) => ids.has(g.ports.get(portId)?.device.id);
    return { devices: on.filter((d) => !P.isPlanned(d)).length, cables: [...g.conns.values()].filter((c) => !P.isPlanned(c) && (at(c.port_a_id) || at(c.port_b_id))).length };
  }

  // Dasselbe als Satz am Schalter „Nur planen“, bevor man ihn umlegt; leer, wenn nichts mitgeht.
  function boundText({ devices, cables }) {
    const own = devices ? ["ein Kabel", `${cables} Kabel`] : ["sein Kabel", `seine ${cables} Kabel`];
    const what = [devices ? count(devices, "Gerät darauf", "Geräte darauf") : "", cables ? own[cables === 1 ? 0 : 1] : ""].filter(Boolean).join(" und ");
    return what && `So lange ${devices + cables === 1 ? "gilt" : "gelten"} auch ${what} als geplant.`;
  }

  // Was ein Haken außer dem Angetippten noch geändert hat, als Satz; leer, wenn nichts. changed = Antwort des Servers, own = { devices, cables }
  // (Kennungen des Angetippten).
  function alsoText(g, changed, own, done) {
    const names = changed.devices.filter((d) => !own.devices.includes(d.id)).map((d) => `„${g.devices.get(d.id)?.name || "Gerät"}“`);
    const n = changed.cables.filter((c) => !own.cables.includes(c.id)).length;
    const cables = !n ? "" : n === 1 ? "ein Kabel" : `${n} Kabel`;
    if (!names.length && !n) return "";
    if (!done) return `Damit ${names.length + n === 1 ? "gilt" : "gelten"} auch ${[names.join(", "), cables].filter(Boolean).join(" und ")} wieder als geplant.`;
    if (!names.length) return `Damit ${n === 1 ? "steckt" : "stecken"} auch ${cables} wieder.`;
    return `Damit ${names.length === 1 ? "ist" : "sind"} auch ${names.join(", ")} eingebaut${n ? `, ${cables} ${n === 1 ? "steckt" : "stecken"} wieder` : ""}.`;
  }

  // Wo etwas laut dieser Zeile hingehört. Beim Abhaken geht mit, was die Liste zeigte: ist es inzwischen umgeplant, gilt der Haken nicht für den
  // neuen Platz (rack-plan-routes.js). Führt ein Kabel aus dem Schrank, zählt das Gerät dort (P.buildGraph gibt ihm eine gedachte Kennung).
  const seatOf = (x) => (x.port_a_id === undefined ? `d${x.id}:${x.rack_id}/${x.position_u}/${x.shelf_id || ""}`
    : `c${x.id}:${x.port_a_id}/${P.isOutside(x) ? `${x.end_device_id || x.end_name}, ${x.end_room}` : x.port_b_id}`);

  // Offenes der Schränke, schnell gezählt (Kopf der Schrankansicht).
  function openOf(g, rackIds) {
    const wanted = new Set(rackIds);
    const here = (id) => wanted.has(g.ports.get(id)?.device.rack_id);
    return {
      devices: [...g.devices.values()].filter((d) => P.isPlanned(d) && wanted.has(d.rack_id)).length,
      cables: [...g.conns.values()].filter((c) => P.isPlanned(c) && (here(c.port_a_id) || here(c.port_b_id))).length,
    };
  }

  function planCsv(plan) {
    const day = (x) => (x.done ? `erledigt ${new Date(x.at).toLocaleDateString("de-DE")}` : "offen");
    return P.csvText([
      ["Art", "Nummer", "Schrank", "Gerät bzw. von", "Platz bzw. nach", "Kabelart", "Länge", "Farbe", "Zweck", "VLAN", "Für wann / Notiz", "Stand"],
      ...plan.devices.map((d) => ["Gerät", "", d.rack, d.name, d.place, "", "", "", "", "", d.note, day(d)]),
      ...plan.cables.map((c) => ["Kabel", c.no, c.rack, c.from, c.to, c.kind, c.length, c.color, c.purpose || "Daten", c.vlan, c.note, day(c)]),
    ]);
  }

  const api = { DONE_DAYS, planOf, materialOf, itemsText, boundTo, boundText, alsoText, seatOf, openOf, planCsv };
  if (NODE) module.exports = api;
  else root.dokuRackPlan = api;
})(typeof window !== "undefined" ? window : globalThis);
