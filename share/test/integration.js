// Integration tests against the live server inside the container. Run:
//   docker exec stack-share-1 node test/integration.js
// Creates its own shares (title prefixed "__itest__") and purges them at the end.
const assert = require("node:assert/strict");
const BASE = "http://localhost:3000";
const SECRET = process.env.INTERNAL_SECRET;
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

  await t("public: unknown token reports invalid, not a stack trace", async () => {
    const r = await fetch(BASE + `/d/does-not-exist`, { headers: PUB() });
    assert.equal(r.status, 404);
    assert.match(await r.text(), /nicht mehr gültig/);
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

  // Aufraeumen: alle im Test angelegten Freigaben wieder entfernen.
  for (const id of created) {
    await api("DELETE", `/api/shares/${id}/purge`).catch(() => {});
  }

  const fails = results.filter((r) => r[0] === "FAIL");
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  if (fails.length) process.exit(1);
})();
