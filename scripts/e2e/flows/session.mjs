// Anmeldung, Abmelden, Theme, Portal-Anmeldeseite (Abläufe 1, 2, 14, 16).
/* global document -- läuft im Browser (page.evaluate) */
import { login } from "../lib/login.mjs";
import { assert } from "../lib/helpers.mjs";

export const flows = [
  {
    nr: 1,
    name: "Anmeldung und Dashboard",
    async run(t) {
      const page = await t.page({ anonymous: true });
      await login(page, t.cfg.domain, t.cfg.admin);
      // Das Dashboard ist die Übersicht: Überschrift und Kopfzeile der Shell.
      await page.locator("h1").first().waitFor();
      assert(await page.locator("#account-btn").isVisible(), "Dashboard ohne Kontomenü");
      t.shared.sessions.admin = await page.context().storageState();
    },
  },
  {
    nr: 2,
    name: "Abmelden",
    late: true, // eigene Anmeldung, läuft zuletzt: Abmelden beendet nur diese eine Sitzung
    async run(t) {
      const page = await t.page({ anonymous: true });
      await login(page, t.cfg.domain, t.cfg.admin);
      await page.locator("#account-btn").click();
      await page.getByRole("link", { name: "Abmelden" }).click();
      await page.getByText("erfolgreich abgemeldet").waitFor();
      // Danach führt jeder Aufruf wieder zur Anmeldung.
      // Authentik meldet das Sitzungsende über eine Hintergrundaufgabe an den Outpost; unter Last (direkt nach
      // einem promote) dauert das einige Sekunden. Deshalb mehrfach aufrufen statt einmal: rot erst, wenn die
      // alte Sitzung nach einer Minute noch trägt.
      const deadline = Date.now() + 60000;
      let onLogin = false;
      while (!onLogin && Date.now() < deadline) {
        await page.goto(`https://${t.cfg.domain}/`, { waitUntil: "domcontentloaded" });
        onLogin = new URL(page.url()).hostname.startsWith("auth.");
        if (!onLogin) await page.waitForTimeout(3000);
      }
      assert(onLogin, "Nach dem Abmelden trägt die alte Sitzung noch nach 60 s");
    },
  },
  {
    nr: 14,
    name: "Theme hell/dunkel bleibt über Apps erhalten",
    async run(t) {
      const page = await t.page({ theme: "light" });
      const theme = () => page.evaluate(() => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
      // Seit Welle 5 (RA-14) wohnt der Schalter im Kontomenü: Menü öffnen, Schalter „Dunkles Design“ anklicken.
      const toggle = async () => {
        await page.locator("#account-btn").click();
        await page.locator(".account-theme").click();
      };
      await page.goto(`https://${t.cfg.domain}/`, { waitUntil: "domcontentloaded" });
      await page.locator("#account-btn").waitFor();
      assert((await theme()) === "light", "Start nicht hell");
      await toggle();
      assert((await theme()) === "dark", "Umschalten auf dunkel wirkt nicht");
      for (const slug of ["doku", "tickets", "status"]) {
        await page.goto(`${t.origin(slug)}/`, { waitUntil: "domcontentloaded" });
        await page.locator("#account-btn").waitFor();
        assert((await theme()) === "dark", `${slug}: Theme nicht dunkel (Cookie der Basisdomain?)`);
      }
      await toggle();
      assert((await theme()) === "light", "status: Zurückschalten auf hell wirkt nicht");
      await page.goto(`https://${t.cfg.domain}/`, { waitUntil: "domcontentloaded" });
      await page.locator("#account-btn").waitFor();
      assert((await theme()) === "light", "Übersicht nicht wieder hell");
    },
  },
  {
    nr: 16,
    name: "Portal-Anmeldeseite lädt",
    async run(t) {
      const page = await t.page({ anonymous: true });
      const res = await page.goto(`${t.origin("portal")}/`, { waitUntil: "domcontentloaded" });
      assert(res && res.status() < 400, `Portal antwortet mit ${res && res.status()}`);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.locator("#email").waitFor();
      await page.locator("#login-submit").waitFor(); // nicht anklicken: das würde eine Mail auslösen
    },
  },
];
