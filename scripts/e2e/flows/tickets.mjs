// Ablauf 7: Ticket anlegen, kommentieren (intern, ohne Mail), lösen und schließen.
import { assert, idOf, pageFetch, PREFIX, stamp } from "../lib/helpers.mjs";
import { testCustomer } from "./customer.mjs";

export const flows = [
  {
    nr: 7,
    name: "Ticket anlegen, kommentieren, schließen",
    async run(t) {
      const customer = await testCustomer(t);
      const title = `${PREFIX}ticket-${stamp()}`;
      const page = await t.page();
      await page.goto(`${t.origin("tickets")}/#/tickets`, { waitUntil: "domcontentloaded" });
      await page.locator(".status-seg").first().waitFor(); // Liste ist gezeichnet, erst dann Dialog öffnen
      await page.locator("#hdr-new-ticket").click();
      const value = await page.locator("#tf-customer option", { hasText: customer.name }).first().getAttribute("value");
      assert(value, "Testkunde fehlt in der Kundenauswahl des Tickets");
      await page.locator("#tf-customer").selectOption(value);
      await page.locator("#tf-title").fill(title); // ohne Melder-Adresse: nichts geht per Mail raus
      const [created] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/tickets"),
        page.locator("#tf-submit").click(),
      ]);
      assert(created.status() === 201, `Anlegen: HTTP ${created.status()}`);
      const id = idOf(await created.json());
      assert(id, "Anlegen lieferte keine Kennung");
      let closed = false;
      t.onCleanup("Ticket schließen", async () => {
        if (closed) return;
        const r = await pageFetch(page, "PATCH", `/api/tickets/${id}`, { status: "geschlossen" });
        if (r.status >= 300) throw new Error(`HTTP ${r.status}`);
      });
      await page.getByRole("heading", { level: 1, name: new RegExp(title) }).waitFor();

      // Kommentar: nur als interne Notiz, der Melder bekommt nie etwas. Kommunikation ist offen (TK-01), das
      // Segment „Interne Notiz“ macht aus dem Knopf „Notiz speichern“.
      await page.getByRole("button", { name: "Interne Notiz", exact: true }).click();
      await page.locator("#cf-body").fill("e2e-netz-kommentar");
      await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/tickets/${id}/comments`)),
        page.getByRole("button", { name: "Notiz speichern" }).click(),
      ]);
      await page.locator("#comments-list", { hasText: "e2e-netz-kommentar" }).waitFor();
      // Beim Server nachsehen: die Nachricht ist wirklich intern (nicht nur das Knopfwort).
      const saved = await pageFetch(page, "GET", `/api/tickets/${id}`);
      const note = ((saved.json && saved.json.comments) || []).find((c) => c.body === "e2e-netz-kommentar");
      assert(note && note.internal === true, "Kommentar ist nicht als interne Notiz gespeichert");

      // Erst lösen, dann schließen (zwei Bestätigungen).
      const isPatch = (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(`/tickets/${id}`);
      await page.locator("#hdr-close").click();
      const [solved] = await Promise.all([page.waitForResponse(isPatch), page.locator("#confirm-yes").click()]);
      assert(solved.status() === 200, `Lösen: HTTP ${solved.status()}`);
      // Die Ansicht springt nach jedem Statuswechsel zur Liste zurück: das Ticket neu öffnen.
      await page.goto(`${t.origin("tickets")}/#/tickets/${id}`, { waitUntil: "domcontentloaded" });
      await page.locator("#hdr-close", { hasText: "Schließen" }).click();
      const [patched] = await Promise.all([page.waitForResponse(isPatch), page.locator("#confirm-yes").click()]);
      assert(patched.status() === 200, `Schließen: HTTP ${patched.status()}`);
      // Endstand beim Server prüfen (die Ansicht ist schon wieder bei der Liste).
      const state = await pageFetch(page, "GET", `/api/tickets/${id}`);
      assert(state.status === 200 && JSON.stringify(state.json).includes('"geschlossen"'), "Ticket ist nicht geschlossen");
      closed = true;
    },
  },
];
