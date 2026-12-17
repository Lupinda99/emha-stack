// Einsatzprotokoll (Vorbild Altsystem Docbee, Knopf „Protokoll anlegen" in der Ticketakte).
//
// Ein Protokoll ist ein unveränderlicher Schnappschuss eines Einsatzes: ausgewählte Tätigkeiten und
// Materialien, Checkliste, Ergebnis — und die Unterschrift des Kunden, am Tablet oder Handy direkt
// ins Feld gezeichnet. Wird VOR app.js geladen und definiert nur Funktionen; die Hilfsfunktionen aus
// app.js (api, escapeHtml, openDialog, field, …) werden erst beim Aufruf gebraucht (wie materials.js).
//
// Keine Inline-Skripte, keine Emojis; Status „unterschrieben" immer mit Zeichen UND Wort.

/* eslint-disable no-unused-vars */

// Grenze wie auf dem Server (200 KB PNG) — als data-URL-Länge, base64 macht daraus gut 4/3.
const PROTOCOL_SIG_MAX_CHARS = Math.ceil((200 * 1024 * 4) / 3) + 32;

// --- Karte in der Ticketakte ------------------------------------------------------------------
function protocolsTableHtml(list) {
  if (!list.length) return `<p class="muted act-empty">Noch kein Protokoll angelegt.</p>`;
  return `<div class="table-wrap"><table class="data-table is-cards act-table" id="prot-table"><caption class="sr-only">Einsatzprotokolle</caption>
    <thead><tr><th scope="col">Nr.</th><th scope="col">Arbeitsdatum</th><th scope="col">Techniker</th><th scope="col">Unterschrift</th><th scope="col" class="no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${list.map((p) => `<tr>
      <td data-label="Nr." class="mono prot-label">${escapeHtml(p.label)}</td>
      <td data-label="Arbeitsdatum">${fmtDay(p.workDate)}</td>
      <td data-label="Techniker">${escapeHtml(p.technician || "—")}</td>
      <td data-label="Unterschrift">${p.signed
        ? `<span class="badge badge-ok">${CHECK_ICON} unterschrieben</span>${p.signerName ? ` <span class="muted">${escapeHtml(p.signerName)}</span>` : ""}`
        : `<span class="badge">${X_ICON} ohne Unterschrift</span>`}</td>
      <td class="no-print prot-actions">
        <a class="btn btn-ghost btn-sm" href="/api/protocols/${p.id}/pdf" download>${DOWNLOAD_ICON} PDF<span class="sr-only"> ${escapeHtml(p.label)}</span></a>
        ${can("tickets.protokolle-loeschen") ? `<button type="button" class="btn btn-ghost btn-sm" data-prot-del="${p.id}">${TRASH_ICON} Löschen<span class="sr-only"> ${escapeHtml(p.label)}</span></button>` : ""}
      </td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function protocolsCardHtml(t) {
  const list = t.protocols || [];
  return `<section class="card" id="protocols" data-fold="protocols" data-fold-default="closed" aria-labelledby="h-prot">
    <div class="card-head"><h2 class="card-title" id="h-prot">Protokolle <span class="muted">(${list.length})</span></h2>
      <button type="button" class="btn btn-ghost btn-sm no-print" id="prot-add" title="Protokoll anlegen">${PLUS_ICON}<span class="prot-add-label"> Protokoll anlegen</span></button>
    </div>
    ${protocolsTableHtml(list)}
    <p class="field-error form-error" id="prot-error" hidden></p>
  </section>`;
}

function wireProtocolsCard(t, { onSaved }) {
  const section = document.getElementById("protocols");
  if (!section) return;
  section.querySelector("#prot-add")?.addEventListener("click", () => openProtocolDialog(t, onSaved));
  section.addEventListener("click", async (ev) => {
    const del = ev.target.closest("[data-prot-del]");
    if (!del) return;
    const p = (t.protocols || []).find((x) => String(x.id) === del.dataset.protDel);
    if (!p) return;
    if (!(await confirmDialog(`Einsatzprotokoll ${p.label} endgültig löschen? Das Löschen steht danach im Verlauf des Tickets; die Nummer wird nicht neu vergeben.`))) return;
    try {
      await api(`/api/protocols/${p.id}`, { method: "DELETE" });
      flash(`Einsatzprotokoll ${p.label} gelöscht.`);
      onSaved();
    } catch (err) {
      const el = document.getElementById("prot-error");
      if (el) stackDialog.fieldError(el.parentElement, err.message);
      else stackDialog.error(err.message);
    }
  });
}

// Verlaufstext (von eventTextFor in app.js aufgerufen).
function protocolEventText(e) {
  const p = e.payload || {};
  if (e.kind === "protocol_created") {
    const how = p.signed ? `unterschrieben${p.signerName ? ` von ${p.signerName}` : ""}` : "ohne Unterschrift";
    return `Einsatzprotokoll Nr. ${p.number} angelegt (${fmtDay(p.workDate)}, ${how})`;
  }
  if (e.kind === "protocol_deleted") return `Einsatzprotokoll Nr. ${p.number} gelöscht`;
  return e.kind;
}

// --- Unterschriftsfeld ------------------------------------------------------------------------
// Pointer Events decken Maus, Finger und Stift mit EINEM Pfad ab. Die Striche werden als Punkte in
// relativen Koordinaten (0..1) gemerkt: dreht jemand das Tablet, wird das Feld neu vermessen und
// die Unterschrift neu gezeichnet statt abgeschnitten. Die Farbe auf dem Bildschirm folgt dem Theme
// (CSS `color` des Canvas), das PNG für das PDF ist immer schwarze Tinte auf transparentem Grund.
function createSignaturePad(canvas, { onChange } = {}) {
  const strokes = [];
  let current = null;
  let disabled = false;

  function ctxFor(target, scaleX, scaleY, color, width) {
    const ctx = target.getContext("2d");
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    return { ctx, scaleX, scaleY };
  }

  function drawStroke({ ctx, scaleX, scaleY }, s) {
    if (!s.length) return;
    if (s.length === 1) {
      ctx.beginPath();
      ctx.arc(s[0][0] * scaleX, s[0][1] * scaleY, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(s[0][0] * scaleX, s[0][1] * scaleY);
    for (let i = 1; i < s.length; i += 1) ctx.lineTo(s[i][0] * scaleX, s[i][1] * scaleY);
    ctx.stroke();
  }

  function screenCtx() {
    const dpr = window.devicePixelRatio || 1;
    return ctxFor(canvas, canvas.width, canvas.height, getComputedStyle(canvas).color, 2.4 * dpr);
  }

  function redraw() {
    const c = screenCtx();
    c.ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes) drawStroke(c, s);
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    redraw();
  }

  function point(ev) {
    const r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))];
  }

  canvas.addEventListener("pointerdown", (ev) => {
    if (disabled || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    ev.preventDefault();
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* ältere Browser: geht ohne */ }
    current = [point(ev)];
    strokes.push(current);
    drawStroke(screenCtx(), current);
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!current) return;
    ev.preventDefault();
    const events = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [ev];
    const from = current.length - 1;
    for (const e of events.length ? events : [ev]) current.push(point(e));
    drawStroke(screenCtx(), current.slice(from));
  });
  const end = () => {
    if (!current) return;
    current = null;
    if (onChange) onChange();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("lostpointercapture", end);

  const observer = "ResizeObserver" in window ? new ResizeObserver(() => resize()) : null;
  if (observer) observer.observe(canvas);
  else window.addEventListener("resize", resize);
  resize();

  return {
    isEmpty: () => strokes.length === 0,
    clear() {
      strokes.length = 0;
      current = null;
      redraw();
      if (onChange) onChange();
    },
    setDisabled(v) { disabled = !!v; },
    // PNG in fester, maßvoller Auflösung (höchstens 900 px breit) — ein Retina-Tablet lieferte sonst
    // unnötig große Bilder, die nur im 260-pt-Feld des PDFs landen.
    toPng() {
      const r = canvas.getBoundingClientRect();
      const factor = Math.min(1.5, 900 / Math.max(1, r.width));
      const out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(r.width * factor));
      out.height = Math.max(1, Math.round(r.height * factor));
      const c = ctxFor(out, out.width, out.height, "#000", 2.4 * factor);
      for (const s of strokes) drawStroke(c, s);
      return out.toDataURL("image/png");
    },
    destroy() {
      if (observer) observer.disconnect();
      else window.removeEventListener("resize", resize);
    },
  };
}

// --- Dialog „Protokoll anlegen" --------------------------------------------------------------
function protocolEntryLabel(e) {
  const parts = [fmtDay(e.workedOn)];
  if (e.startedAt && e.endedAt) parts.push(`${e.startedAt}–${e.endedAt}`);
  parts.push(`${fmtHm(e.minutes)} h`, e.activityType);
  if (e.km) parts.push(`${String(e.km).replace(".", ",")} km`);
  return `${parts.join(" · ")} — ${e.description || "ohne Beschreibung"}`;
}

function protocolMaterialLabel(m) {
  return `${m.usedOn ? `${fmtDay(m.usedOn)} · ` : ""}${fmtQty(m.quantity)} ${m.unit} ${m.name}${m.serialNo ? ` · SN ${m.serialNo}` : ""}`;
}

function protocolPickHtml(kind, items, labelFn, emptyText) {
  if (!items.length) return `<p class="muted">${emptyText}</p>`;
  return `<div class="prot-pick">${items.map((x) => `<label class="check-line prot-pick-item">
    <input type="checkbox" data-prot-${kind}="${x.id}"><span>${escapeHtml(labelFn(x))}</span>
  </label>`).join("")}</div>`;
}

function openProtocolDialog(t, onSaved) {
  const entries = t.timeEntries || [];
  const materials = t.materials || [];
  const overlay = openDialog(`
    <h2>Protokoll anlegen</h2>
    <p class="muted">${escapeHtml(`${t.label} · ${t.title}`)}${t.customerName ? ` · ${escapeHtml(t.customerName)}` : ""}</p>
    <form id="prot-form" class="stack" novalidate>
      ${field(`<label for="prot-date">Arbeitsdatum</label>`, `<input id="prot-date" type="date" required value="${todayIso()}">`, `<span class="hint">Wählt die Tätigkeiten und Materialien dieses Tages vor.</span>`)}
      <fieldset class="field-group prot-group"><legend>Tätigkeiten</legend>
        ${protocolPickHtml("entry", entries, protocolEntryLabel, "Noch keine Tätigkeit erfasst.")}
      </fieldset>
      <fieldset class="field-group prot-group"><legend>Materialien</legend>
        ${protocolPickHtml("mat", materials, protocolMaterialLabel, "Noch kein Material erfasst.")}
      </fieldset>
      ${field(`<label for="prot-result">Ergebnis / Bemerkung</label>`, `<textarea id="prot-result" rows="4" maxlength="5000" placeholder="Was wurde erledigt, was ist offen?"></textarea>`)}
      <fieldset class="field-group prot-group"><legend>Unterschrift</legend>
        ${field(`<label for="prot-signer">Name des Unterzeichners</label>`, `<input id="prot-signer" maxlength="200" autocomplete="name" value="${escapeHtml(t.reporterName || "")}">`)}
        <div class="sig-pad" id="prot-sig-pad">
          <canvas id="prot-sig" class="sig-canvas" role="img" aria-label="Unterschriftsfeld: mit Finger, Stift oder Maus unterschreiben"></canvas>
          <span class="sig-hint" id="prot-sig-hint" aria-hidden="true">Hier unterschreiben</span>
        </div>
        <div class="sig-tools">
          <button type="button" class="btn btn-ghost btn-sm" id="prot-sig-clear">${X_ICON} Löschen</button>
          <label class="switch-line"><input type="checkbox" id="prot-nosig"> ohne Unterschrift speichern</label>
        </div>
      </fieldset>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><span class="autosave-status" id="prot-draft-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="button" class="btn btn-ghost" id="dlg-cancel">Verwerfen</button><button type="submit" class="btn btn-primary">Protokoll speichern</button></div>
    </form>
  `);
  // is-wide bleibt hier bewusst (anders als die übrigen Dialoge): nur 3 echte .field (Datum,
  // Ergebnis, Unterzeichner) unter dem form-grid-Schwellwert von 5, aber Checklisten und
  // Unterschriftsfeld brauchen trotzdem Breite.
  overlay.querySelector(".dialog-card").classList.add("is-wide", "prot-dialog");

  // Vorauswahl: alles vom Arbeitsdatum; Material ohne Datum gehört zu keinem anderen Tag und zählt
  // mit (dieselbe Regel wie auf dem Server, wenn keine Auswahl mitkommt).
  const dateInput = overlay.querySelector("#prot-date");
  const preselect = () => {
    const day = dateInput.value;
    overlay.querySelectorAll("[data-prot-entry]").forEach((cb) => {
      const e = entries.find((x) => String(x.id) === cb.dataset.protEntry);
      cb.checked = !!e && e.workedOn === day;
    });
    overlay.querySelectorAll("[data-prot-mat]").forEach((cb) => {
      const m = materials.find((x) => String(x.id) === cb.dataset.protMat);
      cb.checked = !!m && (!m.usedOn || m.usedOn === day);
    });
  };
  preselect();
  dateInput.addEventListener("change", preselect);

  // Ein Protokoll ist ein unveränderlicher, unterschriebener Schnappschuss und wird deshalb nie
  // von selbst angelegt. Ergebnis, Unterzeichner und Arbeitsdatum bleiben aber als Entwurf in
  // diesem Browser-Tab erhalten (sessionStorage, pro Ticket: Kundendaten, keine Dauerablage), damit
  // ein Neuladen oder Seitenwechsel nichts kostet.
  // Unterschrift und Auswahl werden bewusst nicht gesichert: die Auswahl folgt dem Datum, die
  // Unterschrift gehört nur in das Protokoll, das sie auch bestätigt.
  const defaultSigner = t.reporterName || "";
  const draft = wireDraft(overlay.querySelector("#prot-form"), `tickets.protdraft.${t.id}`, {
    statusEl: overlay.querySelector("#prot-draft-status"),
    store: sessionStorage,
    collect: () => ({
      date: dateInput.value,
      result: overlay.querySelector("#prot-result").value,
      signer: overlay.querySelector("#prot-signer").value,
    }),
    isEmpty: (v) => !v.result.trim() && v.signer === defaultSigner && v.date === todayIso(),
  });
  const restored = draft.read();
  if (restored) {
    if (restored.date) dateInput.value = restored.date;
    overlay.querySelector("#prot-result").value = restored.result || "";
    overlay.querySelector("#prot-signer").value = restored.signer || "";
    preselect();
    setAutosaveStatus(overlay.querySelector("#prot-draft-status"), "saved", "Entwurf wiederhergestellt ✓");
  }
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => draft.clear());

  const padEl = overlay.querySelector("#prot-sig-pad");
  const hint = overlay.querySelector("#prot-sig-hint");
  const pad = createSignaturePad(overlay.querySelector("#prot-sig"), {
    onChange: () => { hint.hidden = !pad.isEmpty(); },
  });
  overlay.querySelector("#prot-sig-clear").addEventListener("click", () => pad.clear());
  const noSig = overlay.querySelector("#prot-nosig");
  noSig.addEventListener("change", () => {
    pad.setDisabled(noSig.checked);
    padEl.classList.toggle("is-disabled", noSig.checked);
    overlay.querySelector("#prot-sig-clear").disabled = noSig.checked;
    hint.textContent = noSig.checked ? "ohne Unterschrift" : "Hier unterschreiben";
    hint.hidden = !noSig.checked && !pad.isEmpty();
  });

  // Aufräumen, wie auch immer der Dialog zugeht (Knopf, Escape, Klick daneben).
  const baseRemove = overlay.remove;
  let afterClose = null;
  overlay.remove = () => {
    pad.destroy();
    baseRemove();
    if (afterClose) { const fn = afterClose; afterClose = null; fn(); }
  };

  wireDialogForm(overlay, "#prot-form", async () => {
    const workDate = dateInput.value;
    if (!workDate) { stackDialog.fieldError(overlay, "Arbeitsdatum erforderlich"); return; }
    const signerName = overlay.querySelector("#prot-signer").value.trim();
    let signaturePng = null;
    if (!noSig.checked) {
      if (pad.isEmpty()) { stackDialog.fieldError(overlay, "Bitte unterschreiben lassen — oder „ohne Unterschrift speichern“ wählen."); return; }
      if (!signerName) { stackDialog.fieldError(overlay, "Name des Unterzeichners erforderlich"); return; }
      signaturePng = pad.toPng();
      if (signaturePng.length > PROTOCOL_SIG_MAX_CHARS) { stackDialog.fieldError(overlay, "Die Unterschrift ist zu groß. Bitte löschen und neu unterschreiben."); return; }
    }
    const body = {
      workDate,
      entryIds: [...overlay.querySelectorAll("[data-prot-entry]:checked")].map((cb) => Number(cb.dataset.protEntry)),
      materialIds: [...overlay.querySelectorAll("[data-prot-mat]:checked")].map((cb) => Number(cb.dataset.protMat)),
      result: overlay.querySelector("#prot-result").value.trim() || null,
      signerName: signerName || null,
      signaturePng,
    };
    const saved = await api(`/api/tickets/${t.id}/protocols`, { method: "POST", body });
    draft.clear();
    // Nach dem Speichern: im selben Dialog den PDF-Link anbieten — vor Ort will man das Dokument
    // meist gleich zeigen oder weitergeben. Die Akte baut sich beim Schließen neu auf.
    afterClose = () => { flash(`Einsatzprotokoll ${saved.label} angelegt.`); onSaved(); };
    overlay.querySelector("h2").textContent = `Protokoll ${saved.label} angelegt`;
    overlay.querySelector("#prot-form").outerHTML = `<div class="stack prot-done" role="status">
      <p><span class="badge ${signaturePng ? "badge-ok" : ""}">${signaturePng ? `${CHECK_ICON} unterschrieben` : `${X_ICON} ohne Unterschrift`}</span></p>
      <p>Das Protokoll ist gespeichert und lässt sich nicht mehr ändern.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="prot-close">Schließen</button>
        <a class="btn btn-primary" id="prot-pdf" href="${escapeHtml(saved.pdfUrl)}" download>${DOWNLOAD_ICON} PDF herunterladen</a>
      </div>
    </div>`;
    overlay.querySelector("#prot-close").addEventListener("click", () => overlay.remove());
    overlay.querySelector("#prot-pdf").focus();
  });
}
