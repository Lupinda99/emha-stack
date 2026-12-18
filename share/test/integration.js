// Integration tests against the live server inside the container. Run:
//   docker exec stack-share-1 node test/integration.js
// Creates its own shares (title prefixed "__itest__") and purges them at the end.
const assert = require("node:assert/strict");
const BASE = "http://localhost:3000";
const SECRET = process.env.INTERNAL_SECRET;
// Ausbau-Runde 2026-09-24 "Rückverweise": die neuen /api/internal/* Routen prüfen ausschließlich
// CUSTOMERS_INTERNAL_SECRET, nicht INTERNAL_SECRET oben -- muss beim `docker exec` mitgegeben sein
// (echter Wert aus der Umgebung des Containers, kein Test-Geheimnis).
const CUSTOMERS_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET;
const STAFF = { "X-Internal-Auth": SECRET, "X-Authentik-Email": "itest@emha.app", "X-Authentik-Username": "itest", "Content-Type": "application/json" };
const PUB = (extra = {}) => ({ "X-Internal-Auth": SECRET, ...extra });
const results = [];
const created = [];

async function t(name, fn) {
  try {
    await fn();
    results.push(["ok", name]);
    console.log("ok   ", name);
  } catch (e) {
    results.push(["FAIL", name, e]);
    console.log("FAIL ", name, "\n     ", e && e.stack);
  }
}

async function api(method, p, body, headers = STAFF) {
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

async function uploadOneChunk(shareIdOrToken, uploadsPath, filename, content, extraInit = {}) {
  const init = await api("POST", uploadsPath, { filename, size: content.length, mime: "text/plain", ...extraInit }, extraInit.password !== undefined || extraInit.senderName !== undefined ? PUB({ "Content-Type": "application/json" }) : STAFF);
  assert.equal(init.status, 201, JSON.stringify(init.json));
  const { uploadId } = init.json;
  const chunkHeaders = extraInit.senderName !== undefined ? PUB({ "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" }) : { ...STAFF, "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" };
  const chunk = await fetch(BASE + uploadsPath + "/" + uploadId, { method: "PUT", headers: chunkHeaders, body: content });
  assert.equal(chunk.status, 200);
  const complete = await api("POST", uploadsPath + "/" + uploadId + "/complete", {}, extraInit.senderName !== undefined ? PUB({ "Content-Type": "application/json" }) : STAFF);
  return complete;
}

(async () => {
  let sendId, sendToken, fileId;
  await t("staff: create send share", async () => {
    const r = await api("POST", "/api/shares", { kind: "send", title: "__itest__send", ttl: "1h" });
    assert.equal(r.status, 201);
    sendId = r.json.id;
    sendToken = r.json.token;
    created.push(sendId);
  });

  await t("staff: chunked upload attaches a file", async () => {
    const r = await uploadOneChunk(sendId, `/api/shares/${sendId}/uploads`, "hello.txt", "hallo welt");
    assert.equal(r.status, 201);
    assert.equal(r.json.fileCount, 1);
    fileId = r.json.files[0].id;
  });

  await t("public: download page and file download work with no auth headers beyond the proxy secret", async () => {
    const page = await fetch(BASE + `/d/${sendToken}`, { headers: PUB() });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /hello\.txt/);

    const dl = await fetch(BASE + `/d/${sendToken}/files/${fileId}`, { headers: PUB() });
    assert.equal(dl.status, 200);
    assert.equal(await dl.text(), "hallo welt");
  });

  await t("public: unknown token answers exactly like an unavailable one (no existence oracle), not a stack trace", async () => {
    const r = await fetch(BASE + `/d/does-not-exist`, { headers: PUB() });
    assert.equal(r.status, 404);
    const html = await r.text();
    assert.match(html, /nicht mehr gültig/);
    const bad = await fetch(BASE + `/d/${encodeURIComponent("kein token!")}`, { headers: PUB() });
    assert.equal(bad.status, 404);
    assert.match(await bad.text(), /Seite nicht gefunden/);
  });

  let reqId, reqToken;
  await t("staff: create file-request share", async () => {
    const r = await api("POST", "/api/shares", { kind: "request", title: "__itest__request", ttl: "1h" });
    assert.equal(r.status, 201);
    reqId = r.json.id;
    reqToken = r.json.token;
    created.push(reqId);
  });

  await t("public: file request accepts a clean upload and marks it unseen", async () => {
    const r = await uploadOneChunk(reqId, `/u/${reqToken}/uploads`, "logs.txt", "log inhalt", { senderName: "Kunde Test" });
    assert.equal(r.status, 201);
    const detail = await api("GET", `/api/shares?kind=request&q=__itest__request`);
    const item = detail.json.items.find((i) => i.id === reqId);
    assert.equal(item.newCount, 1);
    assert.equal(item.files[0].uploaderName, "Kunde Test");
  });

  await t("public: file request rejects a blocked extension even disguised with a safe mime", async () => {
    const init = await api("POST", `/u/${reqToken}/uploads`, { filename: "evil.exe", size: 2, mime: "text/plain", senderName: "Kunde Test" }, PUB({ "Content-Type": "application/json" }));
    assert.equal(init.status, 201);
    const uploadId = init.json.uploadId;
    await fetch(BASE + `/u/${reqToken}/uploads/${uploadId}`, { method: "PUT", headers: PUB({ "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" }), body: "MZ" });
    const complete = await api("POST", `/u/${reqToken}/uploads/${uploadId}/complete`, {}, PUB({ "Content-Type": "application/json" }));
    assert.equal(complete.status, 400);
    assert.match(complete.json.error, /nicht erlaubt/);
  });

  await t("public: maxDownloads:1 lets the one download through, then blocks and frees disk", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__once", ttl: "1h", maxDownloads: 1 });
    const id = create.json.id;
    const token = create.json.token;
    created.push(id);
    const complete = await uploadOneChunk(id, `/api/shares/${id}/uploads`, "once.txt", "once-content");
    const fileId = complete.json.files[0].id;

    const dl1 = await fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() });
    assert.equal(dl1.status, 200);
    assert.equal(await dl1.text(), "once-content");

    const dl2 = await fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() });
    assert.equal(dl2.status, 410);
  });

  // A7-Audit (TOCTOU): guardDownload() prüfte maxDownloads bisher auf einer Kopie des Index, die
  // eigentliche Erhöhung passierte danach in einem eigenen store.mutate() — zwei gleichzeitige
  // Anfragen auf einen Einmal-Download konnten beide durchkommen. reserveDownload() macht beides
  // jetzt in einem Schritt.
  await t("public: two CONCURRENT requests on a maxDownloads:1 link — exactly one 200, one 410, downloadCount stays 1", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__race", ttl: "1h", maxDownloads: 1 });
    const id = create.json.id;
    const token = create.json.token;
    created.push(id);
    // Groß genug, dass beide Anfragen beim Server gleichzeitig "in flight" sind.
    const complete = await uploadOneChunk(id, `/api/shares/${id}/uploads`, "race.txt", "race-" + "x".repeat(200000));
    const fileId = complete.json.files[0].id;

    const [r1, r2] = await Promise.all([fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() }), fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() })]);
    const statuses = [r1.status, r2.status].sort();
    await Promise.all([r1.text().catch(() => {}), r2.text().catch(() => {})]);
    assert.deepEqual(statuses, [200, 410], `erwartet genau ein 200 und ein 410, bekommen ${JSON.stringify(statuses)}`);

    const after = await api("GET", `/api/shares?q=__itest__race`);
    const item = after.json.items.find((i) => i.id === id);
    assert.equal(item.downloadCount, 1, `downloadCount muss genau 1 sein, ist ${item.downloadCount}`);
  });

  // A7-Audit: der Zähler stieg bisher VOR dem Senden — ein abgebrochener Download verbrauchte den
  // Einmal-Download, ohne dass die Datei je vollständig ankam.
  // Review-Nachbesserung (MITTEL): die erste Fassung gab die Reservierung bei JEDEM Abbruch
  // zurück, auch kurz vor dem Ende — ein Einmal-Link ließe sich damit beliebig oft bis knapp vor
  // Schluss laden und dann absichtlich trennen, um ihn erneut zu "verbrauchen". Jetzt zählt die
  // Übertragung als verbraucht, sobald der erste Byte gesendet wurde; nur ein Abbruch VOR dem
  // ersten Byte gibt die Reservierung noch zurück.
  await t("public: aborting a download AFTER it started sending data still consumes the reservation (no repeated free access)", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__abort", ttl: "1h", maxDownloads: 1 });
    const id = create.json.id;
    const token = create.json.token;
    created.push(id);
    const complete = await uploadOneChunk(id, `/api/shares/${id}/uploads`, "abort.txt", "abort-" + "y".repeat(2000000));
    const fileId = complete.json.files[0].id;

    const res = await fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() });
    assert.equal(res.status, 200);
    // Mindestens einen Chunk tatsächlich lesen — erst dann ist sicher, dass der Server bereits
    // Bytes gesendet hat (res.headersSent), nicht bloß eine Verbindung aufgebaut wurde.
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.ok(first.value && first.value.length > 0, "es muss tatsächlich schon Dateiinhalt angekommen sein");
    await reader.cancel(); // Abbruch NACH dem ersten Byte

    await new Promise((r) => setTimeout(r, 300)); // dem "close"-Handler Zeit geben

    const afterAbort = await api("GET", `/api/shares?q=__itest__abort`);
    const item = afterAbort.json.items.find((i) => i.id === id);
    assert.equal(item.downloadCount, 1, `ein Abbruch NACH dem ersten Byte muss den Einmal-Download trotzdem verbrauchen, downloadCount ist ${item.downloadCount}`);

    // Ein zweiter Versuch muss jetzt geblockt sein — genau der Punkt des Fixes.
    const second = await fetch(BASE + `/d/${token}/files/${fileId}`, { headers: PUB() });
    assert.equal(second.status, 410, "ein zweiter Versuch nach dem abgebrochenen, aber schon begonnenen Download muss blockiert sein");
  });

  await t("public: aborting a download BEFORE any data was sent still releases the reservation (file already gone)", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__abort2", ttl: "1h", maxDownloads: 1 });
    const id = create.json.id;
    created.push(id);
    const complete = await uploadOneChunk(id, `/api/shares/${id}/uploads`, "gone.txt", "wird geloescht");
    const fileId = complete.json.files[0].id;
    // Die Registrierung findet die Datei nicht mehr auf der Platte -- release-Pfad VOR dem
    // Senden, unabhängig vom neuen headersSent-Verhalten oben. storedName ist ein internes Detail
    // und steht nicht in der API-Antwort (toApiShare) -- direkt aus index.json lesen, das läuft
    // hier im selben Container.
    const fs = require("node:fs");
    const path = require("node:path");
    const index = JSON.parse(fs.readFileSync("/data/shares/index.json", "utf8"));
    const rawEntry = index.shares.find((s) => s.id === id);
    fs.unlinkSync(path.join("/data/shares/files", rawEntry.files[0].storedName));

    const gone = await fetch(BASE + `/d/${create.json.token}/files/${fileId}`, { headers: PUB() });
    assert.equal(gone.status, 410);

    const after = await api("GET", `/api/shares?q=__itest__abort2`);
    const item = after.json.items.find((i) => i.id === id);
    assert.equal(item.downloadCount, 0, "wurde nichts gesendet (Datei fehlt), muss die Reservierung zurückgegeben werden");
  });

  let pwId, pwToken;
  await t("staff: password-protected multi-file share gates downloads behind a grant cookie", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__pw", ttl: "1h", password: "hunter2" });
    pwId = create.json.id;
    pwToken = create.json.token;
    created.push(pwId);
    await uploadOneChunk(pwId, `/api/shares/${pwId}/uploads`, "a.txt", "aaa");
    await uploadOneChunk(pwId, `/api/shares/${pwId}/uploads`, "b.txt", "bbb");

    const locked = await fetch(BASE + `/d/${pwToken}`, { headers: PUB() });
    assert.match(await locked.text(), /Passwort erforderlich|Passwort/);

    const wrong = await fetch(BASE + `/d/${pwToken}/unlock`, { method: "POST", headers: PUB({ "Content-Type": "application/x-www-form-urlencoded" }), body: "password=nope", redirect: "manual" });
    assert.equal(wrong.status, 401);

    const ok = await fetch(BASE + `/d/${pwToken}/unlock`, { method: "POST", headers: PUB({ "Content-Type": "application/x-www-form-urlencoded" }), body: "password=hunter2", redirect: "manual" });
    assert.equal(ok.status, 303);
    const cookie = ok.headers.get("set-cookie").split(";")[0];

    const zip = await fetch(BASE + `/d/${pwToken}/zip`, { headers: PUB({ cookie }) });
    assert.equal(zip.status, 200);
    assert.equal(zip.headers.get("content-type"), "application/zip");
  });

  // A7-Audit (grants-Leck): grants wurde nie aufgeräumt UND ein altes Freigabe-Cookie blieb nach
  // einem Passwortwechsel bis zu 6 Stunden gültig — es bewies nur "kannte irgendwann EIN gültiges
  // Passwort", nicht das aktuelle.
  await t("staff: changing the password revokes an existing grant cookie immediately", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__grants", ttl: "1h", password: "erstesPasswort" });
    const id = create.json.id;
    const token = create.json.token;
    created.push(id);

    const unlock = await fetch(BASE + `/d/${token}/unlock`, { method: "POST", headers: PUB({ "Content-Type": "application/x-www-form-urlencoded" }), body: "password=erstesPasswort", redirect: "manual" });
    assert.equal(unlock.status, 303);
    const cookie = unlock.headers.get("set-cookie").split(";")[0];

    const before = await fetch(BASE + `/d/${token}`, { headers: PUB({ cookie }) });
    assert.doesNotMatch(await before.text(), /Passwort erforderlich/, "das Cookie muss die Seite jetzt noch entsperren");

    const patch = await api("PATCH", `/api/shares/${id}`, { password: "zweitesPasswort" });
    assert.equal(patch.status, 200);

    const after = await fetch(BASE + `/d/${token}`, { headers: PUB({ cookie }) });
    assert.match(await after.text(), /Passwort erforderlich/, "das ALTE Cookie darf nach dem Passwortwechsel nicht mehr entsperren");
  });

  await t("staff: locking a share (disabled:true) revokes an existing grant cookie immediately", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__lockgrants", ttl: "1h", password: "sperrPasswort" });
    const id = create.json.id;
    const token = create.json.token;
    created.push(id);

    const unlock = await fetch(BASE + `/d/${token}/unlock`, { method: "POST", headers: PUB({ "Content-Type": "application/x-www-form-urlencoded" }), body: "password=sperrPasswort", redirect: "manual" });
    const cookie = unlock.headers.get("set-cookie").split(";")[0];

    const patch = await api("PATCH", `/api/shares/${id}`, { disabled: true });
    assert.equal(patch.status, 200);

    const after = await fetch(BASE + `/d/${token}`, { headers: PUB({ cookie }) });
    assert.equal(after.status, 404, "eine gesperrte Freigabe ist gar nicht mehr oeffentlich erreichbar, auch nicht mit altem Cookie");
  });

  await t("staff: trash -> restore -> purge lifecycle", async () => {
    const create = await api("POST", "/api/shares", { kind: "send", title: "__itest__trash", ttl: "1h" });
    const id = create.json.id;
    created.push(id);
    const del = await api("DELETE", `/api/shares/${id}`);
    assert.equal(del.status, 204);
    const listActive = await api("GET", "/api/shares?q=__itest__trash");
    assert.equal(listActive.json.items.length, 0);
    const listTrash = await api("GET", "/api/shares?status=trash&q=__itest__trash");
    assert.equal(listTrash.json.items.length, 1);
    const restore = await api("POST", `/api/shares/${id}/restore`);
    assert.equal(restore.status, 200);
    assert.equal(restore.json.status, "active");
  });

  // --- Zuordnung zu Kunde/Ticket (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 3) -----
  let assignedId, assignedToken;
  await t("staff: Freigabe mit Kunde (Freitext) + Ticket anlegen, beides in der Antwort", async () => {
    const r = await api("POST", "/api/shares", {
      kind: "send",
      title: "__itest__assigned",
      ttl: "1h",
      customer: { name: "__itest__ Musterbau GmbH" },
      ticket: { number: "__itest__9001", url: "https://tickets.example.test/#/tickets/9001" },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.customerName, "__itest__ Musterbau GmbH");
    assert.equal(r.json.customerCentralId, null, "ohne central_id (Freitext) bleibt sie null");
    assert.equal(r.json.ticketNumber, "__itest__9001");
    assert.equal(r.json.ticketUrl, "https://tickets.example.test/#/tickets/9001");
    assignedId = r.json.id;
    assignedToken = r.json.token;
    created.push(assignedId);
  });

  await t("staff: GET /api/shares?customer=/&ticket= filtert auf die Zuordnung", async () => {
    const byTicket = await api("GET", "/api/shares?ticket=__itest__9001");
    assert.ok(byTicket.json.items.some((i) => i.id === assignedId));
    const byOtherTicket = await api("GET", "/api/shares?ticket=__itest__nichtvorhanden");
    assert.ok(!byOtherTicket.json.items.some((i) => i.id === assignedId));
  });

  await t("staff: PATCH kann die Zuordnung ändern und mit null wieder entfernen", async () => {
    const changed = await api("PATCH", `/api/shares/${assignedId}`, { ticket: { number: "__itest__9002" } });
    assert.equal(changed.json.ticketNumber, "__itest__9002");
    const cleared = await api("PATCH", `/api/shares/${assignedId}`, { customer: null, ticket: null });
    assert.equal(cleared.json.customerName, null);
    assert.equal(cleared.json.ticketNumber, null);
  });

  await t("intern: /api/internal/tickets/:number/shares -- falsches/fehlendes Secret ist 404, nie 403", async () => {
    const noAuth = await fetch(BASE + "/api/internal/tickets/__itest__9001/shares", { headers: PUB() });
    assert.equal(noAuth.status, 404);
    const wrong = await fetch(BASE + "/api/internal/tickets/__itest__9001/shares", { headers: PUB({ "X-Internal-Auth": "falsch" }) });
    assert.equal(wrong.status, 404);
  });

  await t("intern: /api/internal/tickets/:number/shares findet die zugeordnete Freigabe, keine Geheimnisse in der Antwort", async () => {
    // Re-Zuordnung fuer diesen Test (die vorherige wurde oben wieder geloescht).
    await api("PATCH", `/api/shares/${assignedId}`, { ticket: { number: "__itest__9003" } });
    if (!CUSTOMERS_SECRET) {
      console.log("     (CUSTOMERS_INTERNAL_SECRET nicht gesetzt -- interne Kundenstamm-Routen werden übersprungen)");
      return;
    }
    const r = await fetch(BASE + "/api/internal/tickets/__itest__9003/shares", { headers: { "X-Internal-Auth": CUSTOMERS_SECRET } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.ok(body.shares.some((s) => s.id === assignedId));
    const text = JSON.stringify(body);
    assert.doesNotMatch(text, /token|passwordHash/i, "die Ticket-Fan-out-Antwort darf keine Tokens/Passwort-Hashes tragen");
  });

  await t("intern: /api/internal/customers/:centralId/summary zaehlt aktive Freigaben, falsches Secret ist 404", async () => {
    if (!CUSTOMERS_SECRET) return;
    const wrong = await fetch(BASE + "/api/internal/customers/__itest__central/summary", { headers: { "X-Internal-Auth": "falsch" } });
    assert.equal(wrong.status, 404);
    await api("PATCH", `/api/shares/${assignedId}`, { customer: { name: "__itest__ Musterbau GmbH", centralId: "__itest__central" } });
    const r = await fetch(BASE + "/api/internal/customers/__itest__central/summary", { headers: { "X-Internal-Auth": CUSTOMERS_SECRET } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.items[0].label, "Aktive Freigaben");
    assert.ok(body.items[0].value >= 1);
    assert.ok(body.items[0].url.includes("__itest__central"));
  });

  await t("öffentlich: /d/:token zeigt NIE die Zuordnung (Kundenname/Ticketnummer/-URL)", async () => {
    const page = await fetch(BASE + `/d/${assignedToken}`, { headers: PUB() });
    const html = await page.text();
    assert.doesNotMatch(html, /Musterbau/, "Kundenname darf im öffentlichen Download-Pfad nicht erscheinen");
    assert.doesNotMatch(html, /__itest__9/, "Ticketnummer darf im öffentlichen Download-Pfad nicht erscheinen");
    assert.doesNotMatch(html, /tickets\.example\.test/, "Ticket-URL darf im öffentlichen Download-Pfad nicht erscheinen");
  });

  // --- Härtung Welle 2 (2026-09-26) -----------------------------------------------------------
  // Jede Gruppe bekommt eine eigene (Dokumentations-)Adresse per X-Forwarded-For, damit die
  // öffentlichen Rate-Limits der Tests oben nicht mitzählen (localhost gilt als vertrauter Proxy).
  const FROM = (ip, extra = {}) => PUB({ "X-Forwarded-For": ip, ...extra });
  async function staffUpload(id, filename, content, mime) {
    const init = await api("POST", `/api/shares/${id}/uploads`, { filename, size: Buffer.byteLength(content), mime });
    assert.equal(init.status, 201, JSON.stringify(init.json));
    const put = await fetch(BASE + `/api/shares/${id}/uploads/${init.json.uploadId}`, { method: "PUT", headers: { ...STAFF, "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" }, body: content });
    assert.equal(put.status, 200);
    return api("POST", `/api/shares/${id}/uploads/${init.json.uploadId}/complete`, {});
  }
  async function publicInit(token, ip, filename, size) {
    return api("POST", `/u/${token}/uploads`, { filename, size, mime: "text/plain", senderName: "Kunde W2" }, FROM(ip, { "Content-Type": "application/json" }));
  }

  await t("w2: gesperrte Anfrage nimmt über eine vorher gestartete Sitzung keine Datei mehr an", async () => {
    const c = await api("POST", "/api/shares", { kind: "request", title: "__itest__w2closed", ttl: "1h" });
    created.push(c.json.id);
    const init = await publicInit(c.json.token, "198.51.100.11", "a.txt", 3);
    assert.equal(init.status, 201);
    await api("PATCH", `/api/shares/${c.json.id}`, { disabled: true });
    const put = await fetch(BASE + `/u/${c.json.token}/uploads/${init.json.uploadId}`, { method: "PUT", headers: FROM("198.51.100.11", { "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" }), body: "abc" });
    assert.equal(put.status, 410);
    const done = await api("POST", `/u/${c.json.token}/uploads/${init.json.uploadId}/complete`, {}, FROM("198.51.100.11", { "Content-Type": "application/json" }));
    assert.notEqual(done.status, 201);
    const list = await api("GET", `/api/shares?id=${c.json.id}&status=all`);
    assert.equal(list.json.items[0].fileCount, 0);
  });

  await t("w2: maxFiles zählt parallel gestartete Sitzungen mit", async () => {
    const c = await api("POST", "/api/shares", { kind: "request", title: "__itest__w2room", ttl: "1h", maxFiles: 1 });
    created.push(c.json.id);
    const a = await publicInit(c.json.token, "198.51.100.12", "a.txt", 3);
    const b = await publicInit(c.json.token, "198.51.100.12", "b.txt", 3);
    assert.equal(a.status, 201);
    assert.equal(b.status, 400, "zweite Sitzung darf bei maxFiles:1 nicht starten");
  });

  await t("w2: Vorschau nur, wenn die Kopfbytes den Typ bestätigen; Bild in CSP-Sandbox", async () => {
    const c = await api("POST", "/api/shares", { kind: "send", title: "__itest__w2preview", ttl: "1h" });
    created.push(c.json.id);
    const fake = await staffUpload(c.json.id, "fake.png", "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", "image/png");
    const fakeId = fake.json.files.find((f) => f.filename === "fake.png").id;
    const r1 = await fetch(BASE + `/d/${c.json.token}/preview/${fakeId}`, { headers: FROM("198.51.100.13") });
    assert.equal(r1.status, 404, "als PNG angekündigtes SVG darf nicht inline ausgeliefert werden");
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const real = await staffUpload(c.json.id, "echt.png", png, "image/png");
    const realId = real.json.files.find((f) => f.filename === "echt.png").id;
    const r2 = await fetch(BASE + `/d/${c.json.token}/preview/${realId}`, { headers: FROM("198.51.100.13") });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("content-type"), "image/png");
    assert.match(r2.headers.get("content-security-policy") || "", /sandbox/);
  });

  await t("Vorschau zählt wie ein Download: Einmal-Link ist danach verbraucht (2026-12-03)", async () => {
    const c = await api("POST", "/api/shares", { kind: "send", title: "__itest__previewcount", ttl: "1h", maxDownloads: 1 });
    created.push(c.json.id);
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const up = await staffUpload(c.json.id, "bild.png", png, "image/png");
    const id = up.json.files.find((f) => f.filename === "bild.png").id;
    const first = await fetch(BASE + `/d/${c.json.token}/preview/${id}`, { headers: FROM("198.51.100.15") });
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const again = await fetch(BASE + `/d/${c.json.token}/preview/${id}`, { headers: FROM("198.51.100.15") });
    assert.equal(again.status, 410, "zweite Vorschau nach verbrauchtem Limit");
    const dl = await fetch(BASE + `/d/${c.json.token}/files/${id}`, { headers: FROM("198.51.100.15") });
    assert.equal(dl.status, 410, "Download nach verbrauchtem Limit");
    const after = (await api("GET", `/api/shares?id=${c.json.id}`)).json.items[0];
    assert.equal(after.downloadCount, 1);
  });

  await t("w2: Mitarbeiter lädt eingegangene Kundendatei herunter (Anhang, Sandbox, gesehen, Protokoll)", async () => {
    const c = await api("POST", "/api/shares", { kind: "request", title: "__itest__w2fetch", ttl: "1h" });
    created.push(c.json.id);
    const init = await publicInit(c.json.token, "198.51.100.14", "rechnung.html", 22);
    await fetch(BASE + `/u/${c.json.token}/uploads/${init.json.uploadId}`, { method: "PUT", headers: FROM("198.51.100.14", { "X-Chunk-Offset": "0", "Content-Type": "application/octet-stream" }), body: "<script>x()</script>ab" });
    const done = await api("POST", `/u/${c.json.token}/uploads/${init.json.uploadId}/complete`, {}, FROM("198.51.100.14", { "Content-Type": "application/json" }));
    assert.equal(done.status, 201);
    const before = (await api("GET", `/api/shares?id=${c.json.id}`)).json.items[0];
    const fileId = before.files[0].id;
    assert.equal(before.files[0].seen, false);
    const dl = await fetch(BASE + `/api/shares/${c.json.id}/files/${fileId}`, { headers: STAFF });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get("content-disposition") || "", /^attachment/);
    assert.equal(dl.headers.get("content-type"), "application/octet-stream");
    assert.match(dl.headers.get("content-security-policy") || "", /sandbox/);
    assert.equal(await dl.text(), "<script>x()</script>ab");
    const after = (await api("GET", `/api/shares?id=${c.json.id}`)).json.items[0];
    assert.equal(after.files[0].seen, true);
    const types = after.events.map((e) => e.type);
    assert.ok(types.includes("upload") && types.includes("staff-download"), JSON.stringify(types));
    const up = after.events.find((e) => e.type === "upload");
    assert.equal(up.ip, "198.51.100.0/24", "IP nur gekürzt im Protokoll");
    const missing = await fetch(BASE + `/api/shares/${c.json.id}/files/gibtsnicht`, { headers: STAFF });
    assert.equal(missing.status, 404);
  });

  await t("w2: öffentlicher Download steht im Protokoll, /d/ zeigt es nie", async () => {
    const c = await api("POST", "/api/shares", { kind: "send", title: "__itest__w2log", ttl: "1h" });
    created.push(c.json.id);
    const up = await staffUpload(c.json.id, "log.txt", "protokoll", "text/plain");
    const fid = up.json.files[0].id;
    const dl = await fetch(BASE + `/d/${c.json.token}/files/${fid}`, { headers: FROM("198.51.100.15", { "User-Agent": "curl/8" }) });
    assert.equal(dl.status, 200);
    await dl.text();
    const item = (await api("GET", `/api/shares?id=${c.json.id}`)).json.items[0];
    const ev = item.events.find((e) => e.type === "download");
    assert.ok(ev, JSON.stringify(item.events));
    assert.equal(ev.file, "log.txt");
    assert.equal(ev.ip, "198.51.100.0/24");
    assert.equal(ev.ua, "Skript");
    const page = await (await fetch(BASE + `/d/${c.json.token}`, { headers: FROM("198.51.100.15") })).text();
    assert.doesNotMatch(page, /198\.51\.100/);
  });

  // Paket service-auth: ein gültiges Dienst-Token eines nicht erlaubten Absenders (hier share an
  // sich selbst) öffnet die Console-Route nicht. Ohne SERVICE_KEY_SHARE (Übergang) nicht prüfbar.
  await t("intern (service-auth): Token eines nicht erlaubten Absenders ist 404", async () => {
    const token = require("@emha/stack-core/service-auth").signServiceToken({ iss: "share", aud: "share" });
    if (!token) return;
    const r = await fetch(BASE + "/api/internal/attention", { headers: { "X-Service-Token": token } });
    assert.equal(r.status, 404);
  });

  await t("w2: Ticket-URL mit javascript: wird verworfen", async () => {
    const c = await api("POST", "/api/shares", { kind: "send", title: "__itest__w2url", ttl: "1h", ticket: { number: "__itest__w2", url: "javascript:alert(document.cookie)" } });
    created.push(c.json.id);
    assert.equal(c.json.ticketNumber, "__itest__w2");
    assert.equal(c.json.ticketUrl, null);
  });

  await t("w2: Rate-Limit lässt sich nicht per gefälschtem X-Forwarded-For umgehen", async () => {
    const c = await api("POST", "/api/shares", { kind: "send", title: "__itest__w2xff", ttl: "1h", password: "richtig-geheim" });
    created.push(c.json.id);
    let last;
    for (let i = 0; i < 21; i++) {
      last = await fetch(BASE + `/d/${c.json.token}/unlock`, { method: "POST", headers: PUB({ "X-Forwarded-For": `${i + 20}.1.2.3, 203.0.113.7`, "Content-Type": "application/x-www-form-urlencoded" }), body: "password=falsch", redirect: "manual" });
      await last.text();
    }
    assert.equal(last.status, 429, "die 21. Anfrage derselben echten Adresse muss gebremst werden");
  });

  // P9 portal-eins: „Im Kundenportal anzeigen“ beim Anlegen/Ändern, interne Portal-Routen gesperrt.
  await t("p9: Portal-Sichtbarkeit nur für send mit Kunde aus dem Kundenstamm", async () => {
    assert.equal((await api("POST", "/api/shares", { kind: "send", title: "__itest__p9a", ttl: "1h", portalVisible: true })).status, 400);
    assert.equal((await api("POST", "/api/shares", { kind: "request", title: "__itest__p9b", ttl: "1h", portalVisible: true, customer: { name: "__itest__ Kunde", centralId: "itest-central" } })).status, 400);
    const ok = await api("POST", "/api/shares", { kind: "send", title: "__itest__p9c", ttl: "1h", portalVisible: true, customer: { name: "__itest__ Kunde", centralId: "itest-central" } });
    created.push(ok.json.id);
    assert.equal(ok.status, 201);
    assert.equal(ok.json.portalVisible, true);
    assert.equal(ok.json.portalCustomerId, "itest-central");
    const cleared = await api("PATCH", `/api/shares/${ok.json.id}`, { customer: null });
    assert.equal(cleared.json.portalVisible, false, "ohne Kunde nicht mehr im Portal");
  });

  await t("p9: /api/internal/portal/* ohne Portal-Geheimnis und Kontext ist 404", async () => {
    for (const p of ["/api/internal/portal/shares", "/api/internal/portal/uploads"]) {
      const r = await fetch(BASE + p, { headers: PUB() });
      assert.equal(r.status, 404, p);
    }
  });

  // Aufraeumen: alle im Test angelegten Freigaben wieder entfernen.
  for (const id of created) {
    await api("DELETE", `/api/shares/${id}/purge`).catch(() => {});
  }

  const fails = results.filter((r) => r[0] === "FAIL");
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  if (fails.length) process.exit(1);
})();
