// Der Testkunde (E2E_CUSTOMER) in der IT-Dokumentation: Name → doku-Kennung, einmal je Lauf.
import { Skip } from "../lib/harness.mjs";

export async function testCustomer(t) {
  const shared = t.shared;
  if (!t.cfg.customer) throw new Skip("E2E_CUSTOMER nicht gesetzt");
  if (shared.customer === undefined) {
    const page = await t.page();
    await page.goto(`${t.origin("doku")}/#/`, { waitUntil: "domcontentloaded" });
    const search = page.locator("#kunden-search");
    await search.waitFor();
    await search.fill(t.cfg.customer);
    const link = page.locator("a.row-link", { hasText: t.cfg.customer });
    const found = await link.first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    let id = null;
    if (found) {
      for (const el of await link.all()) {
        if ((await el.innerText()).trim() === t.cfg.customer) {
          id = ((await el.getAttribute("href")) || "").match(/#\/kunden\/(\d+)/)?.[1] || null;
          break;
        }
      }
    }
    shared.customer = id ? { id, name: t.cfg.customer } : null;
  }
  if (!shared.customer) throw new Skip(`Testkunde „${t.cfg.customer}“ nicht gefunden`);
  return shared.customer;
}
