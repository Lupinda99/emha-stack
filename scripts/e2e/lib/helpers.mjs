// Kleine Helfer für die Abläufe.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PREFIX = "e2e-netz-";
// Eindeutig je Lauf, damit zwei gleichzeitige Läufe oder ein Rest vom letzten Mal nie verwechselt werden.
export const stamp = () => Date.now().toString(36);

export function assert(cond, message) {
  if (!cond) throw new Error(message);
}

// Kennung aus einer Anlegen-Antwort: je nach Route { item: { id } } oder { id }.
export function idOf(json) {
  return (json && (json.item?.id ?? json.rule?.id ?? json.ticket?.id ?? json.id)) ?? null;
}

// Fetch im Kontext einer geladenen Seite (Cookie-Sitzung, gleiche Herkunft) — für das Aufräumen,
// wenn der Ablauf mittendrin gescheitert ist. 404 gilt als „schon weg“.
export async function pageFetch(page, method, url, body) {
  return page.evaluate(async ({ method, url, body }) => {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }, { method, url, body });
}

// Fenster-Fehler einer Seite sammeln (Konsole, nicht abgefangene Ausnahmen, 5xx der eigenen Domain).
export function collectProblems(page, domain) {
  const problems = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`Konsole: ${m.text().slice(0, 160)}`);
  });
  page.on("pageerror", (e) => problems.push(`Ausnahme: ${String(e.message || e).slice(0, 160)}`));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() >= 500 && (u.hostname === domain || u.hostname.endsWith(`.${domain}`))) {
      problems.push(`HTTP ${r.status()} ${u.hostname}${u.pathname}`);
    }
  });
  return problems;
}

// App-Slugs aus shared/links.js (APP_NAMES) ableiten; fehlt die Datei (Suite ohne Repo daneben),
// gilt die feste Notliste. "dashboard" ist die Übersicht auf der Basisdomain.
const FALLBACK_APPS = ["dashboard", "customers", "tickets", "doku", "runbooks", "know", "emergency", "status", "lookup", "pass", "share", "speak", "convert", "labels", "go", "sites", "portal", "profile", "settings"];

export function appSlugs() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "shared", "links.js");
  try {
    const text = fs.readFileSync(file, "utf8");
    const block = text.match(/const APP_NAMES = Object\.freeze\(\{([\s\S]*?)\}\);/);
    if (block) {
      const slugs = [...block[1].matchAll(/^\s*([a-z][a-z0-9-]*)\s*:/gm)].map((m) => m[1]);
      if (slugs.length >= 5) return slugs;
    }
  } catch {
    // Notliste
  }
  return FALLBACK_APPS;
}
