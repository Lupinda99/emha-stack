// Anmeldung über Authentik (Benutzername, Passwort, TOTP). Vorgehen wie scripts/smoke/smoke.mjs
// und emha-visual/login-auto.mjs: Felder über ihre Attribute finden, bis zu vier Folgeschritte.
import { totp, totpCounter } from "./totp.mjs";

const usedCounter = new Map(); // Geheimnis → zuletzt benutzter Zeitschritt (kein Code zweimal)

async function nextCode(secret) {
  let counter = totpCounter();
  if (usedCounter.get(secret) === counter) {
    // Derselbe Zeitschritt wäre ein Wiederholungscode; auf den nächsten warten (höchstens 30 s).
    const wait = (counter + 1) * 30000 - Date.now() + 500;
    await new Promise((r) => setTimeout(r, Math.max(wait, 0)));
    counter = totpCounter();
  }
  usedCounter.set(secret, counter);
  return totp(secret, counter);
}

export const atHome = (domain) => (u) => u.hostname === domain && !u.search.includes("X-authentik");

export async function login(page, domain, account) {
  const home = atHome(domain);
  await page.goto(`https://${domain}/`, { waitUntil: "networkidle", timeout: 30000 });
  const name = page.locator('input[autocomplete="username"], input[name="uidField"], input[name="username"]').first();
  await name.waitFor({ timeout: 20000 });
  await name.fill(account.user);
  const pw = page.locator('input[type="password"]').first();
  if (!(await pw.isVisible().catch(() => false))) {
    await name.press("Enter");
    await pw.waitFor({ timeout: 20000 });
  }
  await pw.fill(account.password);
  await pw.press("Enter");
  for (let step = 0; step < 4 && !home(new URL(page.url())); step += 1) {
    await page.waitForLoadState("networkidle");
    const code = page.locator('input[autocomplete="one-time-code"], input[name="code"]').first();
    if (await code.isVisible().catch(() => false)) {
      if (!account.totp) throw new Error("Authentik verlangt einen MFA-Code, das TOTP-Geheimnis fehlt");
      await code.fill(await nextCode(account.totp));
      await code.press("Enter");
    }
    await page.waitForURL(home, { timeout: 15000 }).catch(() => {});
  }
  if (!home(new URL(page.url()))) {
    const u = new URL(page.url());
    throw new Error(`Anmeldung hängt bei ${u.hostname}${u.pathname}`);
  }
  await page.waitForLoadState("networkidle");
}
