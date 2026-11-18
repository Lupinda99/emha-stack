// Browser-Smoke (Architektur-Review M6, 2026-11-18): meldet ein Testkonto über Authentik an und
// öffnet jede App-Startseite hell und dunkel. Rot, wenn eine Seite
//   - auf die Anmeldung zurückfällt (kein Zugriff),
//   - einen Konsolenfehler oder eine nicht abgefangene Ausnahme wirft,
//   - eine eigene Datei (*.<domain>) mit 4xx/5xx lädt,
//   - keine Überschrift <h1> hat.
// Nur lesende Seitenaufrufe — nie gegen Produktiv-Daten fahren: SMOKE_DOMAIN zeigt auf den Klon
// (Dev-Server, siehe docs/betrieb/staging.md). Ohne SMOKE_DOMAIN/Zugangsdaten überspringt sich der
// Lauf (Exit 0) — so läuft scripts/ci.sh auch auf Rechnern ohne Testkonto.
//
// Umgebung (run.sh liest sie aus ~/.config/stack-smoke.env, nicht aus .env):
//   SMOKE_DOMAIN       Basisdomain des Ziels, z. B. dev.example.org (Pflicht, kein Standardwert)
//   SMOKE_USER         Testkonto (e2e-admin: sieht alle Apps)
//   SMOKE_PASSWORD     Passwort des Testkontos
//   SMOKE_TOTP_SECRET  Base32-Geheimnis des TOTP-Geräts des Testkontos (Authentik verlangt MFA)
//   SMOKE_APPS         optional: Komma-Liste statt aller Apps (Slugs wie in shared/links.js)
//
// Aufruf: scripts/smoke/run.sh   (baut das Image stack-smoke und reicht die Variablen durch)
import crypto from "node:crypto";
import { chromium } from "playwright";

// Startseiten: "" ist die Übersicht auf der Basisdomain, sonst <slug>.<domain> (shared/links.js).
const ALL_APPS = ["", "customers", "tickets", "doku", "runbooks", "know", "emergency", "status", "lookup", "pass", "share", "speak", "convert", "labels", "go", "sites", "portal", "profile", "settings"];

const { SMOKE_DOMAIN: domain, SMOKE_USER: user, SMOKE_PASSWORD: password, SMOKE_TOTP_SECRET: totpSecret } = process.env;
if (!domain || !user || !password) {
  console.log("Browser-Smoke übersprungen: SMOKE_DOMAIN, SMOKE_USER und SMOKE_PASSWORD nicht gesetzt.");
  process.exit(0);
}
if (!/^[a-z0-9.-]+$/i.test(domain)) {
  console.log("SMOKE_DOMAIN ist keine Domain");
  process.exit(2);
}
const apps = process.env.SMOKE_APPS ? process.env.SMOKE_APPS.split(",").map((s) => s.trim()) : ALL_APPS;
const origin = (slug) => (slug ? `https://${slug}.${domain}` : `https://${domain}`);

function base32(s) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/[\s=-]/g, "").toUpperCase()) bits += abc.indexOf(ch).toString(2).padStart(5, "0");
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(secret) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac("sha1", base32(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

const atHome = (u) => u.hostname === domain && !u.search.includes("X-authentik");

async function login(page) {
  await page.goto(origin(""), { waitUntil: "networkidle", timeout: 30000 });
  const name = page.locator('input[autocomplete="username"], input[name="uidField"], input[name="username"]').first();
  await name.waitFor({ timeout: 20000 });
  await name.fill(user);
  const pw = page.locator('input[type="password"]').first();
  if (!(await pw.isVisible().catch(() => false))) {
    await name.press("Enter");
    await pw.waitFor({ timeout: 20000 });
  }
  await pw.fill(password);
  await pw.press("Enter");
  for (let step = 0; step < 4 && !atHome(new URL(page.url())); step += 1) {
    await page.waitForLoadState("networkidle");
    const code = page.locator('input[autocomplete="one-time-code"], input[name="code"]').first();
    if (await code.isVisible().catch(() => false)) {
      if (!totpSecret) throw new Error("Authentik verlangt einen MFA-Code, SMOKE_TOTP_SECRET fehlt");
      await code.fill(totp(totpSecret));
      await code.press("Enter");
    }
    await page.waitForURL(atHome, { timeout: 15000 }).catch(() => {});
  }
  if (!atHome(new URL(page.url()))) throw new Error(`Anmeldung hängt bei ${new URL(page.url()).hostname}${new URL(page.url()).pathname}`);
}

async function check(ctx, slug) {
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`Konsole: ${m.text().slice(0, 160)}`);
  });
  page.on("pageerror", (e) => problems.push(`Ausnahme: ${String(e.message || e).slice(0, 160)}`));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && (u.hostname === domain || u.hostname.endsWith(`.${domain}`))) problems.push(`HTTP ${r.status()} ${u.hostname}${u.pathname}`);
  });
  try {
    await page.goto(`${origin(slug)}/`, { waitUntil: "networkidle", timeout: 30000 });
    const host = new URL(page.url()).hostname;
    if (host.startsWith("auth.")) problems.push("landet bei der Anmeldung (kein Zugriff für das Testkonto?)");
    else if ((await page.locator("h1").count()) === 0) problems.push("keine <h1>");
  } catch (err) {
    problems.push(`lädt nicht: ${String(err.message || err).split("\n")[0].slice(0, 160)}`);
  }
  await page.close();
  return [...new Set(problems)];
}

const browser = await chromium.launch();
let failed = 0;
try {
  const light = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light", ignoreHTTPSErrors: !!process.env.SMOKE_INSECURE_TLS });
  await login(await light.newPage());
  const state = await light.storageState();
  const dark = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", storageState: state, ignoreHTTPSErrors: !!process.env.SMOKE_INSECURE_TLS });
  // theme.js liest das Cookie emha_theme auf der Basisdomain; ohne Cookie gilt die Systemvorgabe.
  await light.addCookies([{ name: "emha_theme", value: "light", domain: `.${domain}`, path: "/" }]);
  await dark.addCookies([{ name: "emha_theme", value: "dark", domain: `.${domain}`, path: "/" }]);
  for (const slug of apps) {
    for (const [label, ctx] of [["hell", light], ["dunkel", dark]]) {
      const problems = await check(ctx, slug);
      const name = `${slug || "übersicht"} (${label})`;
      if (problems.length) {
        failed += 1;
        console.log(`FEHLER ${name}`);
        for (const p of problems.slice(0, 8)) console.log(`    ${p}`);
      } else console.log(`OK     ${name}`);
    }
  }
} catch (err) {
  console.log(`Browser-Smoke abgebrochen: ${err.message}`);
  failed += 1;
} finally {
  await browser.close();
}
console.log(failed ? `Browser-Smoke: ${failed} Seiten mit Befund` : `Browser-Smoke: alle ${apps.length * 2} Seiten ohne Befund`);
process.exit(failed ? 1 : 0);
