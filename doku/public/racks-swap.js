// racks-swap.js — Gerät tauschen (2026-12-24), Regeln ohne DOM und ohne Datenbank: was am alten Gerät hängt, welcher
// Anschluss des neuen dafür in Frage kommt, was nicht passt, und die Umsteckliste daraus. Ein Modul für beide Seiten:
// die Oberfläche (racks-swap-ui.js) zeigt damit den Vorschlag, der Server (rack-swap-routes.js) prüft damit unter Sperre.
//
// Das neue Gerät gibt es beim Zuordnen meist noch nicht. plannedDevice() baut deshalb aus seinen Angaben dieselben
// Anschlüsse, die der Server beim Einbau anlegt (rack-routes.js createPorts): RJ45 ab 1, dann SFP, dann Strom, Sonder-
// anschlüsse ab EXTRA_BASE. Eine Portnummer ist je Gerät eindeutig – die Zuordnung nennt darum Nummern, keine Kennungen.
//
// Zuordnung = Map alter Anschluss (id) → Nummer am neuen Gerät | DROP („nicht übernehmen“: Kabel und Dose gehen mit dem
// alten Gerät in den Papierkorb) | null („noch offen“).
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const CABLES = NODE ? require("./racks-cables.js") : root.dokuRackCables;
  const LIB = NODE ? require("./racks-library.js") : root.dokuRackLibrary;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  const DROP = "weg";
  const kindOf = (p) => p.kind || "rj45";
  const byNumber = (a, b) => a.port_number - b.port_number;
  const text = (v) => String(v ?? "").trim();
  // Vergleichsform für Namen am Gerät: „LAN 1“ = „LAN1“ = „lan-1“.
  const norm = (v) => text(v).toLowerCase().replace(/[^a-z0-9]+/g, "");

  // ------------------------------------------------------------------ Neues Gerät

  // `body` wie beim Einbauen (POST /api/racks/:id/devices). Anschlüsse tragen negative Kennungen, damit sie nie mit echten
  // verwechselt werden.
  function plannedDevice(body) {
    const b = body || {};
    const model = LIB.findModel(b.library_model);
    const names = LIB.coreNames(model);
    const counts = { rj45: Number(b.port_count) || 0, sfp: Number(b.sfp_port_count) || 0, power: Number(b.power_port_count) || 0 };
    const ports = [];
    for (const kind of ["rj45", "sfp", "power"]) {
      for (let i = 0; i < counts[kind]; i++) ports.push({ port_number: ports.length + 1, kind, label: names[kind][i] || "" });
    }
    LIB.extraPorts(model).forEach((e, i) => ports.push({ port_number: LIB.EXTRA_BASE + i, kind: e.kind, label: e.label }));
    for (const p of ports) p.id = -p.port_number;
    return {
      id: 0, name: text(b.name), type: b.type, library_model: model ? model.id : null, poe: !!b.poe, height_u: Number(b.height_u) || 1,
      port_count: counts.rj45, sfp_port_count: counts.sfp, power_port_count: counts.power, ports,
    };
  }

  // Wie das neue Gerät in Überschriften, Umsteckliste und Verlauf heißt. Meist behält es den Namen des alten – „SW1 gegen SW1“
  // sagt nichts, dann steht sein Modell da.
  function titleOf(neu, old) {
    if (neu.name && neu.name !== old.name) return neu.name;
    const model = LIB.findModel(neu.library_model);
    return model && model.id !== old.library_model ? model.name : "neues Gerät";
  }

  // ------------------------------------------------------------------ Was am alten Gerät hängt

  // Eigene Beschriftung eines Anschlusses – nicht der Name, den das Modell mitbringt.
  const ownLabel = (port, device) => {
    const label = text(port.label);
    return label && label !== M.modelPortName(port, device) ? label : "";
  };

  // Anschlüsse, die etwas tragen, nach Nummer: [{ portId, port, conn, rear, label, reserved, peer, facts, busy, sig }].
  // busy = hier ist wirklich etwas umzustecken (Kabel vorn oder Dose/Strecke hinten); sonst wandert nur Text mit.
  // sig  = woran man wiedererkennt, was da steckt (Kennung des Kabels bzw. der Dose): hängt dort inzwischen etwas anderes, gilt
  //        eine ältere Zuordnung nicht mehr blind. Leer, wenn nichts umzustecken ist.
  function itemsOf(g, device) {
    return [...((device && device.ports) || [])].sort(byNumber).map((port) => {
      const conn = g.connByPort.get(port.id) || null;
      const rear = P.rearOf(g, port.id);
      const outlet = rear ? g.outletByPort.get(port.id) : null;
      const peerId = conn ? (conn.port_a_id === port.id ? conn.port_b_id : conn.port_a_id) : null;
      const label = ownLabel(port, device);
      const reserved = P.markOf(port) === "reserviert" ? text(port.mark_note) || "ohne Angabe" : "";
      const purpose = conn ? M.effectivePurpose(conn) : "";
      return {
        portId: port.id, port, conn, rear, label, reserved, peerId,
        peer: peerId ? P.hopPortText(g, peerId) : "",
        facts: conn ? [P.isPlanned(conn) ? "nur geplant" : "", purpose === "daten" ? "" : M.PURPOSE_LABELS[purpose], P.colorLabel(conn.cable_color), CABLES.vlanText(conn), CABLES.lengthText(conn.length_cm), text(conn.note)].filter(Boolean).join(" · ") : "",
        busy: !!conn || !!rear, rearPeerId: (outlet && outlet.peer_port_id) || null,
        sig: [conn ? `k${conn.id}` : "", outlet ? `d${outlet.id}` : ""].filter(Boolean).join("+"),
      };
    }).filter((it) => it.busy || it.label || it.reserved);
  }

  // ------------------------------------------------------------------ Vorschlag

  // Anschlüsse des neuen Geräts, die schon vergeben sind (nur bei einem Gerät, das bereits im Schrank steckt).
  function takenPorts(g, neu) {
    return new Set(((neu && neu.ports) || []).filter((p) => p.id > 0 && (g.connByPort.has(p.id) || g.outletByPort.has(p.id) || P.markOf(p) === "defekt")).map((p) => p.port_number));
  }

  // Dort reservierte: für etwas anderes gedacht. Vorgeschlagen werden sie nicht; wer sie wählt, löst die Reservierung ein.
  const heldPorts = (neu) => new Set(((neu && neu.ports) || []).filter((p) => p.id > 0 && P.markOf(p) === "reserviert").map((p) => p.port_number));
  const belongsTo = (neu, portId) => !!portId && neu.ports.some((p) => p.id === portId);

  // Ein Gerät, das schon im Schrank steckt, hat meist auch schon Strom: das Netzkabel des alten bleibt dann übrig.
  const powered = (g, neu) => neu.id > 0 && neu.ports.some((p) => kindOf(p) === "power" && g.connByPort.has(p.id));

  // Gleicher Name am Gerät („LAN 1“, „WAN“ auch zu „WAN1“), sonst gleiche Art und gleiche Zählung („Port 7“ → 7, „SFP 1“ → SFP 1,
  // „Strom 2“ → Strom 2). Was so keinen Platz findet, bleibt offen – bei bloßer Beschriftung entfällt es.
  function suggest(g, old, neu, items = itemsOf(g, old)) {
    const free = new Map(neu.ports.map((p) => [p.port_number, p]));
    for (const nr of [...takenPorts(g, neu), ...heldPorts(neu)]) free.delete(nr);
    const map = new Map();
    const take = (it, p) => {
      map.set(it.portId, p.port_number);
      free.delete(p.port_number);
    };
    const named = (exact) => {
      const key = (s) => (exact ? norm(s) : norm(s).replace(/([a-z])0*1$/, "$1"));
      for (const it of items) {
        const name = map.has(it.portId) ? "" : key(M.modelPortName(it.port, old));
        const p = name && [...free.values()].find((x) => kindOf(x) === kindOf(it.port) && key(M.modelPortName(x, neu)) === name);
        if (p) take(it, p);
      }
    };
    named(true);
    named(false);
    const sameKind = (device, kind) => device.ports.filter((p) => kindOf(p) === kind).sort(byNumber);
    // Zuerst, was umgesteckt werden muss; Beschriftungen bekommen, was übrig bleibt.
    for (const it of [...items].sort((a, b) => b.busy - a.busy)) {
      if (map.has(it.portId)) continue;
      const kind = kindOf(it.port);
      const p = sameKind(neu, kind)[sameKind(old, kind).findIndex((x) => x.id === it.portId)];
      if (p && free.has(p.port_number)) take(it, p);
      else map.set(it.portId, it.busy && !(kind === "power" && powered(g, neu)) ? null : DROP);
    }
    // Ein Kabel oder eine Strecke zwischen altem und neuem Gerät (beide stecken schon im Schrank) hat danach keine zwei Enden mehr.
    // Steckt vorn noch ein Kabel, das bleiben könnte, entscheidet ein Mensch.
    for (const it of items) {
      if (belongsTo(neu, it.peerId)) map.set(it.portId, DROP);
      else if (belongsTo(neu, it.rearPeerId)) map.set(it.portId, it.conn ? null : DROP);
    }
    return map;
  }

  // Offene der Reihe nach auf freie Anschlüsse gleicher Art setzen („Rest auffüllen“). Rückgabe: neue Map.
  function fillRest(g, neu, items, map) {
    const next = new Map(map);
    const used = new Set([...takenPorts(g, neu), ...heldPorts(neu), ...[...next.values()].filter((v) => Number.isInteger(v))]);
    for (const it of items) {
      if (next.get(it.portId) !== null || belongsTo(neu, it.rearPeerId)) continue;
      const p = [...neu.ports].sort(byNumber).find((x) => kindOf(x) === kindOf(it.port) && !used.has(x.port_number));
      if (!p) continue;
      next.set(it.portId, p.port_number);
      used.add(p.port_number);
    }
    return next;
  }

  // ------------------------------------------------------------------ Prüfen

  // Je Anschluss: { item, to (Portzeile des neuen Geräts | null), state: 'ok' | 'hinweis' | 'fehler' | 'offen' | 'weg', text }.
  function check(g, old, neu, items, map) {
    const byNr = new Map(neu.ports.map((p) => [p.port_number, p]));
    const taken = takenPorts(g, neu);
    const held = heldPorts(neu);
    const uses = new Map();
    for (const v of map.values()) if (Number.isInteger(v)) uses.set(v, (uses.get(v) || 0) + 1);
    const panel = neu.type === "patchpanel";
    return items.map((item) => {
      const v = map.has(item.portId) ? map.get(item.portId) : null;
      const row = (state, msg = "", to = null, more = {}) => ({ item, to, state, text: msg, ...more });
      const self = belongsTo(neu, item.peerId);
      const loop = belongsTo(neu, item.rearPeerId);
      if (v === DROP) return row("weg", self || loop ? "Verbindet altes und neues Gerät – entfällt." : item.busy && kindOf(item.port) === "power" && powered(g, neu) ? "Das neue Gerät hat schon Strom." : "");
      if (v === null) return row("offen", loop ? "Hinten führt eine Strecke zum neuen Patchfeld: erst lösen oder nicht übernehmen." : "Noch kein Platz.");
      const to = byNr.get(v);
      if (!to) return row("fehler", "Diesen Anschluss gibt es am neuen Gerät nicht.");
      if (self || loop) return row("fehler", `${self ? "Das Kabel" : "Die Strecke hinten"} verbindet altes und neues Gerät und hat danach keine zwei Enden mehr.`, to);
      if (uses.get(v) > 1) return row("fehler", "Doppelt vergeben.", to);
      if (taken.has(v)) return row("fehler", `${M.portDisplay(to, neu)} ist am neuen Gerät schon belegt oder defekt.`, to);
      if (held.has(v) && !item.conn && item.reserved) return row("fehler", `${M.portDisplay(to, neu)} ist am neuen Gerät schon für etwas anderes reserviert.`, to);
      if (item.rear && (!panel || kindOf(to) === "power")) return row("fehler", `${item.rear.text} liegt hinten auf und braucht wieder ein Patchfeld.`, to);
      if (item.conn) {
        const peer = g.ports.get(item.peerId);
        const res = P.compat({ kind: to.kind, patch: panel }, { kind: peer.port.kind, patch: peer.device.type === "patchpanel" });
        if (res.level === "error") return row("fehler", res.text, to);
        if (res.level === "warn") return row("hinweis", res.text, to);
      } else if ((kindOf(to) === "power") !== (kindOf(item.port) === "power")) return row("fehler", "Strom lässt sich nur mit Strom verbinden.", to);
      if (held.has(v) && item.conn) return row("hinweis", `${M.portDisplay(to, neu)} ist ${P.markText(to)} – mit dem Tausch ist die Reservierung eingelöst.`, to, { held: true });
      return row("ok", "", to);
    });
  }

  const summary = (checked) => {
    const n = (f) => checked.filter(f).length;
    return {
      moved: n((x) => x.item.busy && (x.state === "ok" || x.state === "hinweis")),
      texts: n((x) => !x.item.busy && (x.state === "ok" || x.state === "hinweis")),
      open: n((x) => x.state === "offen"), bad: n((x) => x.state === "fehler"), warn: n((x) => x.state === "hinweis"),
      dropped: n((x) => x.state === "weg" && x.item.busy),
    };
  };

  // ------------------------------------------------------------------ Umsteckliste

  // Ein Schritt je Kabel bzw. aufgelegter Dose: alter Anschluss → neuer Anschluss, wohin das andere Ende führt und woran man
  // das Kabel erkennt. Text, weil es das alte Gerät nach dem Tausch nicht mehr gibt. `done` übernimmt gesetzte Haken.
  function stepsOf(g, old, neu, checked, done = []) {
    const before = new Map(done.map((s) => [s.port_id, s]));
    const home = old.rack_id;
    return checked.filter((x) => x.item.busy).map(({ item, to, held }) => {
      const peer = item.peerId ? g.ports.get(item.peerId) : null;
      const step = {
        port_id: item.portId, to: to ? to.port_number : null,
        from: M.portDisplay(item.port, old), dest: to ? M.portDisplay(to, neu) : "",
        peer: peer ? P.portText(g, item.peerId) : "",
        peer_rack: peer && peer.device.rack_id !== home ? (g.racks.get(peer.device.rack_id) || { name: "" }).name : "",
        rear: item.rear ? item.rear.text : "", facts: item.facts, power: kindOf(item.port) === "power", sig: item.sig, ...(held ? { held } : {}),
        ...(P.isPlanned(item.conn) && !item.rear ? { planned: true } : {}),
      };
      const was = before.get(item.portId);
      return was && was.to === step.to && was.sig === step.sig && was.done_at ? { ...step, done_by: was.done_by, done_at: was.done_at } : step;
    });
  }

  // Was wirklich umzustecken ist: ein nur geplantes Kabel zieht in der Doku mit um, zu tun gibt es daran nichts – außer hinten liegt etwas auf.
  const realSteps = (steps) => steps.filter((s) => !s.planned);

  // Gespeicherte Schritte mit den Angaben von heute: steckt noch dasselbe Kabel, gelten seine jetzige Gegenstelle, Farbe und Notiz.
  function freshSteps(g, old, steps) {
    const now = new Map(stepsOf(g, old, null, itemsOf(g, old).map((item) => ({ item, to: null }))).map((s) => [s.port_id, s]));
    return steps.map((s) => {
      const n = now.get(s.port_id);
      return n && n.sig === s.sig ? { ...s, peer: n.peer, peer_rack: n.peer_rack, rear: n.rear, facts: n.facts, planned: n.planned } : s;
    });
  }

  // Was sich am alten Gerät geändert hat, seit die Liste entstand: neue Kabel ohne Platz, solche, die nicht mehr stecken, Anschlüsse,
  // an denen inzwischen etwas anderes steckt, und neue Reservierungen oder Beschriftungen (texts = die damals bekannten).
  function planDrift(g, old, steps, texts = []) {
    const all = itemsOf(g, old);
    const now = all.filter((it) => it.busy);
    const planned = new Map(steps.map((s) => [s.port_id, s]));
    const noted = new Set(texts.map((t) => t.port_id));
    return {
      noted: all.filter((it) => !it.busy && !planned.has(it.portId) && !noted.has(it.portId)).map((it) => M.portDisplay(it.port, old)),
      added: now.filter((it) => !planned.has(it.portId)).map((it) => M.portDisplay(it.port, old)),
      changed: now.filter((it) => planned.has(it.portId) && planned.get(it.portId).sig !== it.sig).map((it) => M.portDisplay(it.port, old)),
      removed: steps.filter((s) => !now.some((it) => it.portId === s.port_id)).map((s) => s.from),
    };
  }

  // Anschlüsse, für die eine Zuordnung nicht (mehr) gilt: ohne Eintrag, beim Zuordnen noch frei oder „nicht übernehmen“ für ein Kabel,
  // das inzwischen ein anderes ist – es ginge sonst still in den Papierkorb. sigs: Map portId → sig beim Zuordnen, auch für bloße
  // Beschriftungen (leer); null, wenn der Aufrufer sie nicht nennt – dann zählen nur belegte Anschlüsse.
  function unplaced(items, map, sigs = null) {
    return items.filter((it) => {
      if (!map.has(it.portId)) return it.busy || !!sigs;
      if (!it.busy) return false;
      if (!sigs) return false;
      const was = sigs.get(it.portId);
      return !was || (was !== it.sig && map.get(it.portId) === DROP);
    });
  }

  const api = { DROP, plannedDevice, titleOf, itemsOf, ownLabel, takenPorts, heldPorts, suggest, fillRest, check, summary, stepsOf, realSteps, freshSteps, planDrift, unplaced };
  if (NODE) module.exports = api;
  else root.dokuRackSwap = api;
})(typeof window !== "undefined" ? window : globalThis);
