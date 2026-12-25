// racks-impact.js — Was hängt an einem Gerät? (2026-12-24): fällt es aus (Neustart, Tausch, kein Strom), welche Geräte und
// Dosen sind dann ohne Netz oder ohne Strom, und was läuft über einen zweiten Weg weiter? Reines Modell ohne DOM auf dem
// Patch-Graphen (racks-patch.js buildGraph); die Oberfläche steht in racks-impact-ui.js.
//
// Strom: Eine USV versorgt Steckdosenleisten, eine Leiste die Geräte daran; am Eingang einer USV kommt der Strom herein. Wer alle
// seine Quellen verliert, ist aus – und reißt mit, was an ihm hängt. Hat ein Gerät noch eine Quelle, läuft es weiter.
// Netz: Patchfelder leiten nur durch. „Ohne Netz“ ist, wer vorher einen Weg ins Internet hatte und danach keinen mehr. Fällt
// ein Router oder die Firewall aus, bleibt das Netz dahinter stehen, nur eben ohne Internet. Ist kein Router verkabelt, gilt
// das am besten verbundene übrige Gerät als Mitte. Kabel für Management, HA und Storage zählen nur für Geräte, die gar kein
// anderes haben: über die Fernwartungskarte läuft kein Server weiter. USB-, Konsolen- und serielle Kabel sind kein Netz.
// Gezählt wird nur, was in der Doku steht und eingebaut ist; Geplantes zählt nicht. Anschlüsse und Stromquellen, die nur als Text
// angegeben sind, stehen eigens dabei.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  const isRouter = (d) => d.type === "firewall" || d.type === "router";
  const isNet = (port) => !port.kind || ["rj45", "sfp", "fiber"].includes(port.kind);
  // Ein Stromeingang heißt so: laut Modell („AC-Eingang“) oder als ganze Beschriftung – „Firewall Eingang“ ist dagegen ein Steckplatz
  // mit einem Gerät daran.
  const INPUT = /^(?:ac|dc|strom|netz|haupt)?[\s.-]*(?:eingang|einspeisung|input)(?:\s*\d+)?$/i;
  const isInput = ({ port, device }) => [M.modelPortName(port, device), port.label].some((t) => INPUT.test(String(t || "").trim()));
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), "de", { numeric: true }) || a.id - b.id;
  const push = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]));

  // ------------------------------------------------------------------ Netz: Verbindungen zwischen aktiven Geräten

  // Kanten { a, b, pa, pb, through } zwischen aktiven Geräten (a/b = Geräte-id, pa/pb = Anschluss) und Enden ohne aktives
  // Gerät { a, pa, outlet | panelPort, through }: eine Dose oder ein Patchfeld-Anschluss, hinter dem nichts eingetragen ist.
  // through = Patchfelder auf dem Weg.
  function network(g) {
    const edges = [];
    const leaves = [];
    const seen = new Set();
    for (const [portId, { port, device }] of g.ports) {
      if (!isNet(port) || device.type === "patchpanel" || !g.connByPort.has(portId)) continue;
      const { hops } = P.tracePath(g, portId);
      const far = hops[0].type === "port" && hops[0].portId === portId ? hops[hops.length - 1] : hops[0];
      const through = new Set(hops.filter((h) => h.type === "port" && P.isPatch(g, h.portId)).map((h) => g.ports.get(h.portId).device.id));
      if (far.type === "outlet") leaves.push({ a: device.id, pa: portId, outlet: far.outlet, panelPort: far.portId, through });
      else if (!isNet(g.ports.get(far.portId).port)) continue;
      else if (P.isPatch(g, far.portId)) leaves.push({ a: device.id, pa: portId, outlet: null, panelPort: far.portId, through });
      else {
        const key = [portId, far.portId].sort((x, y) => x - y).join("-");
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ a: device.id, b: g.ports.get(far.portId).device.id, pa: portId, pb: far.portId, through });
      }
    }
    return { edges, leaves };
  }

  // Wege durch das Netz. `near`: Gerät → [{ to, e }]; `main`: Geräte mit mindestens einem Datenkabel (Daten, Uplink, Sonstiges).
  function pathsOf(g, { edges, leaves }) {
    const near = new Map();
    for (const e of edges) {
      push(near, e.a, { to: e.b, e });
      push(near, e.b, { to: e.a, e });
    }
    const isMain = (portId) => !["management", "ha", "storage"].includes(M.effectivePurpose(g.connByPort.get(portId)));
    const main = new Set([...edges.filter((e) => isMain(e.pa) && isMain(e.pb)).flatMap((e) => [e.a, e.b]), ...leaves.filter((l) => isMain(l.pa)).map((l) => l.a)]);
    const usable = (e, to) => !main.has(to) || (isMain(e.pa) && isMain(e.pb));
    const cut = (e, off) => [...e.through].some((id) => off.has(id));

    // Alles, was von `roots` aus erreichbar ist: Gerät → { from (Nachbar zur Mitte hin), dist (Schritte bis zur Mitte), over (ein
    // kürzester Weg führt durch ein Gerät aus `watch`) }. Geräte aus `off` und Wege durch solche Patchfelder fallen weg.
    const spread = (roots, off, watch = new Set()) => {
      const found = new Map(roots.filter((id) => !off.has(id)).map((id) => [id, { from: null, dist: 0, over: watch.has(id) }]));
      for (let front = [...found.keys()]; front.length; ) {
        const next = new Map();
        for (const id of front) for (const { to, e } of near.get(id) || []) {
          if (found.has(to) || off.has(to) || !usable(e, to) || cut(e, off)) continue;
          const over = found.get(id).over || watch.has(to) || cut(e, watch);
          next.set(to, { from: next.get(to)?.from ?? id, dist: found.get(id).dist + 1, over: over || !!next.get(to)?.over });
        }
        for (const [id, v] of next) found.set(id, v);
        front = [...next.keys()];
      }
      return found;
    };
    // Wie viele Kabel an einem Gerät noch etwas verbinden (Geräte und Dosen).
    const links = (id, off) => (near.get(id) || []).filter(({ to, e }) => !off.has(to) && !cut(e, off) && usable(e, id)).length + leaves.filter((l) => l.a === id && !cut(l, off)).length;
    // Mitte ohne Router: das am besten verbundene Gerät – mit mindestens zwei Kabeln, sonst gibt es keine.
    const centre = (ids, off) => {
      const best = ids.filter((id) => !off.has(id)).map((id) => ({ id, n: links(id, off) })).sort((a, b) => b.n - a.n || a.id - b.id)[0];
      return best && best.n > 1 ? [best.id] : [];
    };
    // Woher das Internet kommt: Router, dazu eine Firewall, vor der kein Router hängt (sonst bekommt sie es von ihm).
    const sources = (ids) => ids.filter((id) => {
      const { type } = g.devices.get(id);
      return type === "router" || (type === "firewall" && !(near.get(id) || []).some(({ to }) => g.devices.get(to).type === "router"));
    });
    // Teile des Netzes, die gar nicht miteinander verbunden sind (zwei Standorte ohne Kabel dazwischen).
    const parts = () => {
      const left = new Set([...near.keys(), ...leaves.map((l) => l.a)]);
      const out = [];
      for (const id of left) {
        const part = new Set([id]);
        for (const x of part) for (const { to } of near.get(x) || []) part.add(to);
        for (const x of part) left.delete(x);
        out.push([...part]);
      }
      return out;
    };
    return { near, spread, links, centre, sources, parts, cut, usable };
  }

  // ------------------------------------------------------------------ Strom: wer versorgt wen

  // Map Gerät → Set der Geräte, die es versorgen. Steckt das Kabel an einem Eingang, ist die Richtung klar. Sonst USV vor Leiste vor
  // Verbraucher; zwischen zwei Leisten zählt, welche näher an einer USV hängt – ohne USV bleibt die Richtung offen (vague).
  function supply(g) {
    const links = [];
    const known = [];
    const vague = [];
    for (const c of g.conns.values()) {
      const a = g.ports.get(c.port_a_id);
      const b = g.ports.get(c.port_b_id);
      if (!a || !b || a.port.kind !== "power" || b.port.kind !== "power" || a.device.id === b.device.id) continue;
      if (isInput(a) !== isInput(b)) known.push(isInput(b) ? [a.device, b.device] : [b.device, a.device]);
      else links.push([a.device, b.device]);
    }
    const count = new Map();
    for (const [a, b] of [...links, ...known]) for (const d of [a, b]) count.set(d.id, (count.get(d.id) || 0) + 1);
    const dataPorts = (d) => (d.port_count || 0) + (d.sfp_port_count || 0);
    const level = (d) => (d.type === "ups" ? 2 : d.power_port_count > 2 || (d.type === "other" && !dataPorts(d) && count.get(d.id) > 1) ? 1 : 0);
    // Abstand zur nächsten USV, nur über USV und Leisten: durch ein Gerät mit zwei Netzteilen kommt kein Strom.
    const far = new Map([...links, ...known].flat().filter((d) => d.type === "ups").map((d) => [d.id, 0]));
    const flows = [...known, ...links, ...links.map(([a, b]) => [b, a])].filter(([x, y]) => level(x) && level(y));
    for (let grew = true; grew; ) {
      grew = false;
      for (const [x, y] of flows) if ((far.get(x.id) ?? Infinity) + 1 < (far.get(y.id) ?? Infinity)) {
        far.set(y.id, far.get(x.id) + 1);
        grew = true;
      }
    }
    const feeds = new Map();
    const feed = (from, to) => (feeds.has(to.id) ? feeds.get(to.id).add(from.id) : feeds.set(to.id, new Set([from.id])));
    known.forEach(([from, to]) => feed(from, to));
    for (const [a, b] of links) {
      const rank = level(a) - level(b) || (level(a) ? (far.get(b.id) ?? Infinity) - (far.get(a.id) ?? Infinity) : 0);
      if (!rank || Number.isNaN(rank)) {
        vague.push([a, b]);
        continue;
      }
      if (rank > 0) feed(a, b);
      else feed(b, a);
    }
    return { feeds, vague };
  }

  // ------------------------------------------------------------------ Ergebnis

  // Was fällt mit `deviceId` aus? Rückgabe {
  //   device, noPower: [Zeile], offline: [Zeile], noInternet: [Zeile], leaves: [{ text, room, panel, note }],
  //   stays: [Zeile] (läuft über einen zweiten Weg oder ein zweites Netzteil weiter), labelled: [Text] (nicht sicher eingetragen;
  //   named = wie viele Geräte dieses als Stromquelle nennen),
  //   inventory: [Inventar-ids der betroffenen Geräte], none (nach der Doku hängt gar nichts daran) }.
  // Zeile = { id, name, type, rackId, rack, via } – via nennt den Anschluss am ausgefallenen Gerät bzw. das Gerät dazwischen.
  function impactOf(all, deviceId) {
    const g = P.installed(all);
    const self = g.devices.get(deviceId);
    if (!self) return null;
    const { edges, leaves } = network(g);
    const { feeds, vague } = supply(g);

    // Strom: aus ist, wer alle Quellen verliert.
    const off = new Set([deviceId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [id, from] of feeds) {
        if (off.has(id) || ![...from].every((f) => off.has(f))) continue;
        off.add(id);
        grew = true;
      }
    }
    const partly = [...feeds].filter(([id, from]) => !off.has(id) && [...from].some((f) => off.has(f)));

    // Netz: jeder Teil für sich, vorher und nachher von seiner Mitte aus.
    const { near, spread, links, centre, sources, parts, cut, usable } = pathsOf(g, { edges, leaves });
    const offline = [];
    const noInternet = [];
    const detour = [];
    const pass = ["switch", "router", "firewall"];
    for (const ids of parts()) {
      if (!ids.some((id) => off.has(id)) && !edges.some((e) => ids.includes(e.a) && cut(e, off))) continue;
      const source = sources(ids);
      const before = spread(source.length ? source : centre(ids, new Set()), new Set(), off);
      const after = spread(source.length ? source.filter((id) => !off.has(id)) : centre(ids, off), off);
      // Ist ein Router dabei ausgefallen, hängt dahinter noch zusammen, was untereinander verkabelt ist – nur ohne Internet.
      const routerLost = ids.some((id) => off.has(id) && isRouter(g.devices.get(id)));
      // Wer ein Kabel zum ausgefallenen Gerät hat, soll nie einfach fehlen – außer der Switch oder Router, von dem es selbst sein
      // Netz bekommt.
      const dist = (id) => before.get(id)?.dist ?? Infinity;
      const attached = new Set();
      for (const e of edges) {
        if (!off.has(e.a) && !off.has(e.b) && !cut(e, off)) continue;
        for (const [id, other] of [[e.a, e.b], [e.b, e.a]]) {
          const passes = (x) => pass.includes(g.devices.get(x).type);
          if (!off.has(id) && usable(e, id) && (dist(id) >= dist(other) || (passes(other) && !passes(id)))) attached.add(id);
        }
      }
      for (const id of ids) {
        if (off.has(id)) continue;
        const now = after.get(id);
        const was = before.get(id);
        if (!was) {
          // Gehört zu keinem Netz mit erkennbarer Mitte: es zählt nur das Kabel selbst.
          if (!attached.has(id)) continue;
          const next = (near.get(id) || []).find(({ to, e }) => !off.has(to) && !cut(e, off) && usable(e, id));
          if (next) detour.push({ id, from: next.to });
          else if (!links(id, off)) offline.push(id);
        } else if (!now) (routerLost && links(id, off) ? noInternet : offline).push(id);
        // Der kürzeste Weg führte über das ausgefallene Gerät, jetzt geht es außen herum – oder es hatte ohnehin noch einen.
        else if (now.from !== null && (was.over || attached.has(id))) detour.push({ id, from: now.from });
      }
    }
    const gone = new Set([...off, ...offline]);

    const portName = (portId) => {
      const hit = g.ports.get(portId);
      return M.portDisplay(hit.port, hit.device);
    };
    // Woran ein Gerät hängt: Anschlüsse am ausgefallenen Gerät, sonst der Nachbar in dessen Richtung (Breitensuche von dort aus).
    const way = new Map();
    const over = (id) => (id === deviceId ? "über dieses Patchfeld" : `über ${g.devices.get(id).name}`);
    const reach = (e, id, text) => usable(e, id) && !off.has(id) && (way.has(id) ? way.get(id).add(text) : way.set(id, new Set([text])));
    for (const e of edges) {
      const panel = [...e.through].find((id) => off.has(id));
      if (panel) [e.a, e.b].forEach((id) => reach(e, id, over(panel)));
      else if (off.has(e.a)) reach(e, e.b, e.a === deviceId ? portName(e.pa) : over(e.a));
      else if (off.has(e.b)) reach(e, e.a, e.b === deviceId ? portName(e.pb) : over(e.b));
    }
    for (let front = [...way.keys()]; front.length; ) {
      const next = [];
      for (const id of front) for (const e of edges) {
        const to = e.a === id ? e.b : e.b === id ? e.a : null;
        if (to === null || off.has(to) || way.has(to) || !usable(e, to)) continue;
        reach(e, to, over(id));
        next.push(to);
      }
      front = next;
    }
    const via = (id) => [...(way.get(id) || [])].join(", ");
    const row = (id, more) => {
      const d = g.devices.get(id);
      return { id, name: d.name, type: d.type, rackId: d.rack_id, rack: (g.racks.get(d.rack_id) || { name: "" }).name, via: "", ...more };
    };
    const rows = (list, more) => list.map((id) => row(id, more(id))).sort(byName);

    // Dosen und Patchfeld-Anschlüsse: hängen an einem Gerät, das aus oder abgeschnitten ist, oder ihr Weg führt durch eines.
    const lost = leaves.filter((l) => gone.has(l.a) || [...l.through].some((id) => off.has(id)));
    const leafRow = (l) => {
      const hit = g.ports.get(l.panelPort);
      const label = String(hit.port.label || "").trim();
      const note = String((g.connByPort.get(l.pa) || {}).note || "").trim();
      const at = `${hit.device.name}/${M.portShort(hit.port, hit.device)}`;
      if (l.outlet) return { text: `Dose ${l.outlet.label}`, room: [l.outlet.room, l.outlet.location_name].filter(Boolean).join(", "), panel: "", note };
      return { text: M.portShort(hit.port, hit.device), room: "", panel: hit.device.name, note: note || (label && label !== at ? label : "") };
    };

    // Zweiter Weg im Netz und zweites Netzteil: was trotzdem weiterläuft, je Gerät eine Zeile.
    const beside = new Set(edges.filter((e) => off.has(e.a) || off.has(e.b) || cut(e, off)).flatMap((e) => [e.a, e.b]));
    const ways = new Map();
    for (const { id, from } of detour) if (beside.has(id)) push(ways, id, `Netz über ${g.devices.get(from).name}`);
    for (const [id, from] of partly) push(ways, id, `Strom über ${[...from].filter((f) => !off.has(f)).map((f) => g.devices.get(f).name).sort().join(", ")}`);

    // Nicht sicher eingetragen: beschriftete Anschlüsse ohne Kabel, Geräte, deren Feld „Stromquelle“ dieses Gerät nennt, und
    // Stromkabel ohne erkennbare Richtung.
    const labelled = (self.type === "patchpanel" ? [] : self.ports || [])
      .filter((p) => p.kind !== "power" && !g.connByPort.has(p.id) && String(p.label || "").trim() && String(p.label).trim() !== M.modelPortName(p, self))
      .map((p) => `${M.portDisplay(p, self)}: ${String(p.label).trim()}`);
    const named = [...g.devices.values()].filter((x) => x.id !== deviceId && mentions(x.power_source, self.name) && !(feeds.get(x.id) || new Set()).has(deviceId)).sort(byName);
    labelled.push(...named.map((d) => `Strom für ${d.name}: „${String(d.power_source).trim()}“`));
    for (const pair of vague) if (pair.includes(self)) labelled.push(`Stromkabel zu ${pair.find((d) => d !== self).name}, Richtung nicht erkennbar`);

    const noPower = [...off].filter((id) => id !== deviceId);
    const res = {
      device: { id: self.id, name: self.name, type: self.type },
      noPower: rows(noPower, (id) => ({ via: `hängt an ${[...feeds.get(id)].map((f) => g.devices.get(f).name).sort().join(", ")}` })),
      offline: rows(offline, (id) => ({ via: via(id) })),
      noInternet: rows(noInternet, (id) => ({ via: via(id) })),
      leaves: lost.map(leafRow),
      stays: rows([...ways.keys()].filter((id) => !gone.has(id)), (id) => ({ via: ways.get(id).join(", ") })),
      labelled, named: named.length,
      inventory: [...gone].map((id) => g.devices.get(id)).filter((d) => d.inventory_id).map((d) => ({ deviceId: d.id, inventoryId: d.inventory_id })),
    };
    res.none = ![res.noPower, res.offline, res.noInternet, res.leaves, res.stays, res.labelled].some((list) => list.length);
    return res;
  }

  // Nennt ein Text dieses Gerät? „USV 1, Ausgang 2“ nennt „USV 1“, aber weder „USV 10“ noch ein Gerät, das nur „USV“ heißt; „USV-Raum“
  // nennt keine USV.
  function mentions(text, name) {
    const t = String(text || "").toLowerCase();
    const n = String(name || "").trim().toLowerCase();
    if (!t || n.length < 2) return false;
    const word = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);
    for (let at = t.indexOf(n); at >= 0; at = t.indexOf(n, at + 1)) {
      const rest = t.slice(at + n.length);
      if (word(t[at - 1]) || word(rest[0])) continue;
      if (/[\s\d]/.test(n) || !/^(?:-|\s*\d)/.test(rest)) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ Worte

  const count = (n, one, many) => `${n === 1 ? "ein" : n} ${n === 1 ? one : many}`;
  const join = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} und ${parts[parts.length - 1]}` : parts[0] || "");

  // Ein Satz für Kopf und Hinweisleiste: „3 Geräte und 8 Dosen ohne Netz, ein Gerät ohne Strom“. hosted = was laut Inventar auf den
  // betroffenen Geräten läuft.
  function summary(r, hosted = []) {
    const outlets = r.leaves.filter((l) => !l.panel).length;
    const ports = r.leaves.length - outlets;
    const net = [
      ...(r.offline.length ? [count(r.offline.length, "Gerät", "Geräte")] : []),
      ...(outlets ? [outlets === 1 ? "eine Dose" : `${outlets} Dosen`] : []),
      ...(ports ? [count(ports, "Patchfeld-Anschluss", "Patchfeld-Anschlüsse")] : []),
    ];
    const out = [];
    if (net.length) out.push(`${join(net)} ohne Netz`);
    if (r.noInternet.length) out.push(`${count(r.noInternet.length, "Gerät", "Geräte")} ohne Internet`);
    if (r.noPower.length) out.push(`${count(r.noPower.length, "Gerät", "Geräte")} ohne Strom`);
    if (hosted.length) out.push(`${count(hosted.length, "Gerät läuft", "Geräte laufen")} darauf`);
    if (!out.length && r.stays.length) out.push(`nichts fällt ${r.named ? "sicher " : ""}mit aus, ${count(r.stays.length, "Gerät läuft", "Geräte laufen")} über einen zweiten Weg weiter`);
    if (r.named) out.push(`${count(r.named, "Gerät nennt", "Geräte nennen")} es als Stromquelle, ohne Kabel`);
    const text = out.join(", ");
    if (text) return text.charAt(0).toUpperCase() + text.slice(1);
    return r.labelled.length ? "Nichts sicher eingetragen, nur Hinweise" : "Nach der Doku hängt kein anderes Gerät daran";
  }

  // Dosen nach Raum bzw. Patchfeld-Anschlüsse nach Patchfeld: [{ title, items: [Text] }].
  function leafGroups(leaves) {
    const map = new Map();
    for (const l of leaves) push(map, l.panel ? (/patch/i.test(l.panel) ? l.panel : `Patchfeld ${l.panel}`) : l.room || "Dosen ohne Raum", `${l.text}${l.note ? ` (${l.note})` : ""}`);
    return [...map].map(([title, items]) => ({ title, items: items.sort((a, b) => a.localeCompare(b, "de", { numeric: true })) }))
      .sort((a, b) => a.title.localeCompare(b.title, "de", { numeric: true }));
  }

  // Alles als Text zum Weitergeben (Wartungsankündigung). hosted = Geräte aus dem Inventar, die darauf laufen.
  function impactText(r, hosted = []) {
    const lines = [`Fällt „${r.device.name}“ aus: ${summary(r, hosted)}.`];
    const block = (title, list) => list.length && lines.push("", `${title}:`, ...list.map((x) => `- ${x}`));
    const line = (x) => [x.name, x.via].filter(Boolean).join(" – ");
    block("Ohne Strom", r.noPower.map(line));
    block("Ohne Netz", r.offline.map(line));
    block("Ohne Internet", r.noInternet.map(line));
    block("Dosen und Anschlüsse ohne Netz", leafGroups(r.leaves).map((x) => `${x.title}: ${x.items.join(", ")}`));
    block("Läuft darauf", hosted);
    block("Läuft weiter", r.stays.map(line));
    block("Nicht sicher eingetragen", r.labelled);
    return lines.join("\n");
  }

  const api = { impactOf, summary, leafGroups, impactText };
  if (NODE) module.exports = api;
  else root.dokuRackImpact = api;
})(typeof window !== "undefined" ? window : globalThis);
