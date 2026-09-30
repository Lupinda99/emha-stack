// Disposition: die Konfliktlogik der Dispositionstafel, rein und ohne Zeitzone.
//
// Eine Datei für beide Seiten: der Server (lib/dispatch.js, POST /api/dispatch/check) und der
// Browser (public/dispatch.js, Hinweis beim Ziehen) prüfen mit demselben Code, damit die Tafel nie
// etwas anderes sagt als der Server. Alle Zeiten sind ms seit Epoche; die Tage kommen fertig
// berechnet vom Server (Ortszeit des Betriebs), hier wird nirgends nach Uhrzeit gerechnet.
//
// Drei Arten von Hinweis, alle NICHT blockierend (wie Überschneidungen schon immer):
//   ueberschneidung  ein anderer nicht abgesagter Termin derselben Person überlappt
//   abwesend         die Person ist laut „Mein Konto" (profile) abwesend, ggf. mit Vertretung
//   ausserhalb       der Termin liegt (teilweise) außerhalb der Geschäftszeit des SLA-Kalenders,
//                    auf einem Feiertag oder einem freien Tag
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DispatchCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const KINDS = {
    ueberschneidung: "Überschneidung",
    abwesend: "Abwesend",
    ausserhalb: "Außerhalb der Geschäftszeit",
  };

  function pad(n) { return String(n).padStart(2, "0"); }
  // "2026-10-03" → "03.10."
  function shortDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    return m ? `${m[3]}.${m[2]}.` : String(iso || "");
  }

  // Uhrzeit "HH:MM" aus ms — nur für Texte des Servers und der Tests; der Browser übergibt seine
  // eigene Formatierung über `fmtClock`.
  function defaultClock(ts) {
    const d = new Date(ts);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // Vereinigt sich berührende/überlappende Fenster [von, bis) zu einer sortierten Liste.
  function mergeWindows(windows) {
    const list = (windows || []).filter((w) => Array.isArray(w) && w[1] > w[0]).map((w) => [w[0], w[1]]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const w of list) {
      const last = out[out.length - 1];
      if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
      else out.push(w);
    }
    return out;
  }

  // Liegt [startsAt, endsAt) vollständig in den (vereinigten) Fenstern?
  function coveredBy(startsAt, endsAt, windows) {
    let at = startsAt;
    for (const w of mergeWindows(windows)) {
      if (w[1] <= at) continue;
      if (w[0] > at) return false;
      at = w[1];
      if (at >= endsAt) return true;
    }
    return at >= endsAt;
  }

  // ctx = {
  //   appts:    [{ id, username, startsAt, endsAt, status, ticketLabel }]   bekannte Termine
  //   absences: { [username]: { fromMs, toMs, von, bis, vertreter, vertreterName } }
  //   days:     [{ iso, fromMs, toMs, windows: [[von, bis], …], freeLabel }]  Geschäftszeit je Tag
  //   fmtClock: (ts) => "HH:MM"   (optional)
  // }
  // slot = { username, startsAt, endsAt, excludeId }
  // → [{ kind, word, text }]   leer, wenn nichts auffällt.
  function analyze(slot, ctx) {
    const c = ctx || {};
    const clock = c.fmtClock || defaultClock;
    const out = [];
    if (!slot || !(slot.endsAt > slot.startsAt)) return out;

    if (slot.username) {
      const hits = (c.appts || []).filter((a) =>
        a.username === slot.username && a.status !== "abgesagt" && a.id !== slot.excludeId && a.startsAt < slot.endsAt && a.endsAt > slot.startsAt);
      if (hits.length) {
        const list = hits.slice(0, 3).map((a) => `${a.ticketLabel || "Termin"} ${clock(a.startsAt)}–${clock(a.endsAt)}`).join(", ");
        out.push({
          kind: "ueberschneidung", word: KINDS.ueberschneidung, count: hits.length,
          text: `Überschneidung mit ${hits.length === 1 ? "einem Termin" : `${hits.length} Terminen`} (${list}${hits.length > 3 ? ", …" : ""})`,
        });
      }
      const ab = c.absences && c.absences[slot.username];
      if (ab && ab.fromMs < slot.endsAt && ab.toMs > slot.startsAt) {
        const who = ab.vertreterName || ab.vertreter;
        out.push({
          kind: "abwesend", word: KINDS.abwesend,
          text: `Abwesend ${shortDay(ab.von)}–${shortDay(ab.bis)}${who ? `, Vertretung: ${who}` : ", keine Vertretung eingetragen"}`,
          vertreter: ab.vertreter || null,
        });
      }
    }

    const days = c.days || [];
    // Nur prüfen, wenn der Termin ganz in den bekannten Tagen liegt; sonst wüssten wir nichts.
    const known = days.length && days[0].fromMs <= slot.startsAt && days[days.length - 1].toMs >= slot.endsAt;
    if (known) {
      const windows = [];
      const touched = [];
      for (const d of days) {
        if (d.toMs <= slot.startsAt || d.fromMs >= slot.endsAt) continue;
        touched.push(d);
        for (const w of d.windows || []) windows.push(w);
      }
      if (!coveredBy(slot.startsAt, slot.endsAt, windows)) {
        const free = touched.find((d) => d.freeLabel);
        out.push({
          kind: "ausserhalb", word: KINDS.ausserhalb,
          text: free ? `Außerhalb der Geschäftszeit (${free.freeLabel})` : "Außerhalb der Geschäftszeit",
        });
      }
    }
    return out;
  }

  // Kurzform für Anzeigen: Zeichen + Wort je Hinweis.
  function summarize(warnings) {
    return (warnings || []).map((w) => `! ${w.text}`).join(" · ");
  }

  // Bahnen für überlappende Blöcke einer Zeile: gibt je Termin die Bahn (0, 1, …) und die Zahl der
  // Bahnen zurück. Greedy nach Beginn; reicht für eine Tafel mit wenigen Terminen je Person.
  function assignLanes(items) {
    const sorted = items.slice().sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt);
    const ends = [];
    const lane = new Map();
    for (const it of sorted) {
      let i = ends.findIndex((e) => e <= it.startsAt);
      if (i < 0) { i = ends.length; ends.push(0); }
      ends[i] = it.endsAt;
      lane.set(it.id, i);
    }
    return { lane, count: Math.max(1, ends.length) };
  }

  // Auf ein Raster runden (Minuten); für das Ablegen auf der Zeitachse.
  function snap(ts, stepMinutes) {
    const step = Math.max(1, stepMinutes || 15) * 60000;
    return Math.round(ts / step) * step;
  }

  return { KINDS, analyze, summarize, mergeWindows, coveredBy, assignLanes, snap, shortDay };
});
