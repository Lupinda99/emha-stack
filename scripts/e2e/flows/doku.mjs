// IT-Dokumentation: Kunde öffnen, Gerät, Zugangsdaten, RMM-Lagebild, Alarmregel, VLAN, Gerät im Schrank tauschen, Kabel planen (Abläufe
// 4, 5, 6, 8, 9, 17, 18, 19).
// Schreibende Abläufe nur beim Testkunden (E2E_CUSTOMER), Namen mit Präfix e2e-netz-.
import { assert, idOf, pageFetch, PREFIX, stamp } from "../lib/helpers.mjs";
import { testCustomer } from "./customer.mjs";

const isPost = (suffix) => (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(suffix);

// Schrank mit Geräten zu je 8 Anschlüssen beim Testkunden. Der Bestand kommt über die Schnittstelle, geprüft wird der Weg durch die Oberfläche.
async function testRack(t, page, customer, tag, devices) {
  await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/it-doku?tab=racks`, { waitUntil: "domcontentloaded" });
  const call = async (method, url, body, ok) => {
    const r = await pageFetch(page, method, url, body);
    assert(r.status === ok, `${method} ${url}: HTTP ${r.status} ${(r.json && r.json.error) || ""}`);
    return r.json;
  };
  const remove = (label, url) => t.onCleanup(label, async () => {
    const r = await pageFetch(page, "DELETE", url);
    if (![200, 204, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`);
  });
  const { location } = await call("POST", `/api/customers/${customer.id}/locations`, { name: `${PREFIX}standort-${tag}` }, 201);
  remove("Standort in den Papierkorb legen", `/api/locations/${location.id}`);
  const { rack: { id: rack } } = await call("POST", `/api/customers/${customer.id}/racks`, { name: `${PREFIX}schrank-${tag}`, height_u: 6, location_id: location.id }, 201);
  remove("Schrank in den Papierkorb legen", `/api/racks/${rack}`);
  for (const [i, [name, type]] of devices.entries()) {
    await call("POST", `/api/racks/${rack}/devices`, { name, type, position_u: i + 1, height_u: 1, port_count: 8 }, 201);
  }
  const load = () => call("GET", `/api/racks/${rack}`, undefined, 200);
  return { rack, call, load, first: await load() };
}
const portOf = (data, name, nr) => data.devices.find((d) => d.name === name)?.ports.find((p) => p.port_number === nr)?.id;

export const flows = [
  {
    nr: 4,
    name: "Kunde öffnen (doku)",
    async run(t) {
      const customer = await testCustomer(t);
      const page = await t.page();
      await page.goto(`${t.origin("doku")}/#/`, { waitUntil: "domcontentloaded" });
      await page.locator("#kunden-search").fill(customer.name);
      await page.locator("a.row-link", { hasText: customer.name }).first().click();
      await page.getByRole("heading", { level: 1, name: customer.name }).waitFor();
      // Der Reiter im Kundenrahmen, nicht der gleichnamige Eintrag der Seitenleiste.
      await page.locator(".customer-tabs").getByRole("link", { name: /^Geräte/ }).waitFor();
      await page.locator(".customer-tabs").getByRole("link", { name: "Netzwerk", exact: true }).waitFor();
    },
  },
  {
    nr: 5,
    name: "Gerät anlegen, bearbeiten, Papierkorb",
    async run(t) {
      const customer = await testCustomer(t);
      const name = `${PREFIX}geraet-${stamp()}`;
      const page = await t.page();
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/geraete`, { waitUntil: "domcontentloaded" });
      await page.locator("#dt-search").waitFor(); // Liste ist gezeichnet, erst dann Dialog öffnen
      await page.locator("#dev-add-btn").click();
      await page.locator("#rt-name").fill(name);
      await page.locator("#rt-ip_adresse").fill("192.0.2.77"); // Dokumentationsadresse, nie echt
      const [created] = await Promise.all([
        page.waitForResponse(isPost(`/customers/${customer.id}/general-devices`)),
        page.getByRole("button", { name: "Anlegen", exact: true }).click(),
      ]);
      assert(created.status() === 201, `Anlegen: HTTP ${created.status()}`);
      const id = idOf(await created.json());
      assert(id, "Anlegen lieferte keine Kennung");
      let trashed = false;
      t.onCleanup("Gerät in den Papierkorb legen", async () => {
        if (trashed) return;
        const r = await pageFetch(page, "DELETE", `/api/general-devices/${id}`);
        if (![204, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`);
      });

      // Bearbeiten über das Aktionsmenü der Geräteseite.
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/geraete/${id}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 1, name }).waitFor();
      await page.locator("#dp-actions-btn").click();
      await page.locator(".menu-item", { hasText: /^Bearbeiten$/ }).click();
      await page.locator("#rt-bemerkungen").fill("e2e-netz-bearbeitet");
      const [patched] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(`/general-devices/${id}`)),
        page.getByRole("button", { name: "Speichern", exact: true }).click(),
      ]);
      assert(patched.status() === 200, `Bearbeiten: HTTP ${patched.status()}`);

      // Papierkorb über das Zeilenmenü der Geräteliste.
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/geraete`, { waitUntil: "domcontentloaded" });
      await page.locator("#dt-search").fill(name);
      await page.getByRole("button", { name: `Aktionen für ${name}` }).click();
      await page.locator(".menu-item", { hasText: "In den Papierkorb" }).click();
      const [deleted] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "DELETE" && new URL(r.url()).pathname.endsWith(`/general-devices/${id}`)),
        page.getByRole("button", { name: "In den Papierkorb", exact: true }).click(),
      ]);
      assert(deleted.status() === 204, `Papierkorb: HTTP ${deleted.status()}`);
      trashed = true;

      // Der Papierkorb des Kunden führt das Gerät auf (Mehr ▸ Papierkorb, auf jedem Reiter – auch hier bei den Geräten).
      await page.locator("#ctabs-btn").click();
      await page.locator("#ctabs-trash-btn").click();
      await page.locator("#trash-body .trash-item", { hasText: name }).waitFor();
    },
  },
  {
    nr: 6,
    name: "Zugangsdaten anlegen, aufdecken, löschen",
    async run(t) {
      const customer = await testCustomer(t);
      const name = `${PREFIX}zugang-${stamp()}`;
      const secret = `e2e-Netz-${stamp()}-Geheim`;
      const page = await t.page();
      // Zugänge sind seit Design-Welle 5 ein Kundenreiter nach Geräte (DK-09); die alte IT-Doku-Adresse leitet dorthin um.
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}`, { waitUntil: "domcontentloaded" });
      await page.locator("nav.customer-tabs").getByRole("link", { name: "Zugänge", exact: true }).click();
      await page.waitForURL(/\/zugaenge/);
      await page.locator("#rt-filter, h2:has-text('Noch keine Zugänge')").first().waitFor(); // Reiter fertig geladen
      await page.getByRole("button", { name: "Zugang anlegen" }).first().click();
      await page.locator("#rt-anwendung").fill(name);
      await page.locator("#rt-passwort").fill(secret);
      const [created] = await Promise.all([
        page.waitForResponse(isPost(`/customers/${customer.id}/access-credentials`)),
        page.getByRole("button", { name: "Anlegen", exact: true }).click(),
      ]);
      assert(created.status() === 201, `Anlegen: HTTP ${created.status()}`);
      const id = idOf(await created.json());
      let removed = false;
      t.onCleanup("Zugang in den Papierkorb legen", async () => {
        if (removed || !id) return;
        const r = await pageFetch(page, "DELETE", `/api/access-credentials/${id}`);
        if (![204, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`);
      });

      const row = page.locator("tr", { hasText: name });
      await row.waitFor();
      assert(!(await row.innerText()).includes(secret), "Passwort steht unmaskiert in der Liste");
      await row.getByRole("button", { name: "Passwort anzeigen" }).click();
      await page.locator("tr", { hasText: secret }).waitFor();
      assert((await row.getByRole("button", { name: /kopieren/ }).count()) === 1, "Kopieren-Knopf fehlt");

      await row.getByRole("button", { name: `Aktionen für ${name}` }).click();
      await page.locator(".menu-item", { hasText: "In den Papierkorb" }).click();
      const [deleted] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "DELETE" && new URL(r.url()).pathname.endsWith(`/access-credentials/${id}`)),
        page.getByRole("button", { name: "In den Papierkorb", exact: true }).click(),
      ]);
      assert(deleted.status() === 204, `Löschen: HTTP ${deleted.status()}`);
      removed = true;
      await row.waitFor({ state: "detached" });
    },
  },
  {
    nr: 17,
    name: "VLAN anlegen, ändern, Papierkorb",
    async run(t) {
      const customer = await testCustomer(t);
      const name = `${PREFIX}vlan-${stamp()}`;
      const page = await t.page();
      // Alte Adresse der VLAN-Seite: führt in den Abschnitt des Reiters Netzwerk, dort werden sie gepflegt.
      await page.goto(`${t.origin("doku")}/#/kunden/${customer.id}/vlans`, { waitUntil: "domcontentloaded" });
      await page.locator("#vlan-add-btn").click();
      // Die Nummer gibt es je Kunde nur einmal: aus der Uhrzeit, damit der Rest eines abgebrochenen Laufs nicht stört.
      await page.locator("#rt-vlan_id").fill(String(3000 + (Math.floor(Date.now() / 1000) % 1000)));
      await page.locator("#rt-name").fill(name);
      const [created] = await Promise.all([
        page.waitForResponse(isPost(`/customers/${customer.id}/vlans`)),
        page.getByRole("button", { name: "Anlegen", exact: true }).click(),
      ]);
      assert(created.status() === 201, `Anlegen: HTTP ${created.status()}`);
      const id = idOf(await created.json());
      let removed = false;
      t.onCleanup("VLAN in den Papierkorb legen", async () => {
        if (removed || !id) return;
        const r = await pageFetch(page, "DELETE", `/api/vlans/${id}`);
        if (![204, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`);
      });

      const row = page.locator("#netz-fold-vlan-body .list-row", { hasText: name });
      await row.getByRole("button", { name: /bearbeiten$/ }).click();
      await page.locator("#rt-bemerkung").fill("e2e-netz-bearbeitet");
      const [patched] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(`/vlans/${id}`)),
        page.getByRole("button", { name: "Speichern", exact: true }).click(),
      ]);
      assert(patched.status() === 200, `Ändern: HTTP ${patched.status()}`);
      await row.getByText("e2e-netz-bearbeitet").waitFor();

      await row.getByRole("button", { name: /in den Papierkorb$/ }).click();
      const [deleted] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "DELETE" && new URL(r.url()).pathname.endsWith(`/vlans/${id}`)),
        page.getByRole("button", { name: "In den Papierkorb", exact: true }).click(),
      ]);
      assert(deleted.status() === 204, `Papierkorb: HTTP ${deleted.status()}`);
      removed = true;
      await row.waitFor({ state: "detached" });
    },
  },
  {
    nr: 19,
    name: "Schrank: Kabel planen, vor Ort abhaken",
    async run(t) {
      const customer = await testCustomer(t);
      const tag = stamp();
      const names = { panel: `${PREFIX}patchfeld-${tag}`, sw: `${PREFIX}switch-${tag}` };
      const page = await t.page();
      const { rack, load, first } = await testRack(t, page, customer, tag, [[names.panel, "patchpanel"], [names.sw, "switch"]]);

      await page.goto(`${t.origin("doku")}/#/schrank/${rack}?modus=patchen`, { waitUntil: "domcontentloaded" });
      await page.getByRole("switch", { name: /Nur planen/ }).check();
      await page.locator(`.port[data-port-id="${portOf(first, names.panel, 5)}"]`).click();
      const [stuck] = await Promise.all([
        page.waitForResponse(isPost("/patch")),
        page.locator(`.port[data-port-id="${portOf(first, names.sw, 5)}"]`).click(),
      ]);
      assert(stuck.status() < 300, `Planen: HTTP ${stuck.status()}`);
      const cable = (await load()).connections[0];
      assert(cable && cable.planned === true, "das Kabel ist nicht als geplant eingetragen");

      await page.goto(`${t.origin("doku")}/#/schrank/${rack}?planung=1`, { waitUntil: "domcontentloaded" });
      const step = page.getByRole("checkbox", { name: new RegExp(names.sw) });
      await step.waitFor();
      const [done] = await Promise.all([page.waitForResponse(isPost("/plan/done")), step.check()]);
      assert(done.status() === 200, `Abhaken: HTTP ${done.status()}`);
      await page.getByText("1 von 1 erledigt").waitFor();
      assert((await load()).connections[0]?.planned === false, "das abgehakte Kabel gilt noch als geplant");
    },
  },
  {
    nr: 18,
    name: "Schrank: Gerät tauschen und zurücknehmen",
    async run(t) {
      const customer = await testCustomer(t);
      const tag = stamp();
      const names = { panel: `${PREFIX}patchfeld-${tag}`, old: `${PREFIX}switch-alt-${tag}`, neu: `${PREFIX}switch-neu-${tag}` };
      const page = await t.page();
      const { rack, call, load, first } = await testRack(t, page, customer, tag, [[names.panel, "patchpanel"], [names.old, "switch"]]);
      const { connection: { id: cable } } = await call("POST", "/api/connections", { port_a_id: portOf(first, names.panel, 3), port_b_id: portOf(first, names.old, 3), note: "e2e-netz" }, 201);

      await page.goto(`${t.origin("doku")}/#/schrank/${rack}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: `Weitere Aktionen für ${names.old}` }).first().click();
      await page.getByRole("menuitem", { name: "Gerät tauschen …" }).click();
      await page.locator("#qa-search").fill(names.neu);
      await page.locator("[data-hit]", { hasText: "Neues Gerät" }).click();
      await page.getByRole("button", { name: "Weiter: Anschlüsse zuordnen" }).click();
      const [swapped] = await Promise.all([
        page.waitForResponse(isPost("/swap")),
        page.getByRole("button", { name: "Jetzt tauschen" }).click(),
      ]);
      assert(swapped.status() === 201, `Tauschen: HTTP ${swapped.status()}`);
      const bar = page.locator(".hint-bar", { hasText: "Getauscht:" });
      await bar.waitFor();
      const after = await load();
      const moved = after.connections.find((c) => c.id === cable);
      assert(!after.devices.some((d) => d.name === names.old), "das alte Gerät steckt noch im Schrank");
      assert(moved && [moved.port_a_id, moved.port_b_id].includes(portOf(after, names.neu, 3)), "das Kabel steckt nicht an Anschluss 3 des neuen Geräts");

      await bar.getByRole("button", { name: "Zurücknehmen" }).click();
      const [undone] = await Promise.all([
        page.waitForResponse(isPost("/undo")),
        page.getByRole("button", { name: "Zurücknehmen", exact: true }).last().click(),
      ]);
      assert(undone.status() === 200, `Zurücknehmen: HTTP ${undone.status()}`);
      await bar.waitFor({ state: "detached" });
      const back = await load();
      const home = back.connections.find((c) => c.id === cable);
      assert(home && [home.port_a_id, home.port_b_id].includes(portOf(first, names.old, 3)), "das Kabel steckt nach dem Zurücknehmen nicht wieder am alten Gerät");
      assert(!back.devices.some((d) => d.name === names.neu), "das neue Gerät steckt noch im Schrank");
    },
  },
  {
    nr: 8,
    name: "RMM-Lagebild und Alarmliste",
    async run(t) {
      const page = await t.page();
      await page.goto(`${t.origin("doku")}/#/rmm`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { level: 2, name: "Gerätegesundheit" }).waitFor();
      await page.goto(`${t.origin("doku")}/#/rmm/alarme`, { waitUntil: "domcontentloaded" });
      await page.locator("#wl-q").waitFor();
      await page.getByRole("link", { name: "Offen", exact: true }).waitFor();
    },
  },
  {
    nr: 9,
    name: "Alarmregel anlegen und löschen",
    async run(t) {
      const name = `${PREFIX}regel-${stamp()}`;
      const page = await t.page();
      await page.goto(`${t.origin("doku")}/#/rmm/benachrichtigungen`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "Regel anlegen" }).first().click();
      await page.locator("#nr-name").fill(name);
      await page.locator("#nr-channel").selectOption("email");
      // Reservierte Adresse und Regel aus: nichts davon kann je eine Nachricht auslösen.
      await page.locator("#nr-recipients").fill("e2e-netz@example.invalid");
      await page.locator("#nr-enabled").uncheck();
      const [created] = await Promise.all([
        page.waitForResponse(isPost("/rmm/notification-rules")),
        page.getByRole("button", { name: "Speichern", exact: true }).click(),
      ]);
      assert(created.status() < 300, `Anlegen: HTTP ${created.status()}`);
      const id = idOf(await created.json());
      let removed = false;
      t.onCleanup("Alarmregel löschen", async () => {
        if (removed || !id) return;
        const r = await pageFetch(page, "DELETE", `/api/rmm/notification-rules/${id}`);
        if (![200, 204, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`);
      });
      const row = page.locator("tr", { hasText: name });
      await row.waitFor();
      // Zeilenaktionen liegen seit dem Nachlauf der Design-Welle 3 im Zeilenmenü (Löschen rot und zuletzt).
      await page.getByRole("button", { name: `Aktionen für ${name}` }).click();
      await page.locator(".menu-item", { hasText: "Löschen" }).click();
      const [deleted] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "DELETE" && new URL(r.url()).pathname.endsWith(`/notification-rules/${id}`)),
        page.getByRole("button", { name: "Löschen", exact: true }).last().click(),
      ]);
      assert(deleted.status() < 300, `Löschen: HTTP ${deleted.status()}`);
      removed = true;
      await row.waitFor({ state: "detached" });
    },
  },
];
