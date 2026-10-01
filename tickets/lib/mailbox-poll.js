// Abruf der eingerichteten IMAP-Postfächer (lib/mailboxes.js). Nutzt dieselbe Technik wie der
// bisherige Umgebungs-Abruf (mail-inbound.js pollOnce: nur UNSEEN, danach \Seen, nie löschen) —
// je aktivem Postfach ein Durchlauf pro Takt, nacheinander. Das Ergebnis jedes Durchlaufs (in
// Worten) steht am Postfach und in der Verwaltung; ein Fehler bei einem Postfach hält die anderen
// nicht auf. Postfächer der Art „central" werden nicht abgerufen: ihre Mails liefert settings.
const inbound = require("./mail-inbound");
const MB = require("./mailboxes");

const POLL_INTERVAL_MS = 60 * 1000;

async function pollMailbox(db, hooks, row, deps = {}) {
  const cfg = MB.imapConfigFor(row);
  if (!cfg || !cfg.host || !cfg.auth.user) {
    MB.recordPoll(db, row.id, false, "Nicht eingerichtet: Server oder Benutzername fehlt.");
    return { skipped: "nicht eingerichtet" };
  }
  if (!cfg.auth.pass) {
    MB.recordPoll(db, row.id, false, "Passwort fehlt oder ist nicht lesbar — bitte unter Einstellungen → E-Mail-Eingang neu eingeben.");
    return { skipped: "kein Passwort" };
  }
  try {
    const summary = await inbound.pollOnce(hooks, deps, { cfg: await MB.pinImapConfig(cfg), mailbox: row });
    const n = summary.processed || 0;
    MB.recordPoll(db, row.id, true, n ? `${n} Nachricht${n === 1 ? "" : "en"} verarbeitet.` : "Abruf in Ordnung, keine neuen Nachrichten.");
    return summary;
  } catch (err) {
    const text = MB.explainError(err, { folder: cfg.folder, secretsToHide: [cfg.auth.pass] });
    MB.recordPoll(db, row.id, false, text);
    console.error(`tickets: Postfach „${row.name}“: ${text}`);
    return { error: text };
  }
}

// Ein Takt über alle aktiven IMAP-Postfächer. Liefert je Postfach das Ergebnis (für Tests).
async function pollAll(db, hooks, deps = {}) {
  const out = [];
  for (const row of MB.list(db)) {
    if (!row.active || row.kind !== "imap" || row.demo) continue;
    out.push({ id: row.id, result: await pollMailbox(db, hooks, row, deps) });
  }
  return out;
}

function startMailboxPolling(db, hooks, { intervalMs = POLL_INTERVAL_MS, deps, ready } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (ready) await ready();
      await pollAll(db, hooks, deps);
    } catch (err) {
      console.error("tickets: Postfach-Abruf fehlgeschlagen:", (err && err.message) || err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  setTimeout(tick, 4000).unref();
  return timer;
}

module.exports = { POLL_INTERVAL_MS, pollMailbox, pollAll, startMailboxPolling };
