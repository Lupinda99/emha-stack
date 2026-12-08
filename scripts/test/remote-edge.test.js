// Fernsteuerung (MeshCentral) an der Kante: die Oberfläche von remote.{$DOMAIN} liegt hinter SSO und
// dem Recht aus doku, öffentlich bleiben nur die Agent-Pfade (Paket remote-sicher, 2026-09-26;
// vorher hing der ganze Host samt Login-Formular des Admin-Dienstkontos ohne SSO im Netz).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const caddyfile = fs.readFileSync(path.join(root, "caddy", "Caddyfile"), "utf8");

// Block eines Hosts bzw. Snippets: von der Kopfzeile bis zur schließenden Klammer auf Spalte 0.
function block(head) {
  const start = caddyfile.indexOf(`\n${head} {\n`);
  assert.ok(start >= 0, `${head} nicht gefunden`);
  const end = caddyfile.indexOf("\n}\n", start + 1);
  return caddyfile.slice(start, end + 3);
}

const remote = block("remote.{$DOMAIN}");

test("remote: keine nackte Direktive neben den handle-Blöcken (Bauregel 8)", () => {
  const top = remote.split("\n").filter((l) => /^\t\S/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
  const allowed = new Set(["import", "handle", "@remote_agent", "@remote_agent_download", "@remote_agent_files", "@remote_tunnel", "}", "#"]);
  assert.deepEqual(top.filter((d) => !allowed.has(d)), []);
  assert.ok(!/^\timport (strip_client_identity|sso_app)/m.test(remote));
});

test("remote: Oberfläche nur nach SSO und Recht aus doku", () => {
  const fallback = remote.slice(remote.lastIndexOf("\thandle {"));
  const authentik = fallback.indexOf("forward_auth authentik-server:9000");
  const gate = fallback.indexOf("forward_auth doku:3000");
  const upstream = fallback.lastIndexOf("reverse_proxy remote:4430");
  assert.ok(authentik > 0 && gate > authentik && upstream > gate, "Reihenfolge: authentik → doku-Schranke → MeshCentral");
  assert.match(fallback, /route \{/);
  assert.match(fallback, /uri \/api\/remote\/gate/);
  assert.match(fallback, /header_up X-Internal-Auth \{env\.DOKU_INTERNAL_SECRET\}/);
});

test("remote: öffentlich nur die Agent-Pfade von MeshCentral", () => {
  const m = remote.match(/@remote_agent path ([^\n]+)/);
  assert.ok(m);
  // devicefile.ashx (Review kke-fern2, Befund 2) nicht mehr pauschal: öffentlich nur die WebSocket-Verbindung
  // des Agenten (meshdevicefile.js: `*/devicefile.ashx?id=…&rauth=…`), der Download im Browser (GET mit `c`)
  // läuft über SSO und die Schranke.
  assert.deepEqual(m[1].trim().split(/\s+/).sort(),
    ["/agent.ashx", "/agentdownload.ashx", "/agenttransfer.ashx", "/meshrelay.ashx"]);
  assert.match(remote, /@remote_agent_download \{\n\t\tpath \/meshagents\n\t\tquery id=\*\n\t\}/);
  assert.match(remote, /@remote_agent_files \{\n\t\tpath \/devicefile\.ashx\n\t\theader_regexp Upgrade \(\?i\)\^websocket\$\n\t\}/);
  // Drei öffentliche Zweige plus der geschützte Rest.
  assert.equal((remote.match(/\n\thandle /g) || []).length, 4);
  for (const pub of ["handle @remote_agent {", "handle @remote_agent_download {", "handle @remote_agent_files {"]) {
    const body = remote.slice(remote.indexOf(pub), remote.indexOf("\n\t}\n", remote.indexOf(pub)));
    assert.doesNotMatch(body, /forward_auth/, pub);
    assert.match(body, /import strip_client_identity/, pub);
  }
});

// Review kke-fern2, Befund 1: mit dem Relay-Cookie einer Freigabe öffnete `meshrelay.ashx?auth=…&tcpport=…`
// einen TCP-/UDP-Tunnel (meshrelay.js Zweig Z. 945 vor dem Gast-Zweig). Weder Agent noch Weboberfläche
// schicken tcpport/udpport/tcpaddr/udpaddr je in der Adresse von meshrelay.ashx (Belege im Spec-Nachtrag).
// Express (qs) liest auch `tcpport[]`, `tcp%70ort` und Schlüssel ohne Wert — deshalb jeder Schlüssel, der
// tcp/udp oder ein %-Zeichen enthält.
function tunnelMatcher() {
  const m = remote.match(/@remote_tunnel \{\n\t\tpath ([^\n]+)\n\t\texpression `\{http\.request\.uri\.query\}\.matches\("([^"]+)"\)`\n\t\}/);
  assert.ok(m, "@remote_tunnel fehlt oder hat eine andere Form");
  assert.deepEqual(m[1].trim().split(/\s+/), ["/meshrelay.ashx"]);
  const src = m[2];
  assert.ok(src.startsWith("(?i)"));
  return new RegExp(src.slice(4), "i");
}

test("remote: meshrelay.ashx mit Tunnel-Parametern → 403, alles, was Agent und Oberfläche senden, geht durch", () => {
  const re = tunnelMatcher();
  for (const q of ["tcpport=3389&auth=x", "auth=x&tcpport=3389&tcpaddr=10.0.0.20", "udpport=53&auth=x", "auth=x&udpport=53&udpaddr=10.0.0.1",
    "TCPPORT=1&auth=x", "tcp%70ort=1&auth=x", "%74cpport=1", "tcpport[]=1", "tcpport[a]=1", "auth=x&tcpport", "auth=x&tcpaddr=1.2.3.4"]) {
    assert.ok(re.test(q), `abgewiesen: ${q}`);
  }
  for (const q of ["browser=1&p=2&nodeid=node//AbC@$x&id=Ab12&auth=Ab@$cd", "p=2&id=Ab12&rauth=Xy@$z&nodeid=node//AbC",
    "auth=Ab@$cd", "p=5&id=x&rauth=y", "browser=1&p=1&id=x&auth=ABCtcpportUDP&slowrelay=1", "auth=ab%2Bcd", ""]) {
    assert.ok(!re.test(q), `durch: ${q}`);
  }
  const pub = remote.slice(remote.indexOf("handle @remote_agent {"), remote.indexOf("\n\t}\n", remote.indexOf("handle @remote_agent {")));
  assert.match(pub, /route \{[\s\S]*respond @remote_tunnel 403[\s\S]*reverse_proxy remote:4430/, "Sperre vor dem Upstream, in route (Reihenfolge fest)");
});

// Review kke-fern2, Befund 3: MeshCentral nimmt mit trustedProxy die Client-Adresse aus CF-Connecting-IP,
// sonst X-Forwarded-For, sonst X-Real-IP (webserver.js Z. 7360–7365, 7492–7497). Caddy entfernt alle drei
// vom Client gesendeten Köpfe auf jedem Pfad; X-Forwarded-For setzt reverse_proxy danach selbst.
test("remote: Client-Adresse nur von Caddy — CF-Connecting-IP, X-Real-IP, X-Forwarded-For des Clients weg, auf jedem Pfad", () => {
  const snip = block("(strip_client_ip)");
  for (const h of ["CF-Connecting-IP", "X-Real-IP", "X-Forwarded-For", "True-Client-IP"]) assert.match(snip, new RegExp(`request_header -${h}\\n`), h);
  for (const head of ["handle @remote_agent {", "handle @remote_agent_download {", "handle @remote_agent_files {"]) {
    const body = remote.slice(remote.indexOf(head), remote.indexOf("\n\t}\n", remote.indexOf(head)));
    assert.match(body, /import strip_client_ip/, head);
  }
  const fallback = remote.slice(remote.lastIndexOf("\thandle {"));
  assert.ok(fallback.indexOf("import strip_client_ip") < fallback.indexOf("forward_auth authentik-server"), "vor der Anmeldung");
  // Der Ursprung vertraut Caddy (nur über das interne Netz erreichbar, kein veröffentlichter Port).
  const init = fs.readFileSync(path.join(root, "remote", "emha-init.sh"), "utf8");
  assert.match(init, /trustedProxy: true/);
  const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");
  const svc = compose.match(/\n  remote:\n(?:(?: {4}.*)?\n)+/g).find((s) => /image: emha-remote/.test(s));
  assert.ok(svc, "Dienst remote");
  assert.doesNotMatch(svc, /\n {4}ports:/);
});

// Seit 2026-09-26 ein regexp je Feld (Caddy kettet keine zwei Filter): geprüft wird deshalb die
// Wirkung — das Muster aus dem Caddyfile wird wie in Caddy (ReplaceAll, ${n}) angewandt.
function caddyRegexp(log, field) {
  const m = log.match(new RegExp(`${field} regexp "([^"]*)" "([^"]*)"`));
  assert.ok(m, `${field} regexp fehlt`);
  const re = new RegExp(m[1], "g");
  return (s) => s.replace(re, (...g) => m[2].replace(/\$\{(\d)\}/g, (_, n) => g[Number(n)] || ""));
}

test("Zugriffsprotokoll: Login-Token, Relay-Cookies und Pfad-Tokens werden ersetzt, auch im Referer", () => {
  const log = block("(accesslog)");
  const uri = caddyRegexp(log, "request>uri");
  for (const q of ["login", "auth", "rauth", "rd", "_gk"]) {
    const out = uri(`/x?a=1&${q}=GEHEIM123&b=2`);
    assert.doesNotMatch(out, /GEHEIM123/, q);
    assert.match(out, /&b=2$/, q);
  }
  for (const p of ["/d/", "/u/", "/s/", "/share/", "/f/", "/t/", "/h/", "/p/"]) {
    assert.equal(uri(`${p}AbCdGEHEIM123/zip`), `${p}AbCd***/zip`, p);
  }
  assert.equal(uri("/api/customers/12"), "/api/customers/12");
  const ref = caddyRegexp(log, "request>headers>Referer");
  assert.doesNotMatch(ref("https://share.example/d/AbCdGEHEIM123"), /GEHEIM123/);
  assert.doesNotMatch(ref("https://remote.example/?login=GEHEIM123"), /GEHEIM123/);
  assert.match(log, /resp_headers>Location regexp/);
});

// Review kke-fern2, Befund 2: am Host remote tragen auch `c` (Einladung /sharing?c=, Relay-Cookie an
// devicefile.ashx?c=), `ws` (noVNC: Relay-Adresse samt auth, URL-kodiert) und `key` Zugangsmittel.
// Eigenes Snippet, damit die übrigen Hosts unverändert bleiben.
test("Zugriffsprotokoll remote: c, ws, key, auth, login, rauth, rd geschwärzt — in Adresse, Referer und Location", () => {
  assert.match(remote, /^\timport accesslog_remote$/m);
  assert.doesNotMatch(remote, /^\timport accesslog$/m);
  const log = block("(accesslog_remote)");
  assert.match(log, /output file \/var\/log\/caddy\/access\.log/, "dieselbe Datei wie die übrigen Hosts");
  for (const h of ["Cookie", "Authorization", "X-Internal-Auth"]) assert.match(log, new RegExp(`request>headers>${h} delete`));
  const uri = caddyRegexp(log, "request>uri");
  const ref = caddyRegexp(log, "request>headers>Referer");
  const loc = caddyRegexp(log, "resp_headers>Location");
  for (const q of ["c", "ws", "key", "auth", "login", "rauth", "rd"]) {
    for (const [name, f] of [["uri", uri], ["Referer", ref], ["Location", loc]]) {
      const out = f(`/devicefile.ashx?${q}=GEHEIM123&f=C:/x.txt`);
      assert.doesNotMatch(out, /GEHEIM123/, `${name}: ${q}`);
      assert.match(out, /&f=C:\/x\.txt$/, `${name}: ${q}`);
      assert.doesNotMatch(f(`/x?a=1&${q}=GEHEIM123`), /GEHEIM123/, `${name}: ${q} hinten`);
    }
  }
  assert.equal(uri("/sharing?c=GEHEIM123"), "/sharing?c=***");
  assert.equal(uri("/meshrelay.ashx?p=2&id=Ab12"), "/meshrelay.ashx?p=2&id=Ab12", "anderes bleibt lesbar");
  assert.equal(uri("/scripts/abc.js"), "/scripts/abc.js");
});
