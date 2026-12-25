// racks-bulk.js — Viele Kabel auf einmal (2026-12-22): Liste aus CSV/Tabelle lesen, Geräte und Anschlüsse nach Namen
// auflösen, jede Zeile prüfen. Reines Modell ohne DOM und Datenbank (Browser: window.dokuRackBulk, Tests: require).
//
// Geprüft wird mit denselben Regeln wie beim Stecken von Hand (racks-patch.js checkConnect, racks-model.js
// connectionExtrasFrom); gespeichert wird über POST /api/customers/:id/patch, der Server prüft dort unter Sperre noch
// einmal und steckt alles oder nichts. Diese Datei entscheidet also nur, was die Vorschau zeigt.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  const MAX_ROWS = P.LIMITS.ops;
  const MAX_TEXT = 400000;

  // Vergleichsform für Namen und Kopfzeilen: klein, Umlaute ausgeschrieben, nur Buchstaben und Ziffern.
  const norm = (v) =>
    String(v === null || v === undefined ? "" : v)
      .toLowerCase()
      .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
      .replace(/[^a-z0-9]+/g, "");

  // ------------------------------------------------------------------ CSV lesen

  // Trennzeichen aus der ersten nicht leeren Zeile: Semikolon (Excel deutsch), Tab (aus einer Tabelle kopiert), Komma.
  function detectDelimiter(text) {
    const first = String(text || "").split(/\r?\n/).find((l) => l.trim()) || "";
    let quoted = false;
    const count = { ";": 0, "\t": 0, ",": 0 };
    for (const ch of first) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch in count) count[ch]++;
    }
    if (count[";"]) return ";";
    if (count["\t"]) return "\t";
    return ",";
  }

  // Zeilen mit Feldern; Anführungszeichen nach CSV-Regel ("" = ein Anführungszeichen, Zeilenumbruch im Feld erlaubt).
  // Rückgabe [{ line (1-basiert, erste Zeile des Datensatzes), cells: [Text] }], leere Zeilen fallen weg.
  function parseCsv(text) {
    let s = String(text || "");
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    const delim = detectDelimiter(s);
    const out = [];
    let cells = [];
    let cur = "";
    let quoted = false;
    let line = 1;
    let startLine = 1;
    const endCell = () => {
      cells.push(cur.trim());
      cur = "";
    };
    const endRow = () => {
      endCell();
      if (cells.some((c) => c !== "")) out.push({ line: startLine, cells });
      cells = [];
      startLine = line + 1;
    };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"') {
          if (s[i + 1] === '"') {
            cur += '"';
            i++;
          } else quoted = false;
        } else {
          if (ch === "\n") line++;
          cur += ch;
        }
      } else if (ch === '"' && cur.trim() === "") {
        cur = "";
        quoted = true;
      } else if (ch === delim) endCell();
      else if (ch === "\n") {
        endRow();
        line++;
      } else if (ch !== "\r") cur += ch;
    }
    if (cur !== "" || cells.length) endRow();
    return out;
  }

  // Spalten nach Kopfzeile. Schlüssel = Vergleichsform der Überschrift.
  const HEADERS = {
    fromRack: ["vonschrank", "schrankvon", "schranka", "schrank1", "quellschrank"],
    fromDev: ["vongeraet", "von", "geraetvon", "geraeta", "geraet1", "quelle", "quellgeraet", "patchfeld", "patchpanel"],
    fromPort: ["vonport", "portvon", "porta", "port1", "vonanschluss", "quellport", "patchfeldport"],
    toRack: ["nachschrank", "schranknach", "schrankb", "schrank2", "zielschrank"],
    toDev: ["nachgeraet", "nach", "geraetnach", "geraetb", "geraet2", "ziel", "zielgeraet", "switch"],
    toPort: ["nachport", "portnach", "portb", "port2", "nachanschluss", "zielport", "switchport"],
    purpose: ["zweck", "kabelzweck"],
    color: ["farbe", "kabelfarbe"],
    type: ["kabelart", "kabeltyp", "kabel", "typ"],
    lengthM: ["laengem", "laengeinm", "meter"],
    lengthCm: ["laengecm", "laengeincm", "cm"],
    length: ["laenge", "kabellaenge"],
    vlan: ["vlan"],
    note: ["notiz", "bemerkung", "hinweis", "kommentar"],
    no: ["kabelnummer", "kabelnr", "nummer"], // „Nr.“ allein ist meist nur die laufende Zeile
  };
  const NEEDED = ["fromDev", "fromPort", "toDev", "toPort"];
  const POSITIONAL_4 = ["fromDev", "fromPort", "toDev", "toPort"];
  const POSITIONAL_6 = ["fromRack", "fromDev", "fromPort", "toRack", "toDev", "toPort", "purpose", "color", "type", "length", "vlan", "note", "no"];

  function headerMap(cells) {
    const map = {};
    cells.forEach((c, i) => {
      const n = norm(c);
      for (const [field, names] of Object.entries(HEADERS)) {
        if (names.includes(n) && map[field] === undefined) map[field] = i;
      }
    });
    return map;
  }

  // Text → Zeilen mit benannten Feldern. Mit Kopfzeile beliebige Reihenfolge; ohne Kopfzeile vier Spalten
  // (Gerät; Port; Gerät; Port) oder ab sechs Spalten (Schrank; Gerät; Port; Schrank; Gerät; Port; Zweck; Farbe; …).
  // Rückgabe { rows: [{ line, fromRack, fromDev, … }], error: Text | "" , header: bool }.
  function readTable(text) {
    if (String(text || "").length > MAX_TEXT) return { rows: [], header: false, error: "Die Liste ist zu groß." };
    const parsed = parseCsv(text);
    if (!parsed.length) return { rows: [], header: false, error: "" };
    let map = headerMap(parsed[0].cells);
    let body = parsed;
    const header = NEEDED.every((f) => map[f] !== undefined);
    if (header) body = parsed.slice(1);
    else {
      const width = Math.max(...parsed.map((r) => r.cells.length));
      const order = width >= 6 ? POSITIONAL_6 : width >= 4 ? POSITIONAL_4 : null;
      if (!order) {
        return {
          rows: [], header: false,
          error: "Die Liste braucht mindestens vier Spalten: Von Gerät, Von Port, Nach Gerät, Nach Port (am besten mit Kopfzeile, siehe Vorlage).",
        };
      }
      map = Object.fromEntries(order.map((f, i) => [f, i]));
    }
    if (body.length > MAX_ROWS) return { rows: [], header, error: `Höchstens ${MAX_ROWS} Kabel auf einmal (die Liste hat ${body.length}). Bitte in mehreren Teilen einlesen.` };
    const rows = body.map((r) => {
      const row = { line: r.line };
      for (const f of Object.keys(HEADERS)) row[f] = map[f] === undefined ? "" : r.cells[map[f]] || "";
      return row;
    });
    return { rows, header, error: "" };
  }

  // ------------------------------------------------------------------ Werte deuten

  // Länge → cm. „2 m", „2,5m", „200 cm", „200"; ohne Einheit entscheidet die Spalte, sonst: bis 60 oder mit Komma
  // Meter, darüber Zentimeter. Rückgabe { value: cm | null } oder { error }.
  function parseLength(raw, unit) {
    const t = String(raw || "").trim().toLowerCase();
    if (!t) return { value: null };
    const m = /^(\d+(?:[.,]\d+)?)\s*(m|cm|mm)?$/.exec(t.replace(/\s+/g, " "));
    if (!m) return { error: `Länge „${raw}“ nicht lesbar (z. B. 2 m oder 150 cm).` };
    const n = Number(m[1].replace(",", "."));
    const u = m[2] || unit || (/[.,]/.test(m[1]) || n <= 60 ? "m" : "cm");
    const cm = Math.round(u === "m" ? n * 100 : u === "mm" ? n / 10 : n);
    if (!(cm > 0)) return { error: `Länge „${raw}“ muss größer als null sein.` };
    return { value: cm };
  }

  function parsePurpose(raw) {
    const n = norm(raw);
    if (!n) return { value: null };
    const hit = M.CABLE_PURPOSES.find((p) => norm(p) === n || norm(M.PURPOSE_LABELS[p]) === n);
    return hit ? { value: hit } : { error: `Zweck „${raw}“ unbekannt (möglich: ${M.CABLE_PURPOSES.map((p) => M.PURPOSE_LABELS[p]).join(", ")}).` };
  }

  function parseColor(raw) {
    const n = norm(raw);
    if (!n) return { value: null };
    const hit = P.COLORS.find((c) => norm(c.id) === n || norm(c.label) === n);
    return hit ? { value: hit.id } : { error: `Farbe „${raw}“ unbekannt (möglich: ${P.COLORS.map((c) => c.label).join(", ")}).` };
  }

  function parseVlan(raw) {
    const t = String(raw || "").trim();
    if (!t) return { value: null };
    const v = /^\d{1,4}$/.test(t) ? Number(t) : NaN;
    return Number.isInteger(v) && v >= 1 && v <= 4094 ? { value: v } : { error: `VLAN „${raw}“ muss eine Zahl zwischen 1 und 4094 sein.` };
  }

  // ------------------------------------------------------------------ Namen auflösen

  // Gerät nach Name (Groß-/Kleinschreibung und Leerzeichen egal), auf Wunsch im genannten Schrank. Nur Geräte mit
  // Anschlüssen. Rückgabe { device } oder { error }.
  function findDevice(g, name, rackName) {
    const n = norm(name);
    if (!n) return { error: "Gerät fehlt." };
    let hits = [...g.devices.values()].filter((d) => norm(d.name) === n && (d.ports || []).length);
    if (!hits.length) return { error: `Gerät „${name}“ nicht gefunden.` };
    const rn = norm(rackName);
    if (rn) {
      const inRack = hits.filter((d) => {
        const r = g.racks.get(d.rack_id);
        return r && norm(r.name) === rn;
      });
      if (!inRack.length) return { error: `Gerät „${name}“ gibt es nicht im Schrank „${rackName}“.` };
      hits = inRack;
    }
    if (hits.length > 1) {
      const racks = [...new Set(hits.map((d) => (g.racks.get(d.rack_id) || { name: "?" }).name))];
      return { error: racks.length > 1 ? `Gerät „${name}“ gibt es mehrfach (${racks.join(", ")}) – bitte den Schrank angeben.` : `Gerät „${name}“ gibt es im Schrank „${racks[0]}“ mehrfach – bitte eines umbenennen.` };
    }
    return { device: hits[0] };
  }

  // Anschluss nach dem, was am Gerät steht: „14", „Port 14", „SFP 1", „LAN 2", „A0", die eigene Beschriftung.
  // Eine reine Zahl meint zuerst den Netzwerkport mit dieser Nummer. Rückgabe { port } oder { error }.
  function findPort(device, raw) {
    const t = String(raw || "").trim();
    const n = norm(t);
    if (!n) return { error: `Anschluss an „${device.name}“ fehlt.` };
    const ports = device.ports || [];
    const named = ports.filter((p) => norm(M.portDisplay(p, device)) === n || norm(M.portShort(p, device)) === n);
    if (named.length === 1) return { port: named[0] };
    const num = /^(?:port|p|nr)?\.?\s*(\d{1,4})$/i.exec(t);
    if (num) {
      const nr = Number(num[1]);
      const rj = ports.filter((p) => (!p.kind || p.kind === "rj45") && p.port_number === nr);
      if (rj.length === 1) return { port: rj[0] };
      const any = ports.filter((p) => p.port_number === nr);
      if (!rj.length && any.length === 1) return { port: any[0] };
    }
    const labelled = ports.filter((p) => p.label && norm(p.label) === n);
    if (labelled.length === 1) return { port: labelled[0] };
    if (named.length > 1 || labelled.length > 1) return { error: `Anschluss „${raw}“ ist an „${device.name}“ nicht eindeutig.` };
    return { error: `Anschluss „${raw}“ gibt es an „${device.name}“ nicht.` };
  }

  // ------------------------------------------------------------------ Prüfen

  const portInfo = (g, portId) => {
    const hit = g.ports.get(portId);
    if (!hit) return null;
    return { portId, deviceId: hit.device.id, kind: hit.port.kind, patch: hit.device.type === "patchpanel", text: portText(g, portId), mark: P.markOf(hit.port), markNote: hit.port.mark_note || "" };
  };

  function portText(g, portId) {
    const hit = g.ports.get(portId);
    if (!hit) return "?";
    const rack = g.racks.get(hit.device.rack_id);
    return `${rack ? `${rack.name} › ` : ""}${P.portText(g, portId)}`;
  }

  // Zweck für ein Kabel zwischen diesen Arten: Strom nur zwischen Stromanschlüssen (wie im Patch-Modus).
  function purposeFor(aKind, bKind, wanted) {
    const power = aKind === "power" && bKind === "power";
    if (power) return M.POWER_PURPOSES.includes(wanted) ? wanted : "strom_a";
    return wanted === "strom_a" || wanted === "strom_b" ? "daten" : wanted || "daten";
  }

  // Paare prüfen, der Reihe nach auf dem gedachten Zustand. `items`: [{ a, b (Port-IDs oder null), errors: [Text],
  // fields: { purpose, cable_color, cable_type, length_cm, vlan, note, cable_no } (null = Vorgabe) }]. `defaults` = Angaben
  // aus „Nächstes Kabel“ { purpose, cable_color, cable_type }. `estimate(a, b)` liefert eine geschätzte Länge in cm oder null.
  // Rückgabe je Eintrag { …item, aText, bText, errors, warnings, exists, op }: `exists` = genau dieses Kabel steckt schon
  // (wird übersprungen, kein Fehler); `op` = Schritt für den Server, nur wenn die Zeile gesteckt werden kann.
  function checkItems(g, items, { defaults = {}, estimate = null, where = (it, i) => `Nr. ${i + 1}` } = {}) {
    const used = new Map();
    const numbers = new Map([...g.conns.values()].filter((c) => c.cable_no).map((c) => [P.cableNoKey(c.cable_no), "an einem anderen Kabel"]));
    return items.map((it, i) => {
      const errors = [...(it.errors || [])];
      const warnings = [];
      const out = { ...it, aText: it.a ? portText(g, it.a) : "", bText: it.b ? portText(g, it.b) : "", errors, warnings, exists: false, op: null };
      if (!it.a || !it.b) return out;
      const ia = portInfo(g, it.a);
      const ib = portInfo(g, it.b);
      if (!ia || !ib) {
        errors.push("Anschluss nicht gefunden.");
        return out;
      }
      const ca = g.connByPort.get(it.a);
      const cb = g.connByPort.get(it.b);
      if (ca && cb && ca.id === cb.id) {
        out.exists = true;
        return out;
      }
      const busy = (id, c) => {
        if (!c) return "";
        const other = c.port_a_id === id ? c.port_b_id : c.port_a_id;
        return `${portText(g, id)} ist schon belegt (→ ${portText(g, other)}).`;
      };
      const res = P.checkConnect({ ...ia, busy: busy(it.a, ca) }, { ...ib, busy: busy(it.b, cb) });
      errors.push(...res.errors);
      warnings.push(...res.warnings);
      for (const id of it.a === it.b ? [it.a] : [it.a, it.b]) {
        if (used.has(id)) errors.push(`${portText(g, id)} kommt schon in ${used.get(id)} vor.`);
        else used.set(id, where(it, i));
      }
      const f = it.fields || {};
      if (f.cable_no) {
        const key = P.cableNoKey(f.cable_no);
        if (numbers.has(key)) errors.push(`Die Kabelnummer ${f.cable_no} gibt es schon ${numbers.get(key)}.`);
        else numbers.set(key, `in ${where(it, i)}`);
      }
      const power = ia.kind === "power" && ib.kind === "power";
      const purpose = purposeFor(ia.kind, ib.kind, f.purpose || defaults.purpose || "daten");
      // Ein ausdrücklich genannter Zweck, der zu den Anschlüssen nicht passt, ist ein Fehler der Liste – nicht still ändern.
      if (f.purpose && f.purpose !== purpose && !res.errors.length) {
        const extra = M.connectionExtrasFrom({ purpose: f.purpose }, {}, [ia.kind, ib.kind]);
        errors.push(extra.error || `Zweck „${M.PURPOSE_LABELS[f.purpose]}“ passt nicht zu diesen Anschlüssen.`);
      }
      if (errors.length) return out;
      let length = f.length_cm || null;
      if (!length && estimate) length = estimate(it.a, it.b) || null;
      const lengthCheck = M.connectionExtrasFrom({ purpose: purpose === "daten" ? "" : purpose, length_cm: length }, {}, [ia.kind, ib.kind]);
      if (lengthCheck.error) {
        errors.push(lengthCheck.error);
        return out;
      }
      out.op = {
        op: "connect", port_a_id: it.a, port_b_id: it.b,
        // „Daten" steht in der Datenbank als leerer Wert (wie beim Verbinden per Dialog).
        purpose: purpose === "daten" ? "" : purpose,
        cable_color: f.cable_color === null || f.cable_color === undefined ? defaults.cable_color || "" : f.cable_color,
        cable_type: power ? "" : f.cable_type === null || f.cable_type === undefined || f.cable_type === "" ? defaults.cable_type || "" : f.cable_type,
        length_cm: length,
      };
      if (f.vlan) out.op.vlan = f.vlan;
      if (f.note) out.op.note = f.note;
      if (f.cable_no) out.op.cable_no = f.cable_no;
      return out;
    });
  }

  // Liste (readTable) gegen den Bestand auflösen und prüfen. Rückgabe wie checkItems, je Zeile zusätzlich `line` und
  // die gelesenen Texte (fromDev, fromPort, …) für die Vorschau.
  function resolveRows(g, rows, opts = {}) {
    const items = rows.map((r) => {
      const errors = [];
      const fd = findDevice(g, r.fromDev, r.fromRack);
      const td = findDevice(g, r.toDev, r.toRack);
      const fp = fd.device ? findPort(fd.device, r.fromPort) : null;
      const tp = td.device ? findPort(td.device, r.toPort) : null;
      for (const x of [fd, fp, td, tp]) if (x && x.error) errors.push(x.error);
      const purpose = parsePurpose(r.purpose);
      const color = parseColor(r.color);
      const length = r.lengthM ? parseLength(r.lengthM, "m") : r.lengthCm ? parseLength(r.lengthCm, "cm") : parseLength(r.length);
      const vlan = parseVlan(r.vlan);
      const no = P.cableNoFrom(r.no);
      for (const x of [purpose, color, length, vlan, no]) if (x.error) errors.push(x.error);
      const type = String(r.type || "").trim();
      if (type.length > 100) errors.push("Kabelart darf höchstens 100 Zeichen haben.");
      const note = String(r.note || "").trim();
      if (note.length > 2000) errors.push("Notiz darf höchstens 2000 Zeichen haben.");
      return {
        ...r, a: fp && fp.port ? fp.port.id : null, b: tp && tp.port ? tp.port.id : null, errors,
        fields: { purpose: purpose.value || null, cable_color: color.value === undefined ? null : color.value, cable_type: type || null, length_cm: length.value || null, vlan: vlan.value || null, note, cable_no: no.value || null },
      };
    });
    return checkItems(g, items, { ...opts, where: (it) => `Zeile ${it.line}` });
  }

  const summary = (checked) => ({
    total: checked.length,
    ok: checked.filter((x) => x.op).length,
    warn: checked.filter((x) => x.op && x.warnings.length).length,
    bad: checked.filter((x) => !x.op && !x.exists).length,
    exists: checked.filter((x) => x.exists).length,
  });

  // ------------------------------------------------------------------ Schnell klicken

  // Datenanschlüsse eines Geräts in Steck-Reihenfolge (Strom gehört nicht in die schnelle Reihe).
  const dataPorts = (device) => [...((device && device.ports) || [])].filter((p) => p.kind !== "power").sort((a, b) => a.port_number - b.port_number);

  // Nächster freier Anschluss hinter `afterId` (ohne `afterId`: der erste freie). `taken(portId)` = belegt oder vorgemerkt.
  // `kind` (z. B. "rj45") beschränkt auf Anschlüsse dieser Art: die schnelle Reihe springt nie von Kupfer auf SFP.
  const kindKey = (k) => (!k ? "rj45" : k);
  const kindOfPort = (device, portId) => {
    const p = ((device && device.ports) || []).find((x) => x.id === portId);
    return p ? kindKey(p.kind) : null;
  };
  function nextFree(device, afterId, taken, kind = null) {
    const list = dataPorts(device);
    const i0 = afterId ? list.findIndex((p) => p.id === afterId) + 1 : 0;
    for (let i = i0; i < list.length; i++) if (!taken(list[i].id) && (!kind || kindKey(list[i].kind) === kind)) return list[i].id;
    return null;
  }

  // „Der Reihe nach auffüllen": ab `fromStart`/`toStart` so viele Paare, wie auf beiden Seiten frei sind.
  function fillPairs(fromDevice, toDevice, fromStart, toStart, taken, max = MAX_ROWS) {
    const pairs = [];
    const mine = new Set();
    const isTaken = (id) => mine.has(id) || taken(id);
    // Jede Seite bleibt bei der Art ihres ersten Anschlusses (24 Kupferports füllen nicht in die SFP-Ports weiter).
    const kinds = new Map([[fromDevice, kindOfPort(fromDevice, fromStart)], [toDevice, kindOfPort(toDevice, toStart)]]);
    const step = (device, startId) => {
      const list = dataPorts(device);
      const i = list.findIndex((p) => p.id === startId);
      if (i < 0) return null;
      for (let k = i; k < list.length; k++) if (!isTaken(list[k].id) && kindKey(list[k].kind) === kinds.get(device)) return list[k].id;
      return null;
    };
    let a = fromStart;
    let b = toStart;
    while (pairs.length < max) {
      a = a ? step(fromDevice, a) : null;
      b = b ? step(toDevice, b) : null;
      if (!a || !b) break;
      pairs.push({ a, b });
      mine.add(a);
      mine.add(b);
    }
    return pairs;
  }

  // ------------------------------------------------------------------ Vorlage

  const TEMPLATE_HEAD = ["Von Schrank", "Von Gerät", "Von Port", "Nach Schrank", "Nach Gerät", "Nach Port", "Zweck", "Farbe", "Kabelart", "Länge (m)", "VLAN", "Notiz", "Kabelnummer"];

  // Vorlage mit den echten Namen des Kunden: Kopfzeile und bis zu drei Beispielzeilen (erstes Patchfeld → erster Switch,
  // freie Anschlüsse). Semikolon, für Excel.
  function templateCsv(g) {
    const withPorts = [...g.devices.values()].filter((d) => dataPorts(d).length);
    const panel = withPorts.find((d) => d.type === "patchpanel") || withPorts[0];
    const sw = withPorts.find((d) => d.type === "switch" && d !== panel) || withPorts.find((d) => d !== panel);
    const lines = [TEMPLATE_HEAD.map(P.csvCell).join(";")];
    if (panel && sw) {
      const free = (d) => dataPorts(d).filter((p) => P.isOpen(g, p.id));
      const fa = free(panel);
      const fb = free(sw);
      const rackName = (d) => (g.racks.get(d.rack_id) || { name: "" }).name;
      for (let i = 0; i < Math.min(3, fa.length, fb.length); i++) {
        lines.push([rackName(panel), panel.name, M.portShort(fa[i], panel), rackName(sw), sw.name, M.portShort(fb[i], sw), "Daten", "", "Cat6a", "", "", "", ""].map(P.csvCell).join(";"));
      }
    }
    return `${lines.join("\r\n")}\r\n`;
  }

  // Geräteliste des Kunden zum Abschreiben der Namen: Schrank, Gerät, Art, freie Datenanschlüsse.
  function deviceRows(g) {
    return [...g.devices.values()]
      .filter((d) => (d.ports || []).length)
      .map((d) => {
        const ports = dataPorts(d);
        return { id: d.id, rack: (g.racks.get(d.rack_id) || { name: "" }).name, name: d.name, type: d.type, total: ports.length, free: ports.filter((p) => P.isOpen(g, p.id)).length };
      })
      .sort((x, y) => x.rack.localeCompare(y.rack, "de", { numeric: true }) || x.name.localeCompare(y.name, "de", { numeric: true }));
  }

  const api = {
    MAX_ROWS, norm, detectDelimiter, parseCsv, readTable, parseLength, parsePurpose, parseColor, parseVlan, findDevice, findPort,
    portText, purposeFor, checkItems, resolveRows, summary, dataPorts, kindOfPort, nextFree, fillPairs, templateCsv, deviceRows, TEMPLATE_HEAD,
  };
  if (NODE) module.exports = api;
  else root.dokuRackBulk = api;
})(typeof window !== "undefined" ? window : globalThis);
