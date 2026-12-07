// Ablaufgerüst des Browser-Netzes: je Ablauf ein Kontext `t` mit Seiten, Aufräum-Liste und
// Überspringen. Ein Ablauf wirft bei einem Fehler; das Gerüst macht daraus ROT, Screenshot inklusive.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = path.join(here, "..", "out");

export class Skip extends Error {}

const TIMEOUT = 20000;

export class FlowContext {
  constructor(shared, flow) {
    this.shared = shared; // { browser, cfg, sessions, customer }
    this.flow = flow;
    this.cfg = shared.cfg;
    this.contexts = [];
    this.pages = [];
    this.cleanups = [];
  }

  origin(slug = "") {
    return slug ? `https://${slug}.${this.cfg.domain}` : `https://${this.cfg.domain}`;
  }

  skip(reason) {
    throw new Skip(reason);
  }

  // Neuer Browser-Kontext mit der angemeldeten Sitzung des Kontos ("admin" oder "readonly"),
  // hell, deutsch. Ohne Sitzung (Anmeldung in Ablauf 1 ist gescheitert) wird übersprungen.
  async context({ account = "admin", theme = "light", anonymous = false } = {}) {
    const opts = {
      viewport: { width: 1280, height: 900 },
      locale: "de-DE",
      colorScheme: theme,
      ignoreHTTPSErrors: this.cfg.insecureTls,
    };
    if (!anonymous) {
      const state = this.shared.sessions[account];
      if (!state) this.skip(`keine angemeldete Sitzung (${account})`);
      opts.storageState = state;
    }
    const ctx = await this.shared.browser.newContext(opts);
    ctx.setDefaultTimeout(TIMEOUT);
    ctx.setDefaultNavigationTimeout(30000);
    this.contexts.push(ctx);
    // theme.js liest das Cookie auf der Basisdomain; ohne Cookie gilt die Systemvorgabe.
    await ctx.addCookies([{ name: "emha_theme", value: theme, domain: `.${this.cfg.domain}`, path: "/" }]);
    return ctx;
  }

  async page(options) {
    const ctx = await this.context(options);
    const page = await ctx.newPage();
    this.pages.push(page);
    return page;
  }

  // Aufräumen läuft rückwärts, auch nach einem Fehler. Scheitert es, ist der Ablauf ROT: ein
  // liegengebliebener Testdatensatz soll auffallen.
  onCleanup(label, fn) {
    this.cleanups.push({ label, fn });
  }

  async runCleanups() {
    const failed = [];
    for (const { label, fn } of this.cleanups.reverse()) {
      try {
        await fn();
      } catch (err) {
        failed.push(`${label}: ${firstLine(err)}`);
      }
    }
    return failed;
  }

  async screenshot() {
    const page = [...this.pages].reverse().find((p) => !p.isClosed());
    if (!page) return null;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const file = path.join(OUT_DIR, `${String(this.flow.nr).padStart(2, "0")}-${slug(this.flow.name)}.png`);
    await page.screenshot({ path: file, fullPage: false, timeout: 8000 }).catch(() => {});
    return fs.existsSync(file) ? file : null;
  }

  // Screenshot einer bestimmten Seite (z. B. in Schleifen, in denen die Seite gleich geschlossen wird).
  async saveShot(page, label) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const file = path.join(OUT_DIR, `${String(this.flow.nr).padStart(2, "0")}-${slug(label)}.png`);
    await page.screenshot({ path: file, timeout: 8000 }).catch(() => {});
    return file;
  }

  async close() {
    for (const ctx of this.contexts) await ctx.close().catch(() => {});
  }
}

export const firstLine = (err) => String((err && err.message) || err).split("\n").find((l) => l.trim()) || "Fehler";
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "");

// Führt Abläufe der Reihe nach aus und gibt je Ablauf eine Zeile aus. Liefert die Zahlen.
export async function runFlows(flows, shared, log = console.log) {
  const counts = { ok: 0, rot: 0, skip: 0 };
  const lines = [];
  for (const flow of flows) {
    const label = `${String(flow.nr).padStart(2, "0")} ${flow.name}`;
    if (shared.cfg.only && !shared.cfg.only.has(flow.nr)) continue;
    const t = new FlowContext(shared, flow);
    const started = Date.now();
    let status = "OK";
    let note = "";
    try {
      await withTimeout(flow.run(t), flow.timeout || 150000, "Zeitüberschreitung des Ablaufs");
    } catch (err) {
      if (err instanceof Skip) {
        status = "ÜBERSPRUNGEN";
        note = err.message;
      } else {
        status = "ROT";
        note = firstLine(err);
        if (process.env.E2E_DEBUG) console.log(err.stack);
        const shot = await t.screenshot();
        if (shot) note += ` [Screenshot ${path.relative(process.cwd(), shot) || shot}]`;
      }
    }
    const failedCleanups = await t.runCleanups();
    if (failedCleanups.length) {
      if (status !== "ROT") note = "";
      status = "ROT";
      note = [note, `Aufräumen fehlgeschlagen — Testdaten prüfen (Präfix e2e-netz-): ${failedCleanups.join("; ")}`].filter(Boolean).join(" | ");
    }
    await t.close();
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const line = `${status} ${label} (${secs} s)${note ? ` — ${note}` : ""}`;
    log(line);
    lines.push(line);
    if (status === "OK") counts.ok += 1;
    else if (status === "ROT") counts.rot += 1;
    else counts.skip += 1;
  }
  return { counts, lines };
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
