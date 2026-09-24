// DMARC-Berichte als Monitor-Art. Folgt dem Checker-Vertrag aus ../checkers.js: { up, latencyMs,
// detail, meta } zurückgeben und nie werfen.
//
// Prüft nicht selbst im Netz, sondern wertet die gespeicherten Sammelberichte der letzten
// `dmarcWindowDays` Tage aus (../dmarc.js, Quelle: settings). Durchgefallene Mails sind eine
// WARNUNG, kein Ausfall: meist ein vergessener Versanddienst (Newsletter, Kopierer, CRM) ohne
// SPF/DKIM — oder jemand, der die Domain fälscht. Das soll auffallen, aber nicht als „gestört“
// eskalieren.
//
// Lädt ../dmarc und ../db erst beim Aufruf, damit die Tests der übrigen Checker ohne
// better-sqlite3 laufen.
"use strict";

const HOST_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

function normalizeDomain(target) {
  return String(target || "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .trim()
    .toLowerCase();
}

function defaultSummarize(domain, days) {
  const { getDb } = require("../db");
  return require("../dmarc").summarize(getDb(), domain, { days });
}

async function checkDmarc(target, config = {}, deps = {}) {
  const startedAt = Date.now();
  const domain = normalizeDomain(target);
  if (!domain || domain.length > 253 || !HOST_RE.test(domain)) {
    return { up: false, latencyMs: null, detail: "Ungültige Domain", meta: null };
  }
  const days = Number.isInteger(config.dmarcWindowDays) ? config.dmarcWindowDays : 7;
  const maxFail = Number.isFinite(config.dmarcMaxFailPercent) ? config.dmarcMaxFailPercent : 2;
  let s;
  try {
    s = await (deps.summarize || defaultSummarize)(domain, days);
  } catch (err) {
    return { up: false, latencyMs: Date.now() - startedAt, detail: `Auswertung fehlgeschlagen: ${String(err.message).slice(0, 120)}`, meta: null };
  }
  const meta = { ...s, maxFailPercent: maxFail, warn: false };
  if (s.reports === 0 || s.total === 0) {
    return {
      up: true,
      latencyMs: Date.now() - startedAt,
      detail: `Keine DMARC-Berichte in den letzten ${days} Tagen (rua-Adresse und Ordner in den Einstellungen prüfen)`,
      meta,
    };
  }
  meta.warn = s.failPercent > maxFail;
  const top = s.topFailing[0];
  const detail = meta.warn
    ? `${String(s.failPercent).replace(".", ",")} % durchgefallen (${s.failed} von ${s.total} Mails)${top ? ` · häufigster Absender ${top.ip} (${top.count})` : ""}`
    : `${s.passed} von ${s.total} Mails bestanden (${s.reports} Berichte, ${days} Tage)`;
  return { up: true, latencyMs: Date.now() - startedAt, detail, meta };
}

module.exports = { checkDmarc, normalizeDomain };
