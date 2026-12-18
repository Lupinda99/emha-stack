// status, know, pass/share, settings, lesendes Konto (Abläufe 10, 11, 12, 13, 15).
import { login } from "../lib/login.mjs";
import { assert, pageFetch, PREFIX, stamp } from "../lib/helpers.mjs";
import { Skip } from "../lib/harness.mjs";
import { testCustomer } from "./customer.mjs";

export const flows = [
  {
    nr: 10,
    name: "status: Monitorliste",
    async run(t) {
      const page = await t.page();
      await page.goto(`${t.origin("status")}/`, { waitUntil: "domcontentloaded" });
      await page.locator("#tab-monitors").click();
      await page.locator("#filter-customer").waitFor();
      // Entweder Monitore in einer Tabelle oder der Leerzustand — nie eine Fehlermeldung.
      await page.locator("table, #monitor-new-empty").first().waitFor();
    },
  },
  {
    nr: 11,
    name: "know: Suche liefert Treffer",
    async run(t) {
      const page = await t.page();
      await page.goto(`${t.origin("know")}/`, { waitUntil: "domcontentloaded" });
      const first = page.locator(".result-item:not(.skeleton-row)").first();
      const hasEntries = await first.waitFor({ timeout: 8000 }).then(() => true, () => false);
      if (!hasEntries) throw new Skip("know hat keine Einträge");
      // Suchwort aus dem ersten Eintrag ableiten: das Ergebnis darf nie leer sein.
      const word = ((await first.innerText()).match(/[\p{L}]{5,}/u) || [])[0];
      assert(word, "kein Suchwort im ersten Eintrag");
      await page.locator("#search-input").fill(word);
      await page.getByRole("heading", { level: 2, name: /^Ergebnisse \(\d+/ }).waitFor();
      await page.locator(".result-item:not(.skeleton-row)").first().waitFor();
    },
  },
  {
    nr: 12,
    name: "pass und share: Seite und Anlegen-Formular",
    async run(t) {
      const page = await t.page();
      await page.goto(`${t.origin("pass")}/`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 1, name: "Passwörter" }).waitFor();
      await page.locator("#tool-tab-secret").click();
      await page.locator("#secret-text").waitFor();
      await page.locator("#secret-create-btn").waitFor(); // nicht anklicken
      await page.goto(`${t.origin("share")}/`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 1, name: "Dateiversand" }).waitFor();
      await page.locator("#create-tab-request").click();
      await page.locator("#opt-title").waitFor();
      await page.locator("#create-share-btn").waitFor(); // nicht anklicken
    },
  },
  {
    nr: 13,
    name: "settings: Benutzer und Rechte lädt",
    async run(t) {
      const page = await t.page();
      await page.goto(`${t.origin("settings")}/#/benutzer`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 1, name: "Benutzer" }).waitFor();
      await page.locator(".su-open").first().waitFor();
      await page.goto(`${t.origin("settings")}/#/benutzer/rollen`, { waitUntil: "domcontentloaded" });
      await page.locator("#view-title").waitFor();
      await page.locator("#view-title", { hasText: /Rollen|Rechte/ }).waitFor();
    },
  },
  {
    nr: 15,
    name: "lesendes Konto: Schreibknopf fehlt oder wird abgelehnt",
    async run(t) {
      if (!t.cfg.readonly) throw new Skip("E2E_READONLY_USER/-PASSWORD nicht gesetzt");
      const customer = await testCustomer(t);
      const login_ = await t.page({ anonymous: true });
      await login(login_, t.cfg.domain, t.cfg.readonly);
      const state = await login_.context().storageState();
      t.shared.sessions.readonly = state;
      const page = await t.page({ account: "readonly" });
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/geraete`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 1, name: customer.name }).waitFor();
      await page.locator("#dt-search").waitFor();
      assert((await page.locator("#dev-add-btn").count()) === 0, "„Gerät anlegen“ ist für das lesende Konto sichtbar");
      // Das Menü „Werkzeuge“ (id dev-import) bietet Lesenden höchstens den lesenden „Compliance-Bericht“ (bei einem einzigen Eintrag als Knopf ohne Menü):
      // kein schreibender Eintrag, auch nicht bei geöffnetem Menü.
      const werkzeuge = page.locator("#dev-import-btn");
      if ((await werkzeuge.count()) > 0) await werkzeuge.click();
      for (const id of ["dev-scan-import-btn", "dev-excel-import-btn", "dev-workbook-import-btn", "dev-duplicates-btn", "dev-fill-types-btn"]) {
        assert((await page.locator(`#${id}`).count()) === 0, `Schreibender Eintrag #${id} ist für das lesende Konto im DOM`);
      }
      // Der Server lehnt Schreiben auch ohne Knopf ab.
      const r = await pageFetch(page, "POST", `/api/customers/${customer.id}/general-devices`, { name: `${PREFIX}lesend-${stamp()}` });
      if (r.status < 300) {
        if (r.json && r.json.id) await pageFetch(page, "DELETE", `/api/general-devices/${r.json.id}`);
        throw new Error(`Server nimmt Schreiben des lesenden Kontos an (HTTP ${r.status})`);
      }
      assert(r.status === 403 || r.status === 401, `unerwartete Antwort auf verbotenes Schreiben: HTTP ${r.status}`);
    },
  },
];
