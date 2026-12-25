// racks-bulk-ui.js — Viele Kabel auf einmal (2026-12-22): ein Dialog mit zwei Wegen.
//   „Anklicken": zwei Geräte nebeneinander (Vorgabe: Patchfeld und Switch des Kunden), Anschluss links, Anschluss rechts
//   → vorgemerkt; der nächste freie links ist sofort wieder gewählt, „Nächstes Paar" bzw. „Der Reihe nach auffüllen"
//   stecken 1:1 weiter. Erst „Kabel stecken" speichert – alles oder nichts.
//   „Liste / CSV": Liste einfügen oder Datei wählen, Vorschau je Zeile, dann stecken.
// Regeln ohne DOM in racks-bulk.js; gespeichert wird wie im Patch-Modus über patchRun (racks-patch-ui.js), der Server
// prüft unter Sperre noch einmal. Zustände stehen als Wort am Anschluss, nie nur als Farbe.

function bulkDeviceOptions(selectedId) {
  const g = patchUi.graph;
  const B = window.dokuRackBulk;
  const typeWord = (d) => (d.type === "patchpanel" ? "Patchfeld" : d.type === "switch" ? "Switch" : "");
  const groups = [];
  for (const rack of g.racks.values()) {
    const devs = [...g.devices.values()].filter((d) => d.rack_id === rack.id && B.dataPorts(d).length);
    if (!devs.length) continue;
    groups.push(
      `<optgroup label="${escapeHtml(rack.name)}">${devs
        .map((d) => {
          const free = B.dataPorts(d).filter((p) => window.dokuRackPatch.isOpen(g, p.id)).length;
          return `<option value="${d.id}"${d.id === selectedId ? " selected" : ""}>${escapeHtml(d.name)}${typeWord(d) ? ` · ${typeWord(d)}` : ""}${window.dokuRackPatch.isPlanned(d) ? " · geplant" : ""} (${free} frei)</option>`;
        })
        .join("")}</optgroup>`
    );
  }
  return groups.join("");
}

function bulkDownload(name, text) {
  const url = URL.createObjectURL(new Blob([`\ufeff${text}`], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// `ctx` wie im Patch-Modus ({ rackIds, reload }). `keep` trägt Auswahl und Meldung über das Neuladen nach dem Speichern.
async function openPatchBulkDialog(ctx, keep = {}) {
  if (!meState.canWrite) return;
  const customerId = patchUi.customerId;
  if (!customerId) return;
  await patchLoadGraph(customerId);
  const g = patchUi.graph;
  const B = window.dokuRackBulk;
  const M = window.dokuRackModel;
  const C = window.dokuRackCables;
  const { isPlanned } = window.dokuRackPatch;
  const all = [...g.devices.values()].filter((d) => B.dataPorts(d).length).sort((a, b) => isPlanned(a) - isPlanned(b)); // zuerst, was schon steht
  if (all.length < 2) {
    stackDialog.notice("Dafür braucht es mindestens zwei Geräte mit Anschlüssen, z. B. ein Patchfeld und einen Switch.");
    return;
  }
  const here = (d) => !ctx.rackIds || ctx.rackIds.includes(d.rack_id);
  const hasFree = (d) => B.dataPorts(d).some((p) => window.dokuRackPatch.isOpen(g, p.id));
  const pick = (type, not) =>
    all.find((d) => d !== not && here(d) && d.type === type && hasFree(d)) || all.find((d) => d !== not && d.type === type && hasFree(d)) || all.find((d) => d !== not && d.type === type);
  const first = g.devices.get(keep.devA) || pick("patchpanel") || all[0];
  const second = g.devices.get(keep.devB) || pick("switch", first) || all.find((d) => d !== first);
  const st = {
    tab: keep.tab || "click",
    dev: { a: first.id, b: second.id },
    sel: null, // { side, portId }
    lastB: null,
    staged: [], // [{ a, b }]
    csv: "",
    status: keep.status || "",
    plan: keep.plan ?? patchUi.plan,
  };
  const d = patchDefaults();
  const defaults = { purpose: d.purpose, cable_color: d.cable_color, cable_type: d.cable_type };
  const estimate = d.length === "auto" ? (a, b) => window.dokuRackPatch.estimateLengthCm(patchPortLocation(a), patchPortLocation(b)) : d.length === "none" ? null : () => Number(d.length);
  const lengthWord = d.length === "auto" ? "Länge geschätzt" : d.length === "none" ? "ohne Länge" : C.lengthText(Number(d.length));
  // Vorgemerktes ist noch nicht gespeichert: vor dem Schließen (Knopf, Esc, Klick daneben) nachfragen.
  let done = false;
  const beforeClose = () => {
    const n = st.staged.length;
    if (done || !(n || st.csv.trim())) return true;
    stackDialog.confirm(`${n > 1 ? `${n} vorgemerkte Kabel sind` : n ? "Ein vorgemerktes Kabel ist" : "Die Liste ist"} noch nicht gespeichert.`, { title: "Ohne Speichern schließen?", confirmLabel: "Verwerfen" }).then((ok) => {
      if (!ok) return;
      done = true;
      closeDialog();
    });
    return false;
  };
  const defaultsText = [M.PURPOSE_LABELS[d.purpose], window.dokuRackPatch.colorLabel(d.cable_color), d.cable_type, lengthWord].filter(Boolean).join(" · ");

  openDialog(`
    <h2>Viele Kabel stecken</h2>
    <p class="muted">Erst vormerken, dann alles in einem Schritt speichern – alle Kabel oder keins. Vorgaben für Felder ohne Angabe: ${escapeHtml(defaultsText)} (änderbar im Patch-Modus unter „Nächstes Kabel“).</p>
    <div class="segmented bulk-tabs" role="group" aria-label="Eingabe">
      <button type="button" class="seg-btn" data-bulk-tab="click">Anklicken</button>
      <button type="button" class="seg-btn" data-bulk-tab="csv">Liste / CSV</button>
    </div>
    <div data-bulk-pane="click">
      <div class="bulk-cols">
        ${["a", "b"]
          .map(
            (side) => `<section class="bulk-col" data-bulk-side="${side}">
          <label class="field"><span>${side === "a" ? "Von (z. B. Patchfeld)" : "Nach (z. B. Switch)"}</span><select data-bulk-dev="${side}">${bulkDeviceOptions(st.dev[side])}</select></label>
          <div data-bulk-ports="${side}"></div>
        </section>`
          )
          .join("")}
      </div>
      <p class="patch-status bulk-status" role="status" aria-live="polite" data-bulk-status></p>
      <div class="cluster">
        <button type="button" class="btn btn-secondary btn-sm" data-bulk-next>Nächstes Paar</button>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk-fill>Der Reihe nach auffüllen</button>
        <button type="button" class="btn btn-ghost btn-sm" data-bulk-clear>Vormerkungen leeren</button>
      </div>
    </div>
    <div data-bulk-pane="csv" hidden>
      <p class="text-sm">Eine Zeile je Kabel. Spalten: <strong>Von Gerät, Von Port, Nach Gerät, Nach Port</strong>; dazu nach Wunsch Von Schrank, Nach Schrank, Zweck, Farbe, Kabelart, Länge, VLAN, Notiz, Kabelnummer. Die Namen müssen so heißen wie in der Doku. Getrennt mit Semikolon, Komma oder Tab — eine aus Excel kopierte Tabelle lässt sich direkt einfügen.</p>
      <div class="cluster">
        <button type="button" class="btn btn-secondary btn-sm" data-bulk-template>Vorlage herunterladen</button>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk-file-btn>CSV-Datei wählen …</button>
        <input type="file" accept=".csv,.txt,text/csv,text/plain" data-bulk-file hidden>
      </div>
      <label class="field"><span>Liste</span><textarea data-bulk-text rows="7" spellcheck="false" placeholder="Von Gerät;Von Port;Nach Gerät;Nach Port&#10;Patchfeld A;1;Switch 1;1"></textarea></label>
      <details class="fold is-plain">
        <summary>Geräte dieses Kunden (Namen zum Abschreiben)</summary>
        <div class="table-scroll"><table class="data-table"><thead><tr><th>Schrank</th><th>Gerät</th><th>Anschlüsse frei</th></tr></thead><tbody>
          ${B.deviceRows(g).map((r) => `<tr><td>${escapeHtml(r.rack)}</td><td>${escapeHtml(r.name)}</td><td>${r.free} von ${r.total}</td></tr>`).join("")}
        </tbody></table></div>
      </details>
    </div>
    <div data-bulk-preview aria-live="polite"></div>
    <label class="check" data-bulk-skip-row hidden><input type="checkbox" data-bulk-skip> Zeilen mit Fehler auslassen</label>
    <label class="check" data-bulk-ack-row hidden><input type="checkbox" data-bulk-ack> Hinweise gelesen, trotzdem weiter</label>
    <div data-bulk-plan></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" data-bulk-close>Schließen</button>
      <button type="button" class="btn btn-primary" data-bulk-go disabled>Kabel stecken</button>
    </div>`, { wide: true, beforeClose });

  const root = dialogContent;
  const q = (sel) => root.querySelector(sel);
  const preview = q("[data-bulk-preview]");
  const go = q("[data-bulk-go]");
  const ack = q("[data-bulk-ack]");
  const skip = q("[data-bulk-skip]");
  const textarea = q("[data-bulk-text]");
  let checked = [];

  const stagedOf = (portId) => st.staged.findIndex((p) => p.a === portId || p.b === portId);
  // Für die Vorschläge zählen auch reservierte und defekte als vergeben; einen reservierten kann man trotzdem anklicken.
  const taken = (portId) => !window.dokuRackPatch.isOpen(g, portId) || stagedOf(portId) >= 0;
  const devOf = (side) => g.devices.get(st.dev[side]);

  // Vorschlag für „Nächstes Paar": gewählter Anschluss links und der nächste freie rechts hinter dem zuletzt gesteckten.
  const suggestion = () => {
    if (st.dev.a === st.dev.b) return null;
    // Die Gegenseite bleibt bei der Art des gewählten Anschlusses (Kupfer zu Kupfer); erst wenn davon nichts mehr frei
    // ist, kommt ein Anschluss anderer Art in Frage – die Prüfung zeigt dann den Hinweis.
    const free = (side, after, kind) => B.nextFree(devOf(side), after, taken, kind) || B.nextFree(devOf(side), null, taken, kind);
    if (st.sel && st.sel.side === "b") {
      const b = st.sel.portId;
      const a = free("a", null, B.kindOfPort(devOf("b"), b)) || free("a", null, null);
      return a ? { a, b } : null;
    }
    const a = st.sel ? st.sel.portId : B.nextFree(devOf("a"), null, taken);
    if (!a) return null;
    const b = free("b", st.lastB, B.kindOfPort(devOf("a"), a)) || free("b", st.lastB, null);
    return b ? { a, b } : null;
  };

  const portsHtml = (side) => {
    const dev = devOf(side);
    const sug = suggestion();
    return `<div class="patch-pick-grid bulk-grid">${B.dataPorts(dev)
      .map((p) => {
        const conn = g.connByPort.get(p.id);
        const si = stagedOf(p.id);
        const selected = st.sel && st.sel.portId === p.id;
        const hinted = !selected && sug && sug[side] === p.id && si < 0 && !conn;
        const state = conn ? "belegt" : si >= 0 ? "passend" : selected ? "gewaehlt" : "frei";
        const mark = window.dokuRackPatch.markOf(p);
        const word = conn ? (conn.planned ? "geplant" : "belegt") : si >= 0 ? `Nr. ${si + 1}` : selected ? "gewählt" : hinted ? "nächster" : mark || "frei";
        const other = conn ? (conn.port_a_id === p.id ? conn.port_b_id : conn.port_b_id === p.id ? conn.port_a_id : null) : null;
        const title = conn ? `belegt → ${B.portText(g, other)}` : si >= 0 ? "vorgemerkt — Klick nimmt die Vormerkung zurück" : selected ? "gewählt — jetzt den Anschluss auf der anderen Seite wählen" : window.dokuRackPatch.markText(p) || "frei";
        return `<button type="button" class="btn patch-pick pt pt-${state}${hinted ? " is-hint" : ""}" data-bulk-port="${p.id}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${M.portDisplay(p, dev)} — ${title}`)}"${conn ? ' aria-disabled="true"' : ""}>
          <span class="patch-pick-name">${escapeHtml(M.portShort(p, dev))}</span><span class="patch-pick-word">${escapeHtml(word)}</span></button>`;
      })
      .join("")}</div>`;
  };

  const rowsHtml = () => {
    const sum = B.summary(checked);
    if (!checked.length) return "";
    const csv = st.tab === "csv";
    const head = `<p><strong>${sum.ok} Kabel bereit</strong>${sum.bad ? ` · <span class="st-danger">✕ ${sum.bad} mit Fehler</span>` : ""}${sum.warn ? ` · ! ${sum.warn} mit Hinweis` : ""}${sum.exists ? ` · = ${sum.exists} schon eingetragen (werden übersprungen)` : ""}</p>`;
    // Fehler zuerst, dann Hinweise, dann der Rest; die Nummer bleibt die der Liste.
    const rank = (x) => (!x.op && !x.exists ? 0 : x.warnings.length ? 1 : x.exists ? 3 : 2);
    const ordered = checked.map((x, i) => ({ x, i })).sort((p, r) => rank(p.x) - rank(r.x) || p.i - r.i);
    return `${head}<div class="table-scroll bulk-table"><table class="data-table"><thead><tr><th>${csv ? "Zeile" : "Nr."}</th><th>Von</th><th>Nach</th><th>Kabel</th><th>Prüfung</th>${csv ? "" : "<th><span class=\"sr-only\">Entfernen</span></th>"}</tr></thead><tbody>
      ${ordered
        .map(({ x, i }) => {
          const from = x.aText || [x.fromRack, x.fromDev, x.fromPort].filter(Boolean).join(" › ");
          const to = x.bText || [x.toRack, x.toDev, x.toPort].filter(Boolean).join(" › ");
          const op = x.op;
          const purpose = op ? M.PURPOSE_LABELS[op.purpose || "daten"] : "";
          const facts = op ? [op.cable_no ? `Nr. ${op.cable_no}` : "", purpose, window.dokuRackPatch.colorLabel(op.cable_color), op.cable_type, op.length_cm ? C.lengthText(op.length_cm) : "", op.vlan ? `VLAN ${op.vlan}` : ""].filter(Boolean).join(" · ") : "";
          const check = x.exists ? "= schon eingetragen" : !op ? `✕ ${escapeHtml(x.errors.join(" "))}` : x.warnings.length ? `! ${escapeHtml(x.warnings.join(" "))}` : "✓ passt";
          return `<tr class="${!op && !x.exists ? "is-error" : ""}"><td>${csv ? x.line : i + 1}</td><td>${escapeHtml(from)}</td><td>${escapeHtml(to)}</td><td>${escapeHtml(facts)}</td><td>${check}</td>${csv ? "" : `<td><button type="button" class="btn btn-ghost btn-sm" data-bulk-drop="${i}" aria-label="Vormerkung ${i + 1} entfernen" title="Vormerkung entfernen">✕</button></td>`}</tr>`;
        })
        .join("")}</tbody></table></div>`;
  };

  let tableError = "";
  const recheck = () => {
    tableError = "";
    if (st.tab === "csv") {
      const table = B.readTable(st.csv);
      tableError = table.error;
      checked = table.error ? [] : B.resolveRows(g, table.rows, { defaults, estimate });
    } else checked = B.checkItems(g, st.staged.map((p) => ({ ...p })), { defaults, estimate });
  };

  const draw = () => {
    recheck();
    root.querySelectorAll("[data-bulk-tab]").forEach((b) => {
      const on = b.dataset.bulkTab === st.tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    root.querySelectorAll("[data-bulk-pane]").forEach((p) => (p.hidden = p.dataset.bulkPane !== st.tab));
    if (st.tab === "click") {
      for (const side of ["a", "b"]) q(`[data-bulk-ports="${side}"]`).innerHTML = portsHtml(side);
      const sug = suggestion();
      const same = st.dev.a === st.dev.b;
      q("[data-bulk-next]").disabled = !sug;
      q("[data-bulk-next]").textContent = sug ? `Nächstes Paar: ${M.portShort(g.ports.get(sug.a).port, devOf("a"))} → ${M.portShort(g.ports.get(sug.b).port, devOf("b"))}` : "Nächstes Paar";
      q("[data-bulk-fill]").disabled = !sug;
      q("[data-bulk-clear]").disabled = !st.staged.length;
      q("[data-bulk-status]").textContent = same
        ? "Bitte zwei verschiedene Geräte wählen."
        : st.status || (st.sel ? `${B.portText(g, st.sel.portId)} gewählt — jetzt den Anschluss auf der anderen Seite anklicken.` : "Anschluss links anklicken, dann rechts — das Kabel ist vorgemerkt, noch nicht gespeichert.");
    }
    const sum = B.summary(checked);
    preview.innerHTML = `${tableError ? `<p class="form-error">! ${escapeHtml(tableError)}</p>` : ""}${rowsHtml()}`;
    const csv = st.tab === "csv";
    q("[data-bulk-skip-row]").hidden = !(csv && sum.bad > 0 && sum.ok > 0);
    q("[data-bulk-ack-row]").hidden = !sum.warn;
    // An einem geplanten Gerät steht statt des Schalters da, warum das Kabel nur geplant ist.
    q("[data-bulk-plan]").innerHTML = rackPlanCableFieldHtml(csv ? [] : ["a", "b"].map((side) => B.dataPorts(devOf(side))[0].id), st.plan);
    const blocked = sum.bad > 0 && !(csv && skip.checked);
    go.disabled = !sum.ok || blocked || (sum.warn > 0 && !ack.checked);
    go.textContent = `${sum.ok ? `${sum.ok} ` : ""}Kabel ${st.plan ? "planen" : patchVerb(checked.filter((x) => x.op).map((x) => x.op))}`;
  };

  const stage = (a, b) => {
    st.staged.push({ a, b });
    st.lastB = b;
    // Links geht es von selbst weiter: der nächste freie ist gewählt, rechts genügt dann ein Klick je Kabel.
    const next = B.nextFree(devOf("a"), a, taken);
    st.sel = next ? { side: "a", portId: next } : null;
    st.status = `Vorgemerkt: ${B.portText(g, a)} → ${B.portText(g, b)}.${next ? "" : " Links ist kein Anschluss mehr frei."}`;
  };

  root.addEventListener("click", (ev) => {
    const tab = ev.target.closest("[data-bulk-tab]");
    if (tab) {
      st.tab = tab.dataset.bulkTab;
      ack.checked = false;
      return draw();
    }
    const drop = ev.target.closest("[data-bulk-drop]");
    if (drop) {
      st.staged.splice(Number(drop.dataset.bulkDrop), 1);
      st.lastB = null;
      st.status = "Vormerkung entfernt.";
      return draw();
    }
    const btn = ev.target.closest("[data-bulk-port]");
    if (!btn) return;
    const portId = Number(btn.dataset.bulkPort);
    const side = btn.closest("[data-bulk-side]").dataset.bulkSide;
    const conn = g.connByPort.get(portId);
    if (conn) {
      const other = conn.port_a_id === portId ? conn.port_b_id : conn.port_a_id;
      st.status = `${B.portText(g, portId)} ist belegt (→ ${B.portText(g, other)}).`;
    } else if (window.dokuRackPatch.markOf(g.ports.get(portId).port) === "defekt") {
      st.status = `${B.portText(g, portId)}: ${window.dokuRackPatch.markText(g.ports.get(portId).port)}.`;
    } else if (stagedOf(portId) >= 0) {
      st.staged.splice(stagedOf(portId), 1);
      st.lastB = null;
      st.status = "Vormerkung entfernt.";
    } else if (st.dev.a === st.dev.b) {
      st.status = "";
    } else if (st.sel && st.sel.side !== side) {
      if (side === "b") stage(st.sel.portId, portId);
      else stage(portId, st.sel.portId);
    } else if (st.sel && st.sel.portId === portId) {
      st.sel = null;
      st.status = "";
    } else {
      st.sel = { side, portId };
      st.status = "";
    }
    draw();
    root.querySelector(`[data-bulk-port="${portId}"]`)?.focus({ preventScroll: true });
  });

  root.querySelectorAll("[data-bulk-dev]").forEach((sel) =>
    sel.addEventListener("change", () => {
      st.dev[sel.dataset.bulkDev] = Number(sel.value);
      st.sel = null;
      st.lastB = null;
      st.status = "";
      draw();
    })
  );
  q("[data-bulk-next]").addEventListener("click", () => {
    const sug = suggestion();
    if (!sug) return;
    stage(sug.a, sug.b);
    draw();
    q("[data-bulk-next]").focus({ preventScroll: true });
  });
  q("[data-bulk-fill]").addEventListener("click", () => {
    const sug = suggestion();
    if (!sug) return;
    const room = B.MAX_ROWS - st.staged.length;
    const pairs = B.fillPairs(devOf("a"), devOf("b"), sug.a, sug.b, taken, room);
    for (const p of pairs) st.staged.push(p);
    st.sel = null;
    st.lastB = pairs.length ? pairs[pairs.length - 1].b : st.lastB;
    st.status = pairs.length ? `${pairs.length} Kabel der Reihe nach vorgemerkt (${B.portText(g, pairs[0].a)} → ${B.portText(g, pairs[0].b)} und folgende).` : "Hier ist nichts mehr frei.";
    draw();
  });
  q("[data-bulk-clear]").addEventListener("click", () => {
    st.staged = [];
    st.sel = null;
    st.lastB = null;
    st.status = "Vormerkungen geleert.";
    draw();
  });

  textarea.addEventListener("input", () => {
    st.csv = textarea.value;
    draw();
  });
  q("[data-bulk-template]").addEventListener("click", () => bulkDownload("Kabel-Vorlage.csv", B.templateCsv(g)));
  q("[data-bulk-file-btn]").addEventListener("click", () => q("[data-bulk-file]").click());
  q("[data-bulk-file]").addEventListener("change", async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    if (file.size > 400000) {
      stackDialog.warn("Die Datei ist zu groß für eine Kabelliste.");
      return;
    }
    // Excel speichert „CSV (Trennzeichen-getrennt)" in Windows-1252: an kaputten Umlauten erkennen und neu lesen.
    const buf = await file.arrayBuffer();
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.includes("\ufffd")) text = new TextDecoder("windows-1252").decode(buf);
    textarea.value = text;
    st.csv = text;
    draw();
  });
  q("[data-bulk-plan]").addEventListener("change", (ev) => {
    st.plan = ev.target.checked;
    draw();
    q("[data-bulk-plan] input")?.focus({ preventScroll: true });
  });
  ack.addEventListener("change", draw);
  skip.addEventListener("change", draw);
  q("[data-bulk-close]").addEventListener("click", closeDialog);

  go.addEventListener("click", async () => {
    if (go.disabled) return;
    const ops = checked.filter((x) => x.op).map((x) => ({ ...x.op, ...(st.plan ? { planned: true } : {}) }));
    if (!ops.length) return;
    go.disabled = true;
    const res = await patchRun(customerId, ops, { label: `Viele Kabel ${st.plan ? "planen" : "stecken"} (${ops.length} Kabel)`, confirmed: ack.checked });
    if (!res) {
      go.disabled = false;
      return;
    }
    const sum = B.summary(checked);
    const text = `${ops.length} Kabel ${patchRowWord(res)}${sum.exists ? `, ${sum.exists} ${sum.exists === 1 ? "war" : "waren"} schon eingetragen` : ""}${st.tab === "csv" && sum.bad ? `, ${sum.bad} ${sum.bad === 1 ? "Zeile" : "Zeilen"} mit Fehler ausgelassen` : ""}.`;
    patchUi.status = `${text} Strg+Z im Patch-Modus nimmt alle zurück.`;
    done = true;
    closeDialog();
    await ctx.reload();
    // Zum Anklicken bleibt der Dialog offen (nächstes Patchfeld); nach einer Liste ist man fertig.
    if (st.tab === "click") openPatchBulkDialog(ctx, { devA: st.dev.a, devB: st.dev.b, plan: st.plan, tab: "click", status: `${text} Weiter mit dem nächsten Gerät oder schließen.` });
    else stackDialog.notice(text);
  });

  draw();
}
