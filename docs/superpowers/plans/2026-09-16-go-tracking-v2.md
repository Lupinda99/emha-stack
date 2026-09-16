# go.emha.app Tracking v2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn go.emha.app into a multi-carrier tracking tool (links, pixels, tracked images, tracked files, website beacon, personalised mailings) with a single `hits` event table that records everything technically obtainable per hit (raw IP, ASN, geo, full UA breakdown, mail client, language, referrer, bot flag, persistent visitor, recipient, client-side device data, engagement).

**Architecture:** Express + Postgres service at `/opt/stack/go/` (Docker Compose stack on the IONOS VPS, deployed by scp + `docker compose build`). Carrier tables stay separate; all events go to `hits` via one `recordHit()` path that calls one `enrich(req)` function. Server code is split from a 715-line `server.js` into `lib/` (pure logic, unit-tested with `node --test`) and `routes/` (Express routers, integration-tested inside the container). The SPA in `public/` is split into a router + view modules loaded as plain `<script>` tags (CSP: no inline scripts).

**Tech Stack:** Node 20 (container) / Node 24 (local unit tests), Express 4, pg, geoip-lite, **ua-parser-js 1.0.41 (MIT — never 2.x, AGPL)**, qrcode, archiver 7, iptoasn.com `ip2asn-combined.tsv` snapshot, Caddy, Authentik forward_auth.

**Spec:** `/opt/stack/docs/superpowers/specs/2026-09-16-go-tracking-v2-design.md` (local copy: scratchpad `2026-09-16-go-tracking-v2-design.md`).

## Global Constraints

- Data posture: **raw IP stored** (`hits.ip INET`), persistent visitor cookie `_gv` (400 days, `Secure; HttpOnly; SameSite=Lax`), recipients shown by name.
- Mail sending: **none this round** — snippet/ZIP output only; `mailing_recipients.status/sent_at/send_error` and `mailings.from_address` exist but stay unused.
- `ua-parser-js` pinned `"ua-parser-js": "~1.0.41"`; `npm audit` must be 0 before deploy; always `npm ci` (lockfile committed).
- **No inline `<script>` anywhere** (CSP `script-src 'self' https://auth.emha.app`). Public pages hand data to external scripts via `data-*` attributes.
- Every app route is behind the `X-Internal-Auth` gate (already in place); public paths still carry the secret via Caddy `header_up`.
- Caddyfile is a bind-mounted single file: after any edit run `docker compose restart caddy` and verify with `docker exec stack-caddy-1 grep`.
- Bots are stored, never dropped; every stats query filters `is_bot = false` unless `?bots=1`.
- Validate before persist: every public POST body goes through `sanitizeClient()` / `sanitizeEngagement()` / explicit field checks; rate limit 60/min/IP on public POSTs; JSON/text body limit 16 kb.
- Uploads: images PNG/JPEG/GIF/WebP only (magic bytes), ≤ 5 MB; files ≤ 100 MB, always `Content-Disposition: attachment` + `nosniff`; total quota 2 GB; upload volume `go_uploads` added to `scripts/backup.sh`.
- German UI copy, `de-DE` date formatting, `Europe/Berlin` for heatmap/series buckets.
- Reserved short codes: `app api pixel.js t.js gps-redirect.js interstitial.js healthz favicon.ico px i f datenschutz settings`.
- Kill-switch for the redirect route: `/:code` stays the LAST registered route.

## Working Setup (applies to every task)

Code lives on the VPS with no git. Work in the local mirror `C:\Users\User\AppData\Local\Temp\claude\C--Users-User\ba51b788-495a-4b8c-b3ff-4fad88948b84\scratchpad\go\` (already downloaded), run unit tests locally, then deploy with `deploy.sh` (Task 1). Because there is no git, "Commit" steps below mean: **snapshot the mirror** with `scripts/snapshot.sh <label>` (creates `../go-snapshots/<timestamp>-<label>.tar.gz`) so any task can be rolled back. SSH: `ssh -i ~/.ssh/emha_ed25519 -o BatchMode=yes root@217.154.168.105`.

## File Structure

```
go/
  server.js                 bootstrap: middleware, mounts routers, starts jobs (≈120 lines)
  schema.sql                v2 schema (idempotent)
  lib/db.js                 pool, initDb(), migrateV2()
  lib/asn.js                ip2asn loader + lookupAsn(ip)
  lib/ua.js                 parseUa(), detectEmailClient(), detectBot()
  lib/enrich.js             enrich(req, opts) → all hit columns derived from the request
  lib/visitors.js           cookie read/write, touchVisitor()
  lib/hits.js               recordHit(), CARRIER_TYPES
  lib/stats.js              parseRange(), buildHitFilter(), overview(), listHits(), hitsCsv()
  lib/client-data.js        sanitizeClient(), sanitizeEngagement()
  lib/uploads.js            image/file storage, magic bytes, dimensions, quota
  lib/render.js             renderMailing(), parseRecipientsCsv()
  lib/ratelimit.js          rateLimit(perMinute) middleware
  lib/pages.js              notFoundPage(), interstitialPage(), privacyPage()
  lib/util.js               headerUtf8(), currentUser(), escapeHtml(), randomCode(), isValidTargetUrl(), appendParam(), BASE_URL, RESERVED_CODES
  routes/public.js          /:code, /px, /i, /f, /t.js, /pixel.js, /interstitial.js, /gps-redirect.js, /api/beacon*, /api/hits/:token/*, /api/conversions, /datenschutz
  routes/carriers.js        shared list/archive/restore/delete helpers + routers for links, pixels, images, files, sites
  routes/mailings.js        mailings + recipients + render/preview/export
  routes/campaigns.js       campaigns (all carriers)
  routes/stats.js           /api/stats/*, /api/hits, /api/hits/:id, /api/visitors/:id, /api/live, /api/hits.csv
  routes/admin.js           /api/me, /api/customers (doku proxy), /api/settings
  data/ip2asn-combined.tsv  ASN snapshot
  scripts/update-ip2asn.sh  refresh snapshot
  scripts/snapshot.sh       local mirror snapshot (stand-in for git commit)
  deploy.sh                 scp mirror → VPS, docker compose build+up, health wait
  test/unit/*.test.js       node --test (asn, ua, client-data, render, uploads, stats.parseRange)
  test/integration.js       runs inside the container against the live server
  public/index.html         shell with sub-navigation
  public/styles.css         additions: subnav, filter bar, tables, badges, heatmap, expandable rows
  public/app.js             router, helpers, api()
  public/charts.js          svgLine(), barList(), heatmap()
  public/widgets.js         rangePicker(), statsWidgets(), hitsTable()
  public/views-overview.js  overview + live
  public/views-carriers.js  list/detail/create/edit for the 5 carrier types
  public/views-mailings.js  mailings, recipients, preview
  public/views-campaigns.js campaigns
  public/views-hits.js      hit detail, visitor
  public/views-settings.js  settings
```

Spec addition made while planning (small, keeps §3.5 correlation queryable): `hits.source_hit_id BIGINT` — the link-click hit a site pageview was correlated to via `_gk`.

---

### Task 1: Workflow scripts, dependencies, ASN data, Dockerfile

**Files:**
- Create: `go/scripts/snapshot.sh`, `go/deploy.sh`, `go/scripts/update-ip2asn.sh`
- Create: `go/data/ip2asn-combined.tsv` (downloaded)
- Modify: `go/package.json`, `go/Dockerfile`
- Create: `go/test/unit/smoke.test.js`

**Interfaces:**
- Produces: `npm test` runs `node --test test/unit/`; `./deploy.sh` deploys; `scripts/snapshot.sh <label>` snapshots.

- [ ] **Step 1: Snapshot script**

`go/scripts/snapshot.sh`:
```bash
#!/usr/bin/env bash
# Stand-in for "git commit" — the go code has no git repo. Tars the local mirror (minus node_modules/data)
# into ../go-snapshots so any task can be rolled back.
set -euo pipefail
cd "$(dirname "$0")/.."
label="${1:-snapshot}"
mkdir -p ../go-snapshots
out="../go-snapshots/$(date +%Y%m%d-%H%M%S)-${label}.tar.gz"
tar czf "$out" --exclude=node_modules --exclude=data .
echo "snapshot: $out"
```

- [ ] **Step 2: Deploy script**

`go/deploy.sh`:
```bash
#!/usr/bin/env bash
# Deploys the local mirror to the VPS and rebuilds the go service. Usage: ./deploy.sh [--no-build]
set -euo pipefail
cd "$(dirname "$0")"
HOST=root@217.154.168.105
KEY=~/.ssh/emha_ed25519
SSH="ssh -i $KEY -o BatchMode=yes $HOST"
tar czf /tmp/go-deploy.tgz --exclude=node_modules --exclude=deploy.sh .
scp -q -i "$KEY" -o BatchMode=yes /tmp/go-deploy.tgz $HOST:/tmp/go-deploy.tgz
$SSH 'set -e; cd /opt/stack/go && tar xzf /tmp/go-deploy.tgz && rm /tmp/go-deploy.tgz'
if [[ "${1:-}" != "--no-build" ]]; then
  $SSH 'set -e; cd /opt/stack && docker compose build go >/dev/null && docker compose up -d go && for i in $(seq 1 30); do s=$(docker inspect -f "{{.State.Health.Status}}" stack-go-1); [ "$s" = healthy ] && echo "go: healthy" && exit 0; sleep 2; done; echo "go: NOT healthy"; docker logs --tail 50 stack-go-1; exit 1'
fi
```

- [ ] **Step 3: ASN snapshot script + download**

`go/scripts/update-ip2asn.sh`:
```bash
#!/usr/bin/env bash
# Refreshes data/ip2asn-combined.tsv from iptoasn.com (free, no key, ~9 MB gz / ~30 MB raw).
# After running: ./deploy.sh (the file is baked into the image).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data
curl -fsSL https://iptoasn.com/data/ip2asn-combined.tsv.gz | gunzip > data/ip2asn-combined.tsv.tmp
lines=$(wc -l < data/ip2asn-combined.tsv.tmp)
[ "$lines" -gt 100000 ] || { echo "suspiciously small file ($lines lines)"; exit 1; }
mv data/ip2asn-combined.tsv.tmp data/ip2asn-combined.tsv
echo "ip2asn: $lines ranges, $(date -u +%F) " > data/ip2asn-version.txt
echo "updated: $lines ranges"
```
Run: `bash go/scripts/update-ip2asn.sh` → expect "updated: NNNNNN ranges" (N > 100000).

- [ ] **Step 4: package.json**

```json
{
  "name": "go",
  "version": "2.0.0",
  "private": true,
  "type": "commonjs",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "test": "node --test test/unit/"
  },
  "dependencies": {
    "archiver": "^7.0.1",
    "express": "^4.21.1",
    "geoip-lite": "^1.4.10",
    "pg": "^8.13.1",
    "qrcode": "^1.5.4",
    "ua-parser-js": "~1.0.41"
  },
  "overrides": {
    "qs": "^6.16.0",
    "ip-address": "^10.3.1"
  }
}
```
Run: `cd go && npm install && npm audit` → expect `found 0 vulnerabilities`; `package-lock.json` updated.

- [ ] **Step 5: Dockerfile**

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js schema.sql ./
COPY lib ./lib
COPY routes ./routes
COPY data ./data
COPY test ./test
COPY public ./public
RUN mkdir -p /data/uploads/images /data/uploads/files && chown -R node:node /app /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

- [ ] **Step 6: Smoke unit test**

`go/test/unit/smoke.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
test("ua-parser-js is the MIT 1.x line", () => {
  const pkg = require("ua-parser-js/package.json");
  assert.ok(pkg.version.startsWith("1."), pkg.version);
  assert.equal(pkg.license, "MIT");
});
```
Run: `cd go && npm test` → expect `# pass 1`.

- [ ] **Step 7: Snapshot**

`bash go/scripts/snapshot.sh task1-setup`

---

### Task 2: `lib/asn.js` — local ASN lookup

**Files:**
- Create: `go/lib/asn.js`, `go/test/unit/asn.test.js`

**Interfaces:**
- Produces: `loadAsnDb(filePath?)` (sync, idempotent), `lookupAsn(ip) → {asn:number, org:string, type:'isp'|'hosting'|'vpn'|'unknown'} | null`, `classifyOrg(asn, org) → type`.

- [ ] **Step 1: Failing tests**

`go/test/unit/asn.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { loadAsnDb, lookupAsn, classifyOrg, ipToBigInt } = require("../../lib/asn");

const tmp = path.join(os.tmpdir(), "ip2asn-test.tsv");
fs.writeFileSync(tmp, [
  "1.0.0.0\t1.0.0.255\t13335\tUS\tCLOUDFLARENET",
  "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
  "9.9.9.0\t9.9.9.255\t0\tNone\tNot routed",
  "217.154.0.0\t217.154.255.255\t8560\tDE\tIONOS-AS This is the joint network of IONOS",
  "2a00:1450::\t2a00:1450:ffff:ffff:ffff:ffff:ffff:ffff\t15169\tIE\tGOOGLE",
  "91.90.40.0\t91.90.47.255\t9009\tGB\tM247 Europe SRL",
].join("\n"));

test("ipToBigInt handles v4 and v6", () => {
  assert.equal(ipToBigInt("1.0.0.1"), 16777217n);
  assert.equal(ipToBigInt("::1"), 1n);
  assert.equal(ipToBigInt("2a00:1450::5"), (0x2a00n << 112n) + (0x1450n << 96n) + 5n);
  assert.equal(ipToBigInt("not-an-ip"), null);
});

test("lookup finds v4 range and classifies hosting", () => {
  loadAsnDb(tmp);
  assert.deepEqual(lookupAsn("1.0.0.7"), { asn: 13335, org: "CLOUDFLARENET", type: "hosting" });
  assert.deepEqual(lookupAsn("8.8.8.8"), { asn: 15169, org: "GOOGLE", type: "hosting" });
});

test("lookup finds v6 range", () => {
  loadAsnDb(tmp);
  assert.equal(lookupAsn("2a00:1450:4001:80b::200e").asn, 15169);
});

test("isp, vpn, unrouted, unknown, mapped v4", () => {
  loadAsnDb(tmp);
  assert.equal(lookupAsn("217.154.168.105").type, "isp");
  assert.equal(lookupAsn("91.90.41.1").type, "vpn");
  assert.equal(lookupAsn("9.9.9.9"), null);
  assert.equal(lookupAsn("5.5.5.5"), null);
  assert.equal(lookupAsn("::ffff:8.8.8.8").asn, 15169);
});

test("classifyOrg", () => {
  assert.equal(classifyOrg(1, "Deutsche Telekom AG"), "isp");
  assert.equal(classifyOrg(1, "Hetzner Online GmbH"), "hosting");
  assert.equal(classifyOrg(1, "Proton AG"), "vpn");
  assert.equal(classifyOrg(212238, "Datacamp Limited"), "vpn");
  assert.equal(classifyOrg(1, ""), "unknown");
});
```

- [ ] **Step 2: Run, expect failure** — `cd go && node --test test/unit/asn.test.js` → `Cannot find module '../../lib/asn'`.

- [ ] **Step 3: Implement**

`go/lib/asn.js`:
```js
// Local ASN lookup from an iptoasn.com snapshot (data/ip2asn-combined.tsv, refreshed by
// scripts/update-ip2asn.sh). Same "bundled offline database" approach as the MAC-vendor DB in
// doku/lookup: no IP ever leaves the server for enrichment. Ranges are kept in two sorted arrays
// (v4 as Number, v6 as BigInt) and searched with binary search — ~500k ranges load in ~1 s.
const fs = require("fs");
const path = require("path");

const HOSTING_RE = /hosting|cloud|server|datacent|data cent|vps|dedicated|colocation|amazon|microsoft|google|digitalocean|hetzner|ovh|linode|vultr|contabo|leaseweb|akamai|cloudflare|fastly|oracle|alibaba|ionos se|strato|netcup|scaleway|upcloud|equinix|choopa|psychz|quadranet|zenlayer/i;
const VPN_RE = /vpn|proton|mullvad|nordvpn|nord security|expressvpn|surfshark|private internet access|datacamp|m247|packethub|windscribe|cyberghost|ipvanish|tunnelbear|perfect privacy|hide ?my ?ass|zenmate|purevpn|privado|clouvider/i;
// Backup for the regex: ASNs that carry mostly VPN egress traffic (heuristic, labelled as such in UI).
const VPN_ASNS = new Set([9009, 212238, 60068, 62240, 200651, 174]);
// IONOS' own org string contains "IONOS-AS" — it is an ISP/hoster mix; hosting wins only on the
// explicit "ionos se" match above, so plain "IONOS-AS ..." stays isp (our own VPS traffic shows as isp).

let v4 = []; // [{s, e, asn, org}] sorted by s
let v6 = [];
let loadedFrom = null;

function ipToBigInt(ip) {
  if (typeof ip !== "string") return null;
  ip = ip.trim();
  const m4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m4) ip = m4[1];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const p = ip.split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    return BigInt(((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]);
  }
  if (!ip.includes(":")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  // embedded dotted v4 in last group
  const expand = (arr) => arr.flatMap((g) => (g.includes(".") ? (() => { const q = g.split(".").map(Number); return [((q[0] << 8) | q[1]).toString(16), ((q[2] << 8) | q[3]).toString(16)]; })() : [g]));
  const h = expand(head), t = expand(tail);
  const missing = 8 - h.length - t.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...h, ...Array(missing).fill("0"), ...t];
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    out = (out << 16n) + BigInt(parseInt(g, 16));
  }
  return out;
}

function classifyOrg(asn, org) {
  const o = org || "";
  if (!o.trim()) return "unknown";
  if (VPN_ASNS.has(Number(asn)) || VPN_RE.test(o)) return "vpn";
  if (HOSTING_RE.test(o)) return "hosting";
  return "isp";
}

function loadAsnDb(filePath) {
  const file = filePath || path.join(__dirname, "..", "data", "ip2asn-combined.tsv");
  if (loadedFrom === file) return { v4: v4.length, v6: v6.length };
  const a4 = [], a6 = [];
  const text = fs.readFileSync(file, "utf8");
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 5) continue;
    const asn = Number(parts[2]);
    if (!asn) continue; // AS0 = not routed
    const s = ipToBigInt(parts[0]);
    const e = ipToBigInt(parts[1]);
    if (s === null || e === null) continue;
    const rec = { s, e, asn, org: parts[4] };
    (parts[0].includes(":") ? a6 : a4).push(rec);
  }
  a4.sort((x, y) => (x.s < y.s ? -1 : x.s > y.s ? 1 : 0));
  a6.sort((x, y) => (x.s < y.s ? -1 : x.s > y.s ? 1 : 0));
  v4 = a4; v6 = a6; loadedFrom = file;
  return { v4: v4.length, v6: v6.length };
}

function search(arr, n) {
  let lo = 0, hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = arr[mid];
    if (n < r.s) hi = mid - 1;
    else if (n > r.e) lo = mid + 1;
    else return r;
  }
  return null;
}

function lookupAsn(ip) {
  const n = ipToBigInt(ip);
  if (n === null) return null;
  const isV6 = typeof ip === "string" && ip.includes(":") && !/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip.trim());
  const r = search(isV6 ? v6 : v4, n);
  if (!r) return null;
  return { asn: r.asn, org: r.org, type: classifyOrg(r.asn, r.org) };
}

module.exports = { loadAsnDb, lookupAsn, classifyOrg, ipToBigInt };
```

- [ ] **Step 4: Run tests** — `node --test test/unit/asn.test.js` → all pass. Then a real-data check: `node -e "const a=require('./lib/asn');console.log(a.loadAsnDb(),a.lookupAsn('217.154.168.105'),a.lookupAsn('8.8.8.8'))"` → expect IONOS and GOOGLE.

- [ ] **Step 5: Snapshot** — `bash scripts/snapshot.sh task2-asn`

---

### Task 3: `lib/ua.js` — UA breakdown, mail client, bot detection

**Files:**
- Create: `go/lib/ua.js`, `go/test/unit/ua.test.js`

**Interfaces:**
- Produces: `parseUa(ua) → {browser, browser_version, os, os_version, device_type, device_vendor, device_model}` (strings or null; `device_type` ∈ Desktop/Mobile/Tablet/Sonstige), `detectEmailClient(ua) → {email_client: string|null, proxied: boolean}`, `detectBot({ua, method, asn, acceptLanguage, parsed}) → {is_bot, bot_reason}`.

- [ ] **Step 1: Failing tests**

`go/test/unit/ua.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseUa, detectEmailClient, detectBot } = require("../../lib/ua");

const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const APPLE_MAIL_MPP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const GMAIL_PROXY = "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
const OUTLOOK = "Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 10.0; WOW64; Trident/7.0; Microsoft Outlook 16.0.17726)";
const TEAMS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Teams/1.6";
const SKYPE = "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com";
const WHATSAPP = "WhatsApp/2.23.20.0 A";
const SAMSUNG = "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

test("parseUa desktop chrome", () => {
  const r = parseUa(CHROME_WIN);
  assert.equal(r.browser, "Chrome"); assert.equal(r.browser_version, "128.0.0.0");
  assert.equal(r.os, "Windows"); assert.equal(r.os_version, "10");
  assert.equal(r.device_type, "Desktop"); assert.equal(r.device_vendor, null);
});
test("parseUa iphone + samsung", () => {
  const r = parseUa(SAFARI_IPHONE);
  assert.equal(r.browser, "Mobile Safari"); assert.equal(r.os, "iOS"); assert.equal(r.device_type, "Mobile"); assert.equal(r.device_vendor, "Apple");
  const s = parseUa(SAMSUNG);
  assert.equal(s.device_vendor, "Samsung"); assert.equal(s.device_model, "SM-S918B"); assert.equal(s.os, "Android");
});
test("parseUa empty", () => {
  assert.deepEqual(parseUa(""), { browser: null, browser_version: null, os: null, os_version: null, device_type: "Sonstige", device_vendor: null, device_model: null });
});
test("email clients", () => {
  assert.deepEqual(detectEmailClient(GMAIL_PROXY), { email_client: "Gmail", proxied: true });
  assert.deepEqual(detectEmailClient(OUTLOOK), { email_client: "Outlook", proxied: false });
  assert.deepEqual(detectEmailClient(APPLE_MAIL_MPP), { email_client: "Apple Mail", proxied: false });
  assert.deepEqual(detectEmailClient(CHROME_WIN), { email_client: null, proxied: false });
  assert.deepEqual(detectEmailClient(SAFARI_IPHONE), { email_client: null, proxied: false });
  assert.deepEqual(detectEmailClient("Mozilla/5.0 (X11; Linux x86_64; rv:115.0) Gecko/20100101 Thunderbird/115.3.1"), { email_client: "Thunderbird", proxied: false });
});
test("bots", () => {
  const p = parseUa(CHROME_WIN);
  assert.deepEqual(detectBot({ ua: CHROME_WIN, method: "GET", asn: 3320, acceptLanguage: "de-DE", parsed: p }), { is_bot: false, bot_reason: null });
  assert.equal(detectBot({ ua: TEAMS, method: "GET", parsed: parseUa(TEAMS) }).bot_reason, "Teams");
  assert.equal(detectBot({ ua: SKYPE, method: "GET", parsed: parseUa(SKYPE) }).bot_reason, "SkypeUriPreview");
  assert.equal(detectBot({ ua: WHATSAPP, method: "GET", parsed: parseUa(WHATSAPP) }).bot_reason, "WhatsApp");
  assert.equal(detectBot({ ua: "", method: "GET", parsed: parseUa("") }).bot_reason, "empty-ua");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "HEAD", parsed: p }).bot_reason, "head-request");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "GET", asn: 8075, acceptLanguage: "", parsed: p }).bot_reason, "safelinks-suspect");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "GET", asn: 8075, acceptLanguage: "de", parsed: p }).is_bot, false);
  assert.equal(detectBot({ ua: GMAIL_PROXY, method: "GET", parsed: parseUa(GMAIL_PROXY) }).is_bot, false);
  assert.equal(detectBot({ ua: "curl/8.4.0", method: "GET", parsed: parseUa("curl/8.4.0") }).bot_reason, "curl/");
});
```

- [ ] **Step 2: Run, expect failure** — `node --test test/unit/ua.test.js` → module not found.

- [ ] **Step 3: Implement**

`go/lib/ua.js`:
```js
// User-agent breakdown (ua-parser-js 1.x, MIT) plus two layers it doesn't have: mail-client
// detection for pixel/image opens, and bot/scanner detection so link previews (Teams, WhatsApp,
// Slack), mail security scanners (SafeLinks, Barracuda, Mimecast, Proofpoint) and crawlers don't
// count as humans. Bots are still stored — is_bot only steers the default filter.
const UAParser = require("ua-parser-js");

function parseUa(ua) {
  ua = ua || "";
  if (!ua.trim()) {
    return { browser: null, browser_version: null, os: null, os_version: null, device_type: "Sonstige", device_vendor: null, device_model: null };
  }
  const r = new UAParser(ua).getResult();
  let device_type = "Desktop";
  if (r.device.type === "mobile") device_type = "Mobile";
  else if (r.device.type === "tablet") device_type = "Tablet";
  else if (r.device.type) device_type = "Sonstige";
  else if (!r.browser.name && !r.os.name) device_type = "Sonstige";
  return {
    browser: r.browser.name || null,
    browser_version: r.browser.version || null,
    os: r.os.name || null,
    os_version: r.os.version || null,
    device_type,
    device_vendor: r.device.vendor || null,
    device_model: r.device.model || null,
  };
}

function detectEmailClient(ua) {
  ua = ua || "";
  if (/GoogleImageProxy/i.test(ua)) return { email_client: "Gmail", proxied: true };
  if (/YahooMailProxy/i.test(ua)) return { email_client: "Yahoo", proxied: true };
  if (/Microsoft Outlook|MSOffice|Outlook-iOS|Outlook-Android|Microsoft Office/i.test(ua)) return { email_client: "Outlook", proxied: false };
  if (/Thunderbird/i.test(ua)) return { email_client: "Thunderbird", proxied: false };
  if (/^Mail\//.test(ua)) return { email_client: "Apple Mail", proxied: false };
  // Apple Mail (incl. Mail Privacy Protection prefetch): WebKit UA with no browser token at all.
  if (/AppleWebKit/.test(ua) && /Macintosh|iPhone|iPad/.test(ua) && !/Safari\/|Chrome|CriOS|FxiOS|EdgiOS|Version\/|OPiOS/.test(ua)) {
    return { email_client: "Apple Mail", proxied: false };
  }
  return { email_client: null, proxied: false };
}

const BOT_PATTERNS = [
  "SkypeUriPreview", "Teams", "WhatsApp", "Slackbot", "LinkedInBot", "facebookexternalhit", "Twitterbot", "TelegramBot", "Discordbot",
  "Barracuda", "Mimecast", "Proofpoint", "SafeLinks", "Symantec", "TrendMicro", "Sophos", "FireEye", "Cisco", "Fortinet",
  "HeadlessChrome", "PhantomJS", "python-requests", "curl/", "wget", "Go-http-client", "okhttp", "Java/", "libwww", "axios",
  "bot", "crawler", "spider", "preview", "scan", "fetch", "monitor",
];
const BOT_RE = new RegExp(BOT_PATTERNS.map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|"), "i");

function detectBot({ ua, method, asn, acceptLanguage, parsed }) {
  ua = ua || "";
  if ((method || "GET").toUpperCase() === "HEAD") return { is_bot: true, bot_reason: "head-request" };
  if (!ua.trim()) return { is_bot: true, bot_reason: "empty-ua" };
  // Gmail's image proxy is a real human open behind a proxy, not a bot.
  if (/GoogleImageProxy|YahooMailProxy/i.test(ua)) return { is_bot: false, bot_reason: null };
  const m = BOT_RE.exec(ua);
  if (m) {
    const canonical = BOT_PATTERNS.find((p) => p.toLowerCase() === m[0].toLowerCase()) || m[0];
    return { is_bot: true, bot_reason: canonical };
  }
  const p = parsed || parseUa(ua);
  if (Number(asn) === 8075 && p.os === "Windows" && p.device_type === "Desktop" && !(acceptLanguage || "").trim()) {
    return { is_bot: true, bot_reason: "safelinks-suspect" };
  }
  return { is_bot: false, bot_reason: null };
}

module.exports = { parseUa, detectEmailClient, detectBot };
```

- [ ] **Step 4: Run tests** — pass. If `browser_version`/`os_version` strings differ from the asserted ones for ua-parser-js 1.0.41, adjust the *assertion* to the parser's actual output after printing it (`node -e "..."`) — the contract is "parser output passed through", not a specific string.

- [ ] **Step 5: Snapshot** — `bash scripts/snapshot.sh task3-ua`

---

### Task 4: `lib/client-data.js` — whitelist validators

**Files:**
- Create: `go/lib/client-data.js`, `go/test/unit/client-data.test.js`

**Interfaces:**
- Produces: `sanitizeClient(input) → object|null`, `sanitizeEngagement(input) → {duration_ms, scroll_pct, clicks}|null`, `isUuid(s) → boolean`, `parseJsonBody(text) → object|null`.

- [ ] **Step 1: Failing tests**

`go/test/unit/client-data.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeClient, sanitizeEngagement, isUuid, parseJsonBody } = require("../../lib/client-data");

test("keeps known keys, drops unknown, clamps", () => {
  const out = sanitizeClient({
    screen_w: 1920, screen_h: "1080", viewport_w: 1200.7, dpr: 1.5, tz: "Europe/Berlin", lang: "de-DE",
    langs: ["de-DE", "en", 5, "x".repeat(300)], platform: "Win32", touch: 0, connection: "4g", dark: true,
    cores: 8, memory_gb: 8, cookies_enabled: true, dnt: "1", sv: "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
    evil: "<script>", __proto__: { x: 1 }, nested: { a: 1 },
  });
  assert.deepEqual(out, {
    screen_w: 1920, screen_h: 1080, viewport_w: 1200, dpr: 1.5, tz: "Europe/Berlin", lang: "de-DE",
    langs: ["de-DE", "en", "x".repeat(200)], platform: "Win32", touch: false, connection: "4g", dark: true,
    cores: 8, memory_gb: 8, cookies_enabled: true, dnt: true, sv: "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
  });
});
test("rejects garbage", () => {
  assert.equal(sanitizeClient(null), null);
  assert.equal(sanitizeClient("str"), null);
  assert.equal(sanitizeClient({ evil: 1 }), null);
  assert.deepEqual(sanitizeClient({ screen_w: -5, dpr: 99999, sv: "nope", tz: 7 }), null);
  assert.deepEqual(sanitizeClient({ screen_w: 200000, cores: 3 }), { cores: 3 });
});
test("engagement", () => {
  assert.deepEqual(sanitizeEngagement({ duration_ms: 1234.9, scroll_pct: 150, clicks: -1 }), { duration_ms: 1234, scroll_pct: 100, clicks: 0 });
  assert.deepEqual(sanitizeEngagement({ duration_ms: "abc" }), { duration_ms: 0, scroll_pct: 0, clicks: 0 });
  assert.equal(sanitizeEngagement(null), null);
  assert.equal(sanitizeEngagement({ duration_ms: 1e12 }).duration_ms, 86400000);
});
test("uuid + json body", () => {
  assert.ok(isUuid("6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f"));
  assert.ok(!isUuid("6f1c2d3e4a5b4c6d8e9f0a1b2c3d4e5f"));
  assert.deepEqual(parseJsonBody('{"a":1}'), { a: 1 });
  assert.equal(parseJsonBody("{bad"), null);
  assert.equal(parseJsonBody("[1]"), null);
  assert.deepEqual(parseJsonBody({ a: 1 }), { a: 1 });
});
```

- [ ] **Step 2: Run, expect failure.**

- [ ] **Step 3: Implement**

`go/lib/client-data.js`:
```js
// Whitelist validators for everything a browser sends us (t.js pageviews, interstitial client
// data, engagement pings). Only known keys survive, every value is coerced and clamped, and the
// result is what lands in hits.client / hits.engagement (JSONB) — never the raw body.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(s) { return typeof s === "string" && UUID_RE.test(s); }

const int = (min, max) => (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : undefined; };
const num = (min, max) => (v) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : undefined; };
const str = (max) => (v) => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined);
const bool = (v) => (typeof v === "boolean" ? v : v === "1" || v === 1 ? true : v === "0" || v === 0 ? false : undefined);
const strArr = (max, maxLen) => (v) => {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x) => typeof x === "string" && x).slice(0, max).map((x) => x.slice(0, maxLen));
  return out.length ? out : undefined;
};
const uuid = (v) => (isUuid(v) ? v.toLowerCase() : undefined);

const CLIENT_SCHEMA = {
  screen_w: int(0, 100000), screen_h: int(0, 100000), viewport_w: int(0, 100000), viewport_h: int(0, 100000),
  dpr: num(0, 100), tz: str(100), lang: str(50), langs: strArr(10, 200), platform: str(100), touch: bool,
  connection: str(30), dark: bool, cores: int(0, 1024), memory_gb: num(0, 4096), cookies_enabled: bool, dnt: bool, sv: uuid,
};

function sanitizeWith(schema, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out = {};
  for (const key of Object.keys(schema)) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const v = schema[key](input[key]);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeClient(input) { return sanitizeWith(CLIENT_SCHEMA, input); }

function sanitizeEngagement(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const clamp = (v, max) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0; };
  return { duration_ms: clamp(input.duration_ms, 86400000), scroll_pct: clamp(input.scroll_pct, 100), clicks: clamp(input.clicks, 10000) };
}

function parseJsonBody(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) return body;
  if (typeof body !== "string") return null;
  try { const v = JSON.parse(body); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

module.exports = { sanitizeClient, sanitizeEngagement, isUuid, parseJsonBody };
```

- [ ] **Step 4: Run tests** — pass. (Note `__proto__` in an object literal sets the prototype and is not an own key — the test passes because we iterate the schema, not the input.)

- [ ] **Step 5: Snapshot** — `bash scripts/snapshot.sh task4-client-data`

---

### Task 5: `lib/render.js` — mailing placeholders + recipient CSV

**Files:**
- Create: `go/lib/render.js`, `go/test/unit/render.test.js`

**Interfaces:**
- Produces: `renderMailing({bodyHtml, recipient, pixelToken, linksByCode, imagesByToken, filesByToken, baseUrl}) → {html, unknown: string[]}`, `recipientUrls(...) → {pixel, links:{code:url}, images:{token:url}, files:{token:url}}`, `parseRecipientsCsv(text) → {recipients:[{email,name,fields}], errors:[{line, message}]}`, `escapeHtml(s)`.

- [ ] **Step 1: Failing tests**

`go/test/unit/render.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { renderMailing, parseRecipientsCsv } = require("../../lib/render");

const ctx = {
  baseUrl: "https://go.emha.app",
  pixelToken: "px123",
  linksByCode: new Map([["angebot", { short_code: "angebot" }]]),
  imagesByToken: new Map([["img1", { token: "img1", ext: "png" }]]),
  filesByToken: new Map([["f1", { token: "f1", filename: "Preisliste 2026.pdf" }]]),
  recipient: { email: "a@b.de", name: "Anna <B>", token: "r1", fields: { firma: "ACME & Co" } },
};

test("replaces all placeholder kinds with r-token", () => {
  const { html, unknown } = renderMailing({ ...ctx, bodyHtml: "Hallo {{name}} ({{email}}) von {{firma}}: {{link:angebot}} {{image:img1}} {{file:f1}} {{ pixel }}" });
  assert.equal(html, "Hallo Anna &lt;B&gt; (a@b.de) von ACME &amp; Co: https://go.emha.app/angebot?r=r1 https://go.emha.app/i/img1.png?r=r1 https://go.emha.app/f/f1/Preisliste%202026.pdf?r=r1 <img src=\"https://go.emha.app/px/px123.png?r=r1\" width=\"1\" height=\"1\" alt=\"\" style=\"display:none\">");
  assert.deepEqual(unknown, []);
});
test("unknown placeholders stay and are reported", () => {
  const { html, unknown } = renderMailing({ ...ctx, bodyHtml: "{{nope}} {{link:missing}} {{name}}" });
  assert.equal(html, "{{nope}} {{link:missing}} Anna &lt;B&gt;");
  assert.deepEqual(unknown, ["nope", "link:missing"]);
});
test("csv parsing: header, ; or , delimiter, validation", () => {
  const r = parseRecipientsCsv("email;name;firma\na@b.de;Anna;ACME\nbad;X;Y\n\nc@d.de;;Z\n");
  assert.deepEqual(r.recipients, [
    { email: "a@b.de", name: "Anna", fields: { firma: "ACME" } },
    { email: "c@d.de", name: "", fields: { firma: "Z" } },
  ]);
  assert.deepEqual(r.errors, [{ line: 3, message: "Ungültige E-Mail-Adresse: bad" }]);
  const c = parseRecipientsCsv("Email,Name\nx@y.de,Xavier");
  assert.deepEqual(c.recipients, [{ email: "x@y.de", name: "Xavier", fields: {} }]);
  const noHeader = parseRecipientsCsv("a@b.de;Anna");
  assert.deepEqual(noHeader.recipients, [{ email: "a@b.de", name: "Anna", fields: {} }]);
  assert.equal(parseRecipientsCsv("").recipients.length, 0);
});
test("dedupes emails case-insensitively", () => {
  const r = parseRecipientsCsv("email\nA@b.de\na@B.de");
  assert.equal(r.recipients.length, 1);
  assert.deepEqual(r.errors, [{ line: 3, message: "Doppelte E-Mail-Adresse: a@b.de" }]);
});
```

- [ ] **Step 2: Run, expect failure.**

- [ ] **Step 3: Implement**

`go/lib/render.js`:
```js
// Mailing rendering: substitutes {{placeholders}} in the stored HTML template per recipient and
// appends the recipient token (?r=) to every tracked URL so hits can be attributed to a person.
// Every substituted value is HTML-escaped; unknown placeholders are left literally and reported.
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)(?::([A-Za-z0-9_.-]+))?\s*\}\}/g;

function recipientUrls({ baseUrl, recipient, pixelToken, linksByCode, imagesByToken, filesByToken }) {
  const r = `?r=${encodeURIComponent(recipient.token)}`;
  const links = {};
  for (const [code] of linksByCode || []) links[code] = `${baseUrl}/${code}${r}`;
  const images = {};
  for (const [token, img] of imagesByToken || []) images[token] = `${baseUrl}/i/${token}.${img.ext}${r}`;
  const files = {};
  for (const [token, f] of filesByToken || []) files[token] = `${baseUrl}/f/${token}/${encodeURIComponent(f.filename)}${r}`;
  return { pixel: pixelToken ? `${baseUrl}/px/${pixelToken}.png${r}` : null, links, images, files };
}

function renderMailing({ bodyHtml, recipient, pixelToken, linksByCode, imagesByToken, filesByToken, baseUrl }) {
  const urls = recipientUrls({ baseUrl, recipient, pixelToken, linksByCode, imagesByToken, filesByToken });
  const unknown = [];
  const fields = recipient.fields && typeof recipient.fields === "object" ? recipient.fields : {};
  const html = String(bodyHtml || "").replace(PLACEHOLDER_RE, (whole, name, arg) => {
    if (!arg) {
      if (name === "name") return escapeHtml(recipient.name || "");
      if (name === "email") return escapeHtml(recipient.email || "");
      if (name === "pixel") return urls.pixel ? `<img src="${urls.pixel}" width="1" height="1" alt="" style="display:none">` : whole;
      if (Object.prototype.hasOwnProperty.call(fields, name)) return escapeHtml(fields[name]);
    } else {
      if (name === "link" && urls.links[arg]) return urls.links[arg];
      if (name === "image" && urls.images[arg]) return urls.images[arg];
      if (name === "file" && urls.files[arg]) return urls.files[arg];
    }
    unknown.push(arg ? `${name}:${arg}` : name);
    return whole;
  });
  return { html, unknown };
}

const EMAIL_RE = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/;

function parseRecipientsCsv(text) {
  const recipients = [];
  const errors = [];
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  if (!lines.some((l) => l.trim())) return { recipients, errors };
  const firstNonEmpty = lines.find((l) => l.trim());
  const delim = (firstNonEmpty.match(/;/g) || []).length >= (firstNonEmpty.match(/,/g) || []).length ? ";" : ",";
  const split = (l) => l.split(delim).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
  let header = null;
  let startIdx = 0;
  const firstCells = split(firstNonEmpty).map((c) => c.toLowerCase());
  if (firstCells[0] === "email" || firstCells[0] === "e-mail") {
    header = split(firstNonEmpty).map((c, i) => (i === 0 ? "email" : i === 1 && /^name$/i.test(c) ? "name" : c.toLowerCase().replace(/[^a-z0-9_]/g, "_")));
    startIdx = lines.indexOf(firstNonEmpty) + 1;
  }
  const seen = new Set();
  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const cells = split(raw);
    const email = (cells[0] || "").toLowerCase();
    if (!EMAIL_RE.test(email)) { errors.push({ line: i + 1, message: `Ungültige E-Mail-Adresse: ${cells[0] || ""}` }); continue; }
    if (seen.has(email)) { errors.push({ line: i + 1, message: `Doppelte E-Mail-Adresse: ${email}` }); continue; }
    seen.add(email);
    const name = cells[1] || "";
    const fields = {};
    if (header) for (let c = 2; c < header.length; c++) if (header[c]) fields[header[c]] = cells[c] || "";
    recipients.push({ email, name, fields });
  }
  return { recipients, errors };
}

module.exports = { renderMailing, recipientUrls, parseRecipientsCsv, escapeHtml };
```

- [ ] **Step 4: Run tests** — pass.

- [ ] **Step 5: Snapshot** — `bash scripts/snapshot.sh task5-render`

---

### Task 6: `schema.sql` v2 + `lib/db.js` with migration

**Files:**
- Modify: `go/schema.sql` (rewrite)
- Create: `go/lib/db.js`, `go/lib/util.js`
- Create: `go/test/integration.js` (first section: migration assertions)

**Interfaces:**
- Produces: `db.pool`, `db.initDb()` (runs schema.sql, then `migrateV2()`), `util.{BASE_URL, RESERVED_CODES, CODE_RE, headerUtf8, currentUser, escapeHtml, randomCode, isValidTargetUrl, appendParam, parseIntOrNull}`.

- [ ] **Step 1: Write the new `schema.sql`**

```sql
-- go.emha.app schema v2 (2026-09-16). Idempotent: every statement is IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
-- Data posture (user decision 2026-09-16): raw IP and a persistent visitor id ARE stored.

CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS customer_name TEXT;

CREATE TABLE IF NOT EXISTS links (
  id SERIAL PRIMARY KEY,
  short_code TEXT UNIQUE NOT NULL,
  target_url TEXT NOT NULL,
  title TEXT,
  utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL
);
ALTER TABLE links ADD COLUMN IF NOT EXISTS capture_mode TEXT NOT NULL DEFAULT 'redirect';
ALTER TABLE links ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE links ADD COLUMN IF NOT EXISTS customer_name TEXT;

CREATE TABLE IF NOT EXISTS mailings (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT,
  body_html TEXT NOT NULL DEFAULT '',
  from_address TEXT,
  pixel_id INTEGER,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS mailing_recipients (
  id SERIAL PRIMARY KEY,
  mailing_id INTEGER NOT NULL REFERENCES mailings(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT,
  fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  token TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  sent_at TIMESTAMPTZ,
  send_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recipients_mailing ON mailing_recipients(mailing_id);

CREATE TABLE IF NOT EXISTS pixels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL
);
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS mailing_id INTEGER REFERENCES mailings(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS images (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  width INTEGER, height INTEGER,
  storage_path TEXT NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS files (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  storage_path TEXT NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS sites (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT,
  site_key TEXT UNIQUE NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS visitors (
  id UUID PRIMARY KEY,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_ip INET, last_ip INET,
  hit_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS hits (
  id BIGSERIAL PRIMARY KEY,
  carrier_type TEXT NOT NULL,
  carrier_id INTEGER NOT NULL,
  event TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  token TEXT UNIQUE,
  ip INET,
  ip_asn INTEGER, ip_org TEXT, ip_type TEXT,
  country TEXT, region TEXT, city TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION, timezone TEXT,
  referrer TEXT, referrer_host TEXT,
  user_agent TEXT, browser TEXT, browser_version TEXT, os TEXT, os_version TEXT,
  device_type TEXT, device_vendor TEXT, device_model TEXT,
  email_client TEXT,
  language TEXT,
  is_bot BOOLEAN NOT NULL DEFAULT false, bot_reason TEXT,
  proxied BOOLEAN NOT NULL DEFAULT false,
  visitor_id UUID REFERENCES visitors(id) ON DELETE SET NULL,
  recipient_id INTEGER REFERENCES mailing_recipients(id) ON DELETE SET NULL,
  utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  gps_lat DOUBLE PRECISION, gps_lng DOUBLE PRECISION, gps_accuracy_m DOUBLE PRECISION, gps_captured_at TIMESTAMPTZ,
  page_url TEXT, page_title TEXT,
  client JSONB,
  engagement JSONB,
  source_hit_id BIGINT
);
CREATE INDEX IF NOT EXISTS idx_hits_carrier ON hits(carrier_type, carrier_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hits_occurred ON hits(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hits_visitor ON hits(visitor_id);
CREATE INDEX IF NOT EXISTS idx_hits_recipient ON hits(recipient_id);

CREATE TABLE IF NOT EXISTS conversions (
  id SERIAL PRIMARY KEY,
  hit_id BIGINT REFERENCES hits(id) ON DELETE CASCADE,
  converted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  value NUMERIC,
  label TEXT
);
-- pre-v2 databases have conversions(click_id); migrateV2() in lib/db.js fills hit_id and drops click_id.
ALTER TABLE conversions ADD COLUMN IF NOT EXISTS hit_id BIGINT REFERENCES hits(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_conversions_hit ON conversions(hit_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES ('ip_retention_days', '0') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('privacy_text', '') ON CONFLICT (key) DO NOTHING;
```

- [ ] **Step 2: `lib/util.js`**

```js
const crypto = require("crypto");

const BASE_URL = process.env.BASE_URL || "https://go.emha.app";
const RESERVED_CODES = new Set(["app", "api", "pixel.js", "t.js", "gps-redirect.js", "interstitial.js", "healthz", "favicon.ico", "px", "i", "f", "datenschutz", "settings"]);
const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
const CODE_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}
function escapeHtml(str) {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function randomCode(len = 7) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}
function isValidTargetUrl(u) {
  try { const p = new URL(u); return (p.protocol === "http:" || p.protocol === "https:") && u.length <= 2048; } catch { return false; }
}
function appendParam(targetUrl, key, value) {
  const u = new URL(targetUrl);
  u.searchParams.set(key, value);
  return u.toString();
}
function parseIntOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}
function trimOrNull(v, max = 500) {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
}

module.exports = { BASE_URL, RESERVED_CODES, CODE_RE, headerUtf8, currentUser, escapeHtml, randomCode, isValidTargetUrl, appendParam, parseIntOrNull, trimOrNull };
```

- [ ] **Step 3: `lib/db.js` with migration**

```js
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const crypto = require("crypto");
const { parseUa, detectEmailClient, detectBot } = require("./ua");

const pool = new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "go",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "go",
});

async function tableExists(client, name) {
  const { rows } = await client.query("SELECT to_regclass($1) AS t", [`public.${name}`]);
  return !!rows[0].t;
}
async function columnExists(client, table, column) {
  const { rows } = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2", [table, column]);
  return rows.length > 0;
}

// One-off v1→v2 data migration: clicks + pixel_opens → hits, conversions.click_id → hit_id,
// links.gps_enabled → capture_mode. Runs inside one transaction, verifies row counts before
// dropping anything, and is a no-op once the v1 tables are gone.
async function migrateV2() {
  const client = await pool.connect();
  try {
    if (!(await tableExists(client, "clicks"))) return { migrated: false };
    await client.query("BEGIN");
    const clicks = (await client.query("SELECT * FROM clicks ORDER BY id")).rows;
    const opens = (await tableExists(client, "pixel_opens")) ? (await client.query("SELECT * FROM pixel_opens ORDER BY id")).rows : [];
    const idMap = new Map();
    const insertHit = async (h) => {
      const p = parseUa(h.user_agent);
      const ec = detectEmailClient(h.user_agent);
      const bot = detectBot({ ua: h.user_agent, method: "GET", parsed: p });
      const { rows } = await client.query(
        `INSERT INTO hits (carrier_type, carrier_id, event, occurred_at, token, country, region, city, referrer, user_agent,
           browser, browser_version, os, os_version, device_type, device_vendor, device_model, email_client, is_bot, bot_reason, proxied,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content, gps_lat, gps_lng, gps_accuracy_m, gps_captured_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30) RETURNING id`,
        [h.carrier_type, h.carrier_id, h.event, h.occurred_at, h.token || null, h.country, h.region, h.city, h.referrer || null, h.user_agent,
          p.browser, p.browser_version, p.os, p.os_version, p.device_type, p.device_vendor, p.device_model, ec.email_client, bot.is_bot, bot.bot_reason, ec.proxied,
          h.utm_source || null, h.utm_medium || null, h.utm_campaign || null, h.utm_term || null, h.utm_content || null,
          h.gps_lat ?? null, h.gps_lng ?? null, h.gps_accuracy_m ?? null, h.gps_captured_at ?? null]
      );
      return rows[0].id;
    };
    for (const c of clicks) idMap.set(c.id, await insertHit({ ...c, carrier_type: "link", carrier_id: c.link_id, event: "click", occurred_at: c.clicked_at }));
    for (const o of opens) await insertHit({ ...o, carrier_type: "pixel", carrier_id: o.pixel_id, event: "open", occurred_at: o.opened_at, token: null });

    if (await columnExists(client, "conversions", "click_id")) {
      const convs = (await client.query("SELECT id, click_id FROM conversions")).rows;
      for (const cv of convs) {
        const hitId = idMap.get(cv.click_id);
        if (!hitId) throw new Error(`conversion ${cv.id} references unknown click ${cv.click_id}`);
        await client.query("UPDATE conversions SET hit_id = $1 WHERE id = $2", [hitId, cv.id]);
      }
      await client.query("ALTER TABLE conversions DROP COLUMN click_id");
    }
    const hitCount = (await client.query("SELECT COUNT(*)::int AS n FROM hits")).rows[0].n;
    if (hitCount < clicks.length + opens.length) throw new Error(`hit count ${hitCount} < expected ${clicks.length + opens.length}`);

    if (await columnExists(client, "links", "gps_enabled")) {
      await client.query("UPDATE links SET capture_mode = 'gps' WHERE gps_enabled = true");
      await client.query("ALTER TABLE links DROP COLUMN gps_enabled");
    }
    await client.query("DROP TABLE clicks");
    if (opens.length || (await tableExists(client, "pixel_opens"))) await client.query("DROP TABLE IF EXISTS pixel_opens");
    await client.query("COMMIT");
    console.log(`migrateV2: ${clicks.length} clicks + ${opens.length} opens → hits`);
    return { migrated: true, clicks: clicks.length, opens: opens.length };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");
  await pool.query(schema);
  return migrateV2();
}

async function getSetting(key, fallback = "") {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = $1", [key]);
  return rows.length ? rows[0].value : fallback;
}
async function setSetting(key, value) {
  await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, String(value)]);
}

module.exports = { pool, initDb, migrateV2, getSetting, setSetting, newToken: () => crypto.randomBytes(16).toString("hex") };
```

- [ ] **Step 4: Migration test (integration, first section)**

`go/test/integration.js` skeleton — run inside the container: `docker exec stack-go-1 node test/integration.js`. Uses the container env for the secret and DB.

```js
// Integration tests against the live server inside the container. Run:
//   docker exec stack-go-1 node test/integration.js
// Creates its own test objects (all named "__itest__") and deletes them at the end.
const assert = require("node:assert/strict");
const { pool } = require("../lib/db");
const BASE = "http://localhost:3000";
const SECRET = process.env.INTERNAL_SECRET;
const ADMIN = { "X-Internal-Auth": SECRET, "X-Authentik-Email": "itest@emha.app", "Content-Type": "application/json" };
const PUB = (extra = {}) => ({ "X-Internal-Auth": SECRET, ...extra });
const results = [];
async function t(name, fn) { try { await fn(); results.push(["ok", name]); console.log("ok   ", name); } catch (e) { results.push(["FAIL", name, e]); console.log("FAIL ", name, "\n     ", e.message); } }
const api = async (method, path, body, headers = ADMIN) => {
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
};
const created = { links: [], pixels: [], images: [], files: [], sites: [], mailings: [], campaigns: [] };

(async () => {
  await t("migration: v1 tables gone, v2 tables exist", async () => {
    const q = async (n) => (await pool.query("SELECT to_regclass($1) AS t", [`public.${n}`])).rows[0].t;
    assert.equal(await q("clicks"), null);
    assert.equal(await q("pixel_opens"), null);
    for (const n of ["hits", "visitors", "images", "files", "sites", "mailings", "mailing_recipients", "settings"]) assert.ok(await q(n), n);
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='conversions'")).rows.map((r) => r.column_name);
    assert.ok(cols.includes("hit_id") && !cols.includes("click_id"));
    const lcols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='links'")).rows.map((r) => r.column_name);
    assert.ok(lcols.includes("capture_mode") && !lcols.includes("gps_enabled"));
  });

  // ---- further sections are appended by later tasks (marker: INTEGRATION-SECTIONS) ----

  // cleanup
  for (const [kind, ids] of Object.entries(created)) for (const id of ids) await api("DELETE", `/api/${kind}/${id}`).catch(() => {});
  await pool.query("DELETE FROM hits WHERE user_agent LIKE '__itest__%'");
  const failed = results.filter((r) => r[0] === "FAIL");
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
})();
```

- [ ] **Step 5: Verify migration logic locally against a throwaway Postgres?** Not available locally — the migration is verified on the VPS in Task 8's deploy (with a `pg_dump` taken first). For now run `node -e "require('./lib/db')"` → no syntax error, and `npm test` still green.

- [ ] **Step 6: Snapshot** — `bash scripts/snapshot.sh task6-schema-db`

---

### Task 7: `lib/enrich.js`, `lib/visitors.js`, `lib/hits.js`, `lib/ratelimit.js`

**Files:**
- Create: `go/lib/enrich.js`, `go/lib/visitors.js`, `go/lib/hits.js`, `go/lib/ratelimit.js`, `go/test/unit/ratelimit.test.js`, `go/test/unit/enrich.test.js`

**Interfaces:**
- Produces: `enrich(req, {carrierType}) → columns object`; `readVisitorCookie(req)`, `touchVisitor(pool, {req, res, ip})`, `touchVisitorById(pool, {id, ip})`; `recordHit(pool, {req, res, carrierType, carrierId, event, extra, visitorId, setCookie}) → {id, token}`; `rateLimit(perMinute) → middleware`; `CARRIER_TYPES = ["link","pixel","image","file","site"]`.

- [ ] **Step 1: Failing unit tests**

`go/test/unit/enrich.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { enrich } = require("../../lib/enrich");
const { loadAsnDb } = require("../../lib/asn");

function fakeReq({ ip = "8.8.8.8", headers = {}, method = "GET", query = {} } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { ip, method, query, header: (n) => h[n.toLowerCase()] };
}

test("enrich composes geo/asn/ua/lang/referrer", () => {
  loadAsnDb();
  const e = enrich(fakeReq({
    ip: "::ffff:8.8.8.8",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", "accept-language": "de-DE,de;q=0.9", referer: "https://www.example.com/a/b?c=1" },
  }));
  assert.equal(e.ip, "8.8.8.8");
  assert.equal(e.ip_asn, 15169);
  assert.equal(e.ip_type, "hosting");
  assert.equal(e.country, "US");
  assert.equal(e.browser, "Chrome");
  assert.equal(e.language, "de-DE");
  assert.equal(e.referrer_host, "www.example.com");
  assert.equal(e.is_bot, false);
  assert.equal(typeof e.lat, "number");
});
test("enrich marks Apple relay pixel opens as proxied", () => {
  loadAsnDb();
  const e = enrich(fakeReq({ ip: "17.0.0.1", headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" } }), { carrierType: "pixel" });
  assert.equal(e.email_client, "Apple Mail");
  assert.equal(e.proxied, true);
});
test("enrich tolerates missing everything", () => {
  const e = enrich(fakeReq({ ip: "", headers: {} }));
  assert.equal(e.ip, null); assert.equal(e.is_bot, true); assert.equal(e.bot_reason, "empty-ua"); assert.equal(e.referrer_host, null);
});
```

`go/test/unit/ratelimit.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { rateLimit } = require("../../lib/ratelimit");
test("allows N per minute per ip then 429", () => {
  const mw = rateLimit(3);
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  let passed = 0;
  for (let i = 0; i < 5; i++) mw({ ip: "1.2.3.4" }, res, () => passed++);
  assert.equal(passed, 3); assert.equal(res.code, 429);
  let other = 0; mw({ ip: "5.6.7.8" }, res, () => other++); assert.equal(other, 1);
});
```

- [ ] **Step 2: Run, expect failure.**

- [ ] **Step 3: Implement `lib/enrich.js`**

```js
// Everything derivable from the bare HTTP request, for every carrier. One function so links,
// pixels, images, files and site beacons can never drift apart in what they record.
const geoip = require("geoip-lite");
const { lookupAsn } = require("./asn");
const { parseUa, detectEmailClient, detectBot } = require("./ua");

function normalizeIp(ip) {
  if (!ip) return null;
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1] : ip;
}
function referrerHost(ref) {
  if (!ref) return null;
  try { return new URL(ref).hostname || null; } catch { return null; }
}

function enrich(req, { carrierType } = {}) {
  const ip = normalizeIp(req.ip || "");
  const ua = req.header("user-agent") || "";
  const acceptLanguage = req.header("accept-language") || "";
  const referrer = req.header("referer") || null;
  const geo = (ip && geoip.lookup(ip)) || {};
  const asn = ip ? lookupAsn(ip) : null;
  const parsed = parseUa(ua);
  const mail = detectEmailClient(ua);
  const bot = detectBot({ ua, method: req.method, asn: asn ? asn.asn : null, acceptLanguage, parsed });
  let proxied = mail.proxied;
  if (!proxied && (carrierType === "pixel" || carrierType === "image") && mail.email_client === "Apple Mail" && asn && /apple|icloud|akamai|cloudflare/i.test(asn.org)) {
    proxied = true; // Apple Mail Privacy Protection / iCloud Private Relay egress
  }
  return {
    ip,
    ip_asn: asn ? asn.asn : null,
    ip_org: asn ? asn.org : null,
    ip_type: asn ? asn.type : null,
    country: geo.country || null,
    region: geo.region || null,
    city: geo.city || null,
    lat: Array.isArray(geo.ll) ? geo.ll[0] : null,
    lng: Array.isArray(geo.ll) ? geo.ll[1] : null,
    timezone: geo.timezone || null,
    referrer: referrer ? referrer.slice(0, 2048) : null,
    referrer_host: referrerHost(referrer),
    user_agent: ua.slice(0, 1024) || null,
    ...parsed,
    email_client: mail.email_client,
    language: acceptLanguage ? acceptLanguage.split(",")[0].trim().slice(0, 35) || null : null,
    is_bot: bot.is_bot,
    bot_reason: bot.bot_reason,
    proxied,
  };
}

module.exports = { enrich, normalizeIp };
```

- [ ] **Step 4: Implement `lib/visitors.js`**

```js
// Persistent visitor identity: first-party cookie _gv on go.emha.app (set on redirects, pixels,
// images, files, interstitials) and, for site beacons, the _gsv id the customer-domain snippet
// generates and sends as client.sv. Both map to rows in `visitors`.
const crypto = require("crypto");
const { isUuid } = require("./client-data");

const COOKIE = "_gv";
const MAX_AGE = 34560000; // 400 days

function readVisitorCookie(req) {
  const raw = req.header("cookie") || "";
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-fA-F-]{36})`).exec(raw);
  return m && isUuid(m[1]) ? m[1].toLowerCase() : null;
}
function setVisitorCookie(res, id) {
  res.append("Set-Cookie", `${COOKIE}=${id}; Path=/; Max-Age=${MAX_AGE}; Secure; HttpOnly; SameSite=Lax`);
}

async function touchVisitorById(pool, { id, ip }) {
  const { rows } = await pool.query(
    `INSERT INTO visitors (id, first_ip, last_ip, hit_count) VALUES ($1, $2, $2, 1)
     ON CONFLICT (id) DO UPDATE SET last_seen = now(), last_ip = COALESCE($2, visitors.last_ip), hit_count = visitors.hit_count + 1
     RETURNING id`, [id, ip || null]);
  return rows[0].id;
}

async function touchVisitor(pool, { req, res, ip }) {
  let id = readVisitorCookie(req);
  const fresh = !id;
  if (fresh) id = crypto.randomUUID();
  await touchVisitorById(pool, { id, ip });
  if (fresh && res) setVisitorCookie(res, id);
  return id;
}

module.exports = { readVisitorCookie, setVisitorCookie, touchVisitor, touchVisitorById, COOKIE };
```

- [ ] **Step 5: Implement `lib/hits.js`**

```js
const crypto = require("crypto");
const { enrich } = require("./enrich");
const { touchVisitor } = require("./visitors");

const CARRIER_TYPES = ["link", "pixel", "image", "file", "site"];
const CARRIER_TABLE = { link: "links", pixel: "pixels", image: "images", file: "files", site: "sites" };
const CARRIER_LABEL = { link: "Link", pixel: "Pixel", image: "Bild", file: "Datei", site: "Website" };

const RECIPIENT_TOKEN_RE = /^[A-Za-z0-9]{8,32}$/;
async function resolveRecipient(pool, req) {
  const r = req.query && typeof req.query.r === "string" ? req.query.r : null;
  if (!r || !RECIPIENT_TOKEN_RE.test(r)) return null;
  const { rows } = await pool.query("SELECT id FROM mailing_recipients WHERE token = $1", [r]);
  return rows.length ? rows[0].id : null;
}

// The single write path for every tracked event. `extra` may carry utm_*, page_url, page_title,
// client (already sanitized), source_hit_id, referrer override. Returns {id, token}.
async function recordHit(pool, { req, res, carrierType, carrierId, event, extra = {}, visitorId = null, setCookie = true }) {
  if (!CARRIER_TYPES.includes(carrierType)) throw new Error(`unknown carrier type ${carrierType}`);
  const e = enrich(req, { carrierType });
  const token = crypto.randomUUID();
  const recipientId = await resolveRecipient(pool, req);
  let vid = visitorId;
  if (!vid && setCookie) vid = await touchVisitor(pool, { req, res, ip: e.ip });
  const cols = {
    carrier_type: carrierType, carrier_id: carrierId, event, token,
    ip: e.ip, ip_asn: e.ip_asn, ip_org: e.ip_org, ip_type: e.ip_type,
    country: e.country, region: e.region, city: e.city, lat: e.lat, lng: e.lng, timezone: e.timezone,
    referrer: extra.referrer !== undefined ? extra.referrer : e.referrer,
    referrer_host: extra.referrer_host !== undefined ? extra.referrer_host : e.referrer_host,
    user_agent: e.user_agent, browser: e.browser, browser_version: e.browser_version, os: e.os, os_version: e.os_version,
    device_type: e.device_type, device_vendor: e.device_vendor, device_model: e.device_model,
    email_client: e.email_client, language: e.language, is_bot: e.is_bot, bot_reason: e.bot_reason, proxied: e.proxied,
    visitor_id: vid, recipient_id: recipientId,
    utm_source: extra.utm_source ?? null, utm_medium: extra.utm_medium ?? null, utm_campaign: extra.utm_campaign ?? null,
    utm_term: extra.utm_term ?? null, utm_content: extra.utm_content ?? null,
    page_url: extra.page_url ?? null, page_title: extra.page_title ?? null,
    client: extra.client ? JSON.stringify(extra.client) : null,
    source_hit_id: extra.source_hit_id ?? null,
  };
  const keys = Object.keys(cols);
  const { rows } = await pool.query(
    `INSERT INTO hits (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id, token`,
    keys.map((k) => cols[k])
  );
  return rows[0];
}

module.exports = { recordHit, CARRIER_TYPES, CARRIER_TABLE, CARRIER_LABEL, resolveRecipient };
```

- [ ] **Step 6: Implement `lib/ratelimit.js`**

```js
// Fixed-window per-IP limiter for the public POST endpoints (beacon, client data, gps, conversions).
// In-memory like the assistant limiter elsewhere in the stack — one process, no shared state needed.
function rateLimit(perMinute) {
  const buckets = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k); }, 60000).unref();
  return (req, res, next) => {
    const key = req.ip || "unknown";
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt < now) { b = { count: 0, resetAt: now + 60000 }; buckets.set(key, b); }
    b.count++;
    if (b.count > perMinute) return res.status(429).json({ error: "Zu viele Anfragen" });
    next();
  };
}
module.exports = { rateLimit };
```

- [ ] **Step 7: Run all unit tests** — `npm test` → all pass (asn, ua, client-data, render, enrich, ratelimit, smoke).

- [ ] **Step 8: Snapshot** — `bash scripts/snapshot.sh task7-enrich-hits`

---
### Task 8: Deploy the backend skeleton + verify migration on the VPS

This task ships everything built so far behind the existing routes so the migration runs against real data early, while there are only 2 clicks to lose. `server.js` is rewritten minimally here to boot with the new `lib/db.js` and keep the v1 routes working; full routers replace them in later tasks.

**Files:**
- Modify: `go/server.js` (interim: wire db + asn load + keep existing inline routes, adapted to `hits`)

**Interfaces:**
- Consumes: `lib/db.js`, `lib/asn.js`, `lib/hits.js`.
- Produces: a running v2 container with migrated data.

- [ ] **Step 1: Interim server.js**

Replace the top of `server.js` (requires, pool, initDb) to use `lib/db.js`, call `loadAsnDb()` at startup, and change the two write paths (`/:code`, `/px/:token.png`) and the read paths to use `recordHit` + `hits`. Keep the rest as-is for now. Minimum viable diff:
```js
const { pool, initDb } = require("./lib/db");
const { loadAsnDb } = require("./lib/asn");
const { recordHit } = require("./lib/hits");
// ...delete local Pool/initDb/parseUserAgent (now in lib)...
// /:code handler body becomes:
//   const hit = await recordHit(pool, { req, res, carrierType: "link", carrierId: link.id, event: "click",
//     extra: { utm_source: req.query.utm_source || link.utm_source, ... } });
//   const targetWithToken = appendParam(link.target_url, "_gk", hit.token);
//   if (link.capture_mode === "gps") return res.send(gpsInterstitialPage({ target: targetWithToken, token: hit.token }));
//   res.redirect(302, targetWithToken);
// /px/:token.png handler body becomes recordHit(..., carrierType:"pixel", event:"open", setCookie:false-> but pixels DO set _gv; keep setCookie true).
// Replace the three list/detail SQL blocks that referenced clicks/pixel_opens with hits equivalents:
//   clicks for a link  = SELECT ... FROM hits WHERE carrier_type='link' AND carrier_id=$1 AND event='click' AND is_bot=false
//   opens for a pixel  = ... carrier_type='pixel' AND event='open' AND is_bot=false
//   unique_visitors    = COUNT(DISTINCT visitor_id)
// /api/conversions: look up hit by token instead of clicks, insert conversions(hit_id,...).
// /api/clicks/:token/gps route path stays for now (public matcher still lists it); update to hits.
```
The engineer implements this concretely by editing the existing handlers; the full clean routers arrive in Tasks 10–15, so this interim edit only needs to compile, migrate, and keep the current UI functional.

- [ ] **Step 2: Local boot check** — `cd go && node -e "require('./server.js')" ` will try to connect to PG and fail on DNS; instead just syntax-check: `node --check server.js` → no output = ok. `npm test` still green.

- [ ] **Step 3: Back up the live go DB first**

Run:
```
ssh -i ~/.ssh/emha_ed25519 -o BatchMode=yes root@217.154.168.105 \
 'docker exec -e PGPASSWORD="$(grep -oP "^GO_PG_PASS=\K.*" /opt/stack/.env)" stack-postgresql-1 pg_dump -U go -d go > /opt/stack/backups/go-pre-v2-$(date +%F).sql && wc -l /opt/stack/backups/go-pre-v2-*.sql'
```
Expect a line count > 0. (If `.env` grep is blocked, ask the user to run it via `!`.)

- [ ] **Step 4: Deploy** — `cd go && ./deploy.sh` → expect `go: healthy`.

- [ ] **Step 5: Verify migration** — `docker exec stack-go-1 node test/integration.js` → the migration section passes; `docker exec stack-postgresql-1 psql -U go -d go -tAc "SELECT carrier_type, event, count(*) FROM hits GROUP BY 1,2"` shows `link|click|2`. Also confirm the existing SPA still loads at `https://go.emha.app/app/` and the old link's detail page renders.

- [ ] **Step 6: Snapshot** — `bash scripts/snapshot.sh task8-migrated`

---

### Task 9: `lib/uploads.js` + `lib/pages.js`

**Files:**
- Create: `go/lib/uploads.js`, `go/lib/pages.js`, `go/test/unit/uploads.test.js`

**Interfaces:**
- Produces: `sniffImage(buf) → {mime, ext}|null`, `imageDimensions(buf, mime) → {width, height}|null`, `UPLOAD_ROOT`, `saveUpload(kind, token, buf, ext) → storagePath`, `readUpload(storagePath) → Buffer`, `deleteUpload(storagePath)`, `totalUploadBytes(pool) → number`, `QUOTA_BYTES`, `MAX_IMAGE`, `MAX_FILE`; `pages.notFoundPage()`, `pages.interstitialPage({target, token, mode})`, `pages.privacyPage(text)`.

- [ ] **Step 1: Failing tests**

`go/test/unit/uploads.test.js`:
```js
const test = require("node:test");
const assert = require("node:assert/strict");
const { sniffImage, imageDimensions } = require("../../lib/uploads");

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000100000000806000000", "hex"); // 16x8-ish header
const GIF = Buffer.from("474946383961" + "0a00" + "0500", "hex"); // GIF89a 10x5 (LE)
const JPG = Buffer.from("ffd8ffe000104a464946", "hex");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
const SVG = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>");

test("sniffImage detects real types, rejects svg/other", () => {
  assert.deepEqual(sniffImage(PNG), { mime: "image/png", ext: "png" });
  assert.deepEqual(sniffImage(GIF), { mime: "image/gif", ext: "gif" });
  assert.deepEqual(sniffImage(JPG), { mime: "image/jpeg", ext: "jpg" });
  assert.deepEqual(sniffImage(WEBP), { mime: "image/webp", ext: "webp" });
  assert.equal(sniffImage(SVG), null);
  assert.equal(sniffImage(Buffer.from("hello")), null);
});
test("imageDimensions reads png and gif", () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000001000000008008060000", "hex"); // width=256 height=128
  assert.deepEqual(imageDimensions(png, "image/png"), { width: 256, height: 128 });
  const gif = Buffer.from("47494638396140010500", "hex"); // GIF89a width=0x0140=320 height=0x0005=5
  assert.deepEqual(imageDimensions(gif, "image/gif"), { width: 320, height: 5 });
});
```

- [ ] **Step 2: Run, expect failure.**

- [ ] **Step 3: Implement `lib/uploads.js`**

```js
const fs = require("fs");
const path = require("path");

const UPLOAD_ROOT = process.env.UPLOAD_ROOT || "/data/uploads";
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_FILE = 100 * 1024 * 1024;
const QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { mime: "image/gif", ext: "gif" };
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}
function imageDimensions(buf, mime) {
  try {
    if (mime === "image/png") return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === "image/gif") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  } catch {}
  return null; // jpeg/webp dimensions omitted (not worth a parser); nullable columns.
}
function dir(kind) { return path.join(UPLOAD_ROOT, kind === "image" ? "images" : "files"); }
function saveUpload(kind, token, buf, ext) {
  const d = dir(kind);
  fs.mkdirSync(d, { recursive: true });
  const p = path.join(d, `${token}.${ext}`);
  fs.writeFileSync(p, buf);
  return p;
}
function readUpload(storagePath) { return fs.readFileSync(storagePath); }
function deleteUpload(storagePath) { try { fs.unlinkSync(storagePath); } catch {} }
async function totalUploadBytes(pool) {
  const { rows } = await pool.query("SELECT COALESCE((SELECT SUM(size_bytes) FROM images WHERE archived_at IS NULL),0) + COALESCE((SELECT SUM(size_bytes) FROM files WHERE archived_at IS NULL),0) AS total");
  return Number(rows[0].total);
}
module.exports = { UPLOAD_ROOT, MAX_IMAGE, MAX_FILE, QUOTA_BYTES, sniffImage, imageDimensions, saveUpload, readUpload, deleteUpload, totalUploadBytes };
```

- [ ] **Step 4: Implement `lib/pages.js`** — move `notFoundPage`, add `interstitialPage` (used for both beacon and gps modes; a `mode` flag toggles the GPS buttons) and `privacyPage`. All CSP-safe (no inline scripts; external `/interstitial.js` and `/gps-redirect.js` read `data-*`).

```js
const { escapeHtml } = require("./util");
const SHELL = (title, body) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem}
.card{max-width:420px;text-align:center;background:#161618;border:1px solid #2a2a2d;border-radius:14px;padding:1.75rem}
h1{font-size:1.15rem;margin:0 0 .5rem}p{color:#aaa;font-size:.92rem;line-height:1.5}
button{display:block;width:100%;margin-top:.9rem;padding:.7rem 1rem;border-radius:8px;border:none;font-size:.95rem;font-weight:600;cursor:pointer;font-family:inherit}
.primary{background:#e07b39;color:#fff}.ghost{background:transparent;color:#999;border:1px solid #333}</style></head><body>${body}</body></html>`;

function notFoundPage() {
  return SHELL("Link nicht gefunden", `<div class="card"><h1>Link nicht gefunden</h1><p>Dieser Kurzlink existiert nicht (mehr) oder ist abgelaufen.</p></div>`);
}
function interstitialPage({ target, token, mode }) {
  const gpsButtons = mode === "gps"
    ? `<button class="primary" id="allow">Standort freigeben &amp; weiter</button><button class="ghost" id="skip">Ohne Standort fortfahren</button>`
    : ``;
  const script = mode === "gps" ? "/gps-redirect.js" : "/interstitial.js";
  return SHELL("Weiterleitung …", `<div class="card" id="go-card" data-target="${escapeHtml(target)}" data-token="${escapeHtml(token)}" data-mode="${escapeHtml(mode || "beacon")}">
    <h1>Weiterleitung …</h1><p>${mode === "gps" ? "Dieser Link möchte deinen ungefähren Standort abrufen, bevor du weitergeleitet wirst. Du kannst das ablehnen und trotzdem fortfahren." : "Du wirst gleich weitergeleitet …"}</p>
    ${gpsButtons}<noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"></noscript></div>`);
}
function privacyPage(text) {
  const body = text && text.trim() ? escapeHtml(text).replace(/\n/g, "<br>") : "Datenschutzinformationen werden noch ergänzt.";
  return SHELL("Datenschutz", `<div class="card" style="text-align:left;max-width:640px"><h1>Datenschutz</h1><p>${body}</p></div>`);
}
module.exports = { notFoundPage, interstitialPage, privacyPage };
```

- [ ] **Step 5: Run tests** — pass.
- [ ] **Step 6: Snapshot** — `bash scripts/snapshot.sh task9-uploads-pages`

---

### Task 10: `routes/public.js` — all anonymous surfaces

**Files:**
- Create: `go/routes/public.js`
- Modify: `go/server.js` (mount it, remove the now-migrated inline public handlers)
- Modify: `go/test/integration.js` (append public-surface section at the INTEGRATION-SECTIONS marker)

**Interfaces:**
- Consumes: `recordHit`, `enrich`, uploads, pages, `sanitizeClient`, `sanitizeEngagement`, `parseJsonBody`, `rateLimit`, db.
- Produces: routes `GET /:code`, `GET /px/:token.png`, `GET /i/:tokenext`, `GET /f/:token/:filename`, `GET /t.js`, `GET /pixel.js`, `GET /interstitial.js`, `GET /gps-redirect.js`, `POST /api/beacon`, `POST /api/beacon/:token/engagement`, `POST /api/hits/:token/client`, `POST /api/hits/:token/gps`, `POST /api/conversions` (+OPTIONS), `GET /datenschutz`. `mountPublic(app)`.

- [ ] **Step 1: Write integration section (failing)** — append after the marker in `test/integration.js`:
```js
  let linkCode, pixelToken, hitToken;
  await t("public: create link (redirect) and follow it records a click hit", async () => {
    const r = await api("POST", "/api/links", { target_url: "https://example.com/x", title: "__itest__redirect" });
    assert.equal(r.status, 201); created.links.push(r.json.item.id); linkCode = r.json.item.short_code;
    const follow = await fetch(BASE + "/" + linkCode, { headers: PUB({ "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", "accept-language": "de-DE", "x-forwarded-for": "8.8.8.8" }), redirect: "manual" });
    assert.equal(follow.status, 302);
    const loc = follow.headers.get("location"); assert.match(loc, /_gk=/);
    assert.match(follow.headers.get("set-cookie") || "", /_gv=/);
    hitToken = new URL(loc).searchParams.get("_gk");
    const { rows } = await pool.query("SELECT * FROM hits WHERE token=$1", [hitToken]);
    assert.equal(rows[0].event, "click"); assert.equal(rows[0].ip_asn, 15169); assert.equal(rows[0].browser, "Chrome"); assert.equal(rows[0].is_bot, false);
  });
  await t("public: bot UA is flagged, still stored", async () => {
    await fetch(BASE + "/" + linkCode, { headers: PUB({ "user-agent": "Slackbot-LinkExpanding 1.0", "x-forwarded-for": "8.8.8.8" }), redirect: "manual" });
    const { rows } = await pool.query("SELECT is_bot, bot_reason FROM hits WHERE carrier_type='link' AND is_bot=true ORDER BY id DESC LIMIT 1");
    assert.equal(rows[0].is_bot, true); assert.equal(rows[0].bot_reason, "Slackbot");
  });
  await t("public: conversion against the click token", async () => {
    const r = await api("POST", "/api/conversions", { token: hitToken, value: 42, label: "__itest__" }, PUB({ "Content-Type": "application/json" }));
    assert.equal(r.status, 201);
    const { rows } = await pool.query("SELECT * FROM conversions WHERE hit_id=(SELECT id FROM hits WHERE token=$1)", [hitToken]);
    assert.equal(Number(rows[0].value), 42);
  });
  await t("public: pixel open + gmail proxy detection", async () => {
    const p = await api("POST", "/api/pixels", { name: "__itest__pixel" }); created.pixels.push(p.json.item.id); pixelToken = p.json.item.token;
    const png = await fetch(BASE + "/px/" + pixelToken + ".png", { headers: PUB({ "user-agent": "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)", "x-forwarded-for": "66.102.8.1" }) });
    assert.equal(png.headers.get("content-type"), "image/png");
    const { rows } = await pool.query("SELECT email_client, proxied, is_bot FROM hits WHERE carrier_type='pixel' AND carrier_id=$1 ORDER BY id DESC LIMIT 1", [p.json.item.id]);
    assert.equal(rows[0].email_client, "Gmail"); assert.equal(rows[0].proxied, true); assert.equal(rows[0].is_bot, false);
  });
  await t("public: unknown pixel token still returns a 200 png", async () => {
    const png = await fetch(BASE + "/px/deadbeef.png", { headers: PUB() });
    assert.equal(png.status, 200); assert.equal(png.headers.get("content-type"), "image/png");
  });
  await t("public: beacon pageview + engagement + client sanitize", async () => {
    const s = await api("POST", "/api/sites", { name: "__itest__site", domain: "kunde.de" }); created.sites.push(s.json.item.id);
    const bv = await api("POST", "/api/beacon", { site_key: s.json.item.site_key, event: "pageview", page_url: "https://kunde.de/start", page_title: "Start", client: { screen_w: 1920, evil: 1, tz: "Europe/Berlin" } }, PUB({ "Content-Type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0 Safari/537.36", "x-forwarded-for": "8.8.8.8" }));
    assert.equal(bv.status, 201); const tok = bv.json.hit_token;
    const eng = await api("POST", `/api/beacon/${tok}/engagement`, { duration_ms: 5000, scroll_pct: 80, clicks: 3 }, PUB({ "Content-Type": "application/json" }));
    assert.equal(eng.status, 204);
    const { rows } = await pool.query("SELECT client, engagement, page_title FROM hits WHERE token=$1", [tok]);
    assert.deepEqual(rows[0].client, { screen_w: 1920, tz: "Europe/Berlin" });
    assert.equal(rows[0].engagement.scroll_pct, 80);
  });
  await t("public: t.js and pixel.js are byte-served and CORS-open", async () => {
    const js = await fetch(BASE + "/t.js", { headers: PUB() });
    assert.match(js.headers.get("content-type"), /javascript/);
    const conv = await fetch(BASE + "/api/conversions", { method: "OPTIONS", headers: PUB() });
    assert.equal(conv.headers.get("access-control-allow-origin"), "*");
  });
```

- [ ] **Step 2: Implement `routes/public.js`** — an `express.Router()` (or `mountPublic(app)`) implementing every handler. Key details, each spelled out:
  - `express.raw` is NOT used here; JSON parsing is the app-level `express.json({limit:'16kb'})`. `rateLimit(60)` is applied to `POST /api/beacon`, `/api/beacon/:token/engagement`, `/api/hits/:token/client`, `/api/hits/:token/gps`, `/api/conversions`.
  - `/px/:token.png`: look up pixel by token; if found and not archived, `recordHit(pool,{req,res,carrierType:"pixel",carrierId,event:"open"})` in try/catch; always send `TRANSPARENT_PNG` with `Cache-Control: no-store`.
  - `/i/:tokenext`: split `tokenext` on last `.`; look up image by token; on match record `event:"view"` and stream the stored file with `Cache-Control: no-store, private` and its stored mime; on miss send the transparent PNG (never 404 — same anti-probe posture as pixels).
  - `/f/:token/:filename`: look up file; record `event:"download"`; stream with `Content-Disposition: attachment; filename="<stored filename>"`, `X-Content-Type-Options: nosniff`, mime from a small whitelist else `application/octet-stream`; miss → `notFoundPage()` 404.
  - `/t.js` (and alias `/pixel.js`): serve the browser snippet (see Step 3) with `Content-Type: application/javascript`, `Cache-Control: public, max-age=3600`, and CORS `*`.
  - `/interstitial.js`: external script for beacon-mode links — reads `#go-card` `data-target`/`data-token`, collects the same client object `t.js` does, `fetch('/api/hits/'+token+'/client',{keepalive:true, body})`, then `location.replace(target)`; 300 ms timeout fallback.
  - `/gps-redirect.js`: existing logic, but also collect the client object and POST it to `/api/hits/:token/client`, and POST GPS to `/api/hits/:token/gps` (renamed).
  - `POST /api/beacon`: validate `site_key` → site; `event` must be `pageview`; `client = sanitizeClient(body.client)`; if `body.sv` is a uuid, `touchVisitorById` and use as visitor; else `touchVisitor` via cookie is N/A cross-origin, so visitor comes from `client.sv`. Correlate `_gk`: if `body.gk` matches a hit token, set `source_hit_id`. Record `carrierType:"site"`, return `{hit_token}`. CORS `*`.
  - `POST /api/beacon/:token/engagement`: `sanitizeEngagement`; `UPDATE hits SET engagement=$1 WHERE token=$2 AND occurred_at > now() - interval '1 hour'`. 204. CORS `*`.
  - `POST /api/hits/:token/client`: `sanitizeClient`; `UPDATE hits SET client=$1 WHERE token=$2 AND occurred_at > now() - interval '1 hour'`. 204.
  - `POST /api/hits/:token/gps`: existing coordinate validation; `UPDATE hits SET gps_lat/lng/accuracy/captured_at WHERE token=$2`. 204.
  - `POST /api/conversions`: look up hit by token; insert `conversions(hit_id,value,label)`. CORS. (unchanged logic, `hit_id`.)
  - `/datenschutz`: `privacyPage(await getSetting('privacy_text'))`.
  - The snippet strings contain no server template injection — they are static JS text.

- [ ] **Step 3: The `/t.js` body** (static string in the route):
```js
const T_JS = `(function(){
  var s=document.currentScript, base="${BASE_URL}", key=s&&s.getAttribute("data-site")||"";
  function param(n){var m=new RegExp('[?&]'+n+'=([^&]+)').exec(location.search);return m?decodeURIComponent(m[1]):null;}
  function cookie(n){return (document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]+)'))||[])[1];}
  function uuid(){return (crypto.randomUUID?crypto.randomUUID():String(Math.random())+Date.now());}
  var sv=cookie("_gsv"); if(!sv){sv=uuid();try{document.cookie="_gsv="+sv+";path=/;max-age=34560000;SameSite=Lax"}catch(e){}}
  var gk=param("_gk")||cookie("_gk"); if(param("_gk")){try{document.cookie="_gk="+gk+";path=/;max-age=2592000;SameSite=Lax"}catch(e){}}
  var c=(function(){var n=navigator,sc=screen,co=n.connection||{};return{screen_w:sc.width,screen_h:sc.height,viewport_w:innerWidth,viewport_h:innerHeight,dpr:devicePixelRatio,tz:Intl.DateTimeFormat().resolvedOptions().timeZone,lang:n.language,langs:n.languages,platform:n.platform,touch:"ontouchstart"in window,connection:co.effectiveType,dark:matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches,cores:n.hardwareConcurrency,memory_gb:n.deviceMemory,cookies_enabled:n.cookieEnabled,dnt:n.doNotTrack==="1",sv:sv}})();
  var tok=null;
  fetch(base+"/api/beacon",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({site_key:key,event:"pageview",page_url:location.href,page_title:document.title,referrer:document.referrer,gk:gk,client:c})}).then(function(r){return r.json()}).then(function(d){tok=d&&d.hit_token}).catch(function(){});
  var start=Date.now(),maxScroll=0,clicks=0;
  addEventListener("scroll",function(){var h=document.body.scrollHeight-innerHeight;if(h>0)maxScroll=Math.max(maxScroll,Math.round(scrollY/h*100))},{passive:true});
  addEventListener("click",function(){clicks++},true);
  function flush(){if(!tok)return;try{navigator.sendBeacon(base+"/api/beacon/"+tok+"/engagement",new Blob([JSON.stringify({duration_ms:Date.now()-start,scroll_pct:maxScroll,clicks:clicks})],{type:"application/json"}))}catch(e){}}
  addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")flush()});
  addEventListener("pagehide",flush);
  window.goTrack=function(o){o=o||{};var t=gk||tok;if(!t)return;fetch(base+"/api/conversions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:t,value:o.value!=null?o.value:null,label:o.label||null})}).catch(function(){})};
})();`;
```

- [ ] **Step 4: Deploy + integration** — `./deploy.sh`; `docker exec stack-go-1 node test/integration.js` → public section passes.
- [ ] **Step 5: Snapshot** — `bash scripts/snapshot.sh task10-public`

---

### Task 11: `routes/carriers.js` — links, pixels, images, files, sites CRUD

**Files:**
- Create: `go/routes/carriers.js`
- Modify: `go/server.js` (mount; remove interim link/pixel admin routes)
- Modify: `go/test/integration.js` (append carriers section)

**Interfaces:**
- Consumes: db, util, uploads, `CARRIER_TABLE`.
- Produces: for links `GET/POST /api/links`, `GET/PATCH/POST(:id/archive)/POST(:id/restore)/DELETE /api/links/:id`, `GET /api/links/:id/qr.png`; parallel routers for `/api/pixels`, `/api/images`, `/api/files`, `/api/sites`. Shared helpers `listCarrier(table, req)`, `carrierDetail(...)`, `archive/restore/del`. List supports `?q=&campaign_id=&customer_id=&created_by=&archived=0|1&sort=recent|hits|name`.

- [ ] **Step 1: Integration section (failing)** — covers: create link with `capture_mode='beacon'`, custom code reserved-word rejection (`i`, `f`, `px`), edit all fields incl. `short_code` + `capture_mode` + `campaign_id` + `customer`, archive→restore, list filters (`?q=`, `?archived=1`, `?sort=hits`), image upload (valid png → 201, svg → 400, 6 MB → 413), file upload + download headers, site create returns `site_key`, quota rejection path (mock by inserting a fake huge row then attempting upload → 413, then delete fake row).
```js
  await t("carriers: link capture_mode + reserved code", async () => {
    const ok = await api("POST", "/api/links", { target_url: "https://a.de", capture_mode: "beacon", custom_code: "itestbeacon" });
    assert.equal(ok.status, 201); created.links.push(ok.json.item.id); assert.equal(ok.json.item.capture_mode, "beacon");
    const bad = await api("POST", "/api/links", { target_url: "https://a.de", custom_code: "i" });
    assert.equal(bad.status, 400);
  });
  await t("carriers: edit all fields incl short_code", async () => {
    const c = await api("POST", "/api/campaigns", { name: "__itest__c" }); created.campaigns.push(c.json.item.id);
    const id = created.links[created.links.length - 1];
    const up = await api("PATCH", `/api/links/${id}`, { short_code: "itestbeacon2", capture_mode: "gps", campaign_id: c.json.item.id, utm_source: "news", customer_id: 1, customer_name: "ACME" });
    assert.equal(up.status, 200); assert.equal(up.json.item.short_code, "itestbeacon2"); assert.equal(up.json.item.capture_mode, "gps");
  });
  await t("carriers: image upload validates magic bytes + size", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100806000000", "hex");
    const good = await fetch(BASE + "/api/images?name=__itest__img", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: png });
    assert.equal(good.status, 201); created.images.push((await good.json()).item.id);
    const svg = await fetch(BASE + "/api/images?name=__itest__svg", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: Buffer.from("<svg></svg>") });
    assert.equal(svg.status, 400);
  });
  await t("carriers: file upload + attachment download", async () => {
    const up = await fetch(BASE + "/api/files?name=__itest__f&filename=liste.pdf", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: Buffer.from("%PDF-1.4 test") });
    assert.equal(up.status, 201); const item = (await up.json()).item; created.files.push(item.id);
    const dl = await fetch(BASE + "/f/" + item.token + "/liste.pdf", { headers: PUB() });
    assert.match(dl.headers.get("content-disposition"), /attachment/); assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  });
  await t("carriers: list filters", async () => {
    const q = await api("GET", "/api/links?q=itestbeacon2");
    assert.ok(q.json.items.length >= 1);
    const arch = await api("GET", "/api/links?archived=1");
    assert.ok(Array.isArray(arch.json.items));
  });
```

- [ ] **Step 2: Implement `routes/carriers.js`.** Details:
  - `listCarrier`: builds `WHERE` from filters, `LEFT JOIN hits h ON h.carrier_type=$type AND h.carrier_id=<table>.id AND h.is_bot=false`, `COUNT(h.id) AS hit_count`, `COUNT(DISTINCT h.visitor_id) AS unique_count`, `GROUP BY`, `ORDER BY` per `sort`. `archived` filter: default `archived_at IS NULL`, `?archived=1` → `IS NOT NULL`.
  - links create/edit: reuse `isValidTargetUrl`, `CODE_RE`, `RESERVED_CODES`, uniqueness; `capture_mode` ∈ {redirect,beacon,gps} (default redirect; map legacy `gps_enabled` boolean in body too for the old UI). PATCH updates target_url,title,capture_mode,expires_at,campaign_id,customer_id,customer_name,short_code (validate new code), utm_*.
  - images/files upload: route uses a per-route `express.raw({type:'*/*', limit: MAX_FILE})`. Name/filename from query. Images: `sniffImage` → 400 if null, size > MAX_IMAGE → 413; `imageDimensions`; check `totalUploadBytes + size <= QUOTA_BYTES` else 413; `saveUpload`; insert. Files: size > MAX_FILE → 413; quota; `saveUpload`; insert with client-supplied filename sanitized (`path.basename`, strip control chars).
  - delete: also `deleteUpload(storage_path)` for images/files (mirrors doku's attachment-cleanup fix).
  - qr.png for links unchanged.
  - archive/restore/delete generic over table.

- [ ] **Step 3: Deploy + integration** → carriers section passes.
- [ ] **Step 4: Snapshot** — `bash scripts/snapshot.sh task11-carriers`

---

### Task 12: `routes/mailings.js` — mailings, recipients, render, export

**Files:**
- Create: `go/routes/mailings.js`; Modify: `go/server.js`, `go/test/integration.js`

**Interfaces:**
- Consumes: `render.js`, `archiver`, db, util.
- Produces: `GET/POST /api/mailings`, `GET/PATCH/DELETE /api/mailings/:id`, `POST /api/mailings/:id/recipients` (paste CSV), `GET /api/mailings/:id/recipients`, `GET /api/mailings/:id/recipient/:rid` (timeline), `POST /api/mailings/:id/preview` (renders body for first/given recipient), `GET /api/mailings/:id/export.zip`, `POST /api/mailings/:id/archive`, restore, `DELETE /api/mailings/:id/recipients/:rid`.

- [ ] **Step 1: Integration section (failing)** — create mailing (auto-creates a linked pixel), paste recipient CSV (2 valid + 1 bad), render preview with `{{name}}`/`{{link:code}}`/`{{pixel}}` → assert substituted + `?r=` present, export.zip → assert `content-type: application/zip` and non-empty, recipient timeline after simulating an open (`GET /px/<pixeltoken>.png?r=<rtoken>`), forwarding badge (two hits differing country) surfaces in the recipient detail JSON as `forwarded_suspected: true`.
```js
  await t("mailings: create + auto pixel + recipients + preview + export", async () => {
    const link = await api("POST", "/api/links", { target_url: "https://a.de", custom_code: "itestml" }); created.links.push(link.json.item.id);
    const m = await api("POST", "/api/mailings", { name: "__itest__mail", subject: "Hi", body_html: "Hallo {{name}}: {{link:itestml}} {{pixel}}" });
    assert.equal(m.status, 201); created.mailings.push(m.json.item.id); assert.ok(m.json.item.pixel_id);
    const rec = await api("POST", `/api/mailings/${m.json.item.id}/recipients`, { csv: "email;name\na@b.de;Anna\nbad;X" });
    assert.equal(rec.json.added, 1); assert.equal(rec.json.errors.length, 1);
    const pv = await api("POST", `/api/mailings/${m.json.item.id}/preview`, {});
    assert.match(pv.json.html, /Anna/); assert.match(pv.json.html, /\/itestml\?r=/); assert.match(pv.json.html, /px\/.+\?r=/);
    const zip = await fetch(BASE + `/api/mailings/${m.json.item.id}/export.zip`, { headers: ADMIN });
    assert.equal(zip.headers.get("content-type"), "application/zip"); assert.ok(Number(zip.headers.get("content-length")) > 0 || (await zip.arrayBuffer()).byteLength > 0);
  });
```

- [ ] **Step 2: Implement.** `POST /api/mailings` inserts the mailing, then creates a pixel named `Mailing: <name>` and sets `mailings.pixel_id` + `pixels.mailing_id`. Recipients: `parseRecipientsCsv(body.csv)`; insert each with `token = randomCode(12)`; return `{added, errors}`. Preview/export use `renderMailing` with maps built from the mailing's linked pixel + all links/images/files referenced (for export, resolve every `{{link:code}}` etc. by scanning the template, or simply pass all active carriers — pass maps of the carriers named in the template). Export streams a zip (`archiver`) of `<n>-<email>.html` + `empfaenger.csv`. Recipient timeline: `SELECT ... FROM hits WHERE recipient_id=$1 ORDER BY occurred_at`; compute `forwarded_suspected` = ≥2 non-bot hits with differing `country` or `(os,browser)`.

- [ ] **Step 3: Deploy + integration** → passes.
- [ ] **Step 4: Snapshot** — `task12-mailings`

---

### Task 13: `routes/campaigns.js` + `routes/admin.js`

**Files:**
- Create: `go/routes/campaigns.js`, `go/routes/admin.js`; Modify: `go/server.js`, `go/test/integration.js`

**Interfaces:**
- campaigns: `GET/POST /api/campaigns`, `GET/DELETE /api/campaigns/:id` — now aggregating hits across ALL carriers (links, pixels, images, files, sites) plus mailings, not just links+pixels.
- admin: `GET /api/me` (unchanged), `GET /api/customers` (proxy to doku), `GET/PUT /api/settings`.

- [ ] **Step 1: Integration section (failing)** — campaign detail lists carriers of each type with per-carrier hit counts; `/api/customers` returns `{customers:[...]}` or `{customers:[], error}` when doku unreachable (assert it never 500s); settings round-trip (`PUT {ip_retention_days:'90', privacy_text:'x'}` then `GET` returns them, and `/datenschutz` shows `x`).

- [ ] **Step 2: Implement.**
  - campaigns list: aggregate `hits` grouped by campaign via each carrier table's `campaign_id`. Detail returns arrays per carrier type + mailings, each row with `hit_count` (non-bot).
  - `GET /api/customers`: `fetch("http://doku:3000/api/customers", { headers: { "X-Internal-Auth": process.env.DOKU_INTERNAL_SECRET } })` with a 2 s `AbortSignal.timeout`; map to `[{id,name}]`; on any error return `{customers: [], error: "doku nicht erreichbar"}` (200, never throws). Requires `DOKU_INTERNAL_SECRET` env (added in Task 17 compose edit).
  - settings: `GET` returns `{ip_retention_days, privacy_text}`; `PUT` validates `ip_retention_days ∈ {0,30,90,365}`, saves via `setSetting`.

- [ ] **Step 3: Deploy + integration** → passes (customers may show the doku-unreachable branch until Task 17 adds the env + network; assert the graceful shape either way).
- [ ] **Step 4: Snapshot** — `task13-campaigns-admin`

---

### Task 14: `lib/stats.js` + `routes/stats.js` — overview, hits, live, visitor, CSV

**Files:**
- Create: `go/lib/stats.js`, `go/routes/stats.js`, `go/test/unit/stats.test.js`; Modify: `go/server.js`, `go/test/integration.js`

**Interfaces:**
- `lib/stats.js`: `parseRange(query) → {from: Date|null, to: Date|null, bucket:'hour'|'day', label}`, `buildHitWhere({carrierType, carrierId, range, bots}) → {sql, params}`, `csvEscape(v)`.
- `routes/stats.js`: `GET /api/stats/overview`, `GET /api/stats/carrier/:type/:id`, `GET /api/hits`, `GET /api/hits/:id`, `GET /api/visitors/:id`, `GET /api/live`, `GET /api/hits.csv`. All accept `range=7d|30d|90d|all|custom&from=&to=`, `bots=0|1`, `customer_id=`.

- [ ] **Step 1: Unit tests for `parseRange`/`csvEscape`** (`stats.test.js`): `7d`/`30d`/`90d` set `from` ≈ now−Nd and `bucket` day (hour for `≤2d`); `all` → `{from:null}`; `custom` parses ISO `from`/`to`, invalid → falls back to 30d; `csvEscape` quotes commas/quotes/newlines.

- [ ] **Step 2: Run, expect failure. Step 3: Implement.**
  - `parseRange`: map presets to `from`; `bucket = 'hour'` if span ≤ 2 days else `'day'`.
  - overview: totals (`hits`, `unique = COUNT(DISTINCT visitor_id)`, `conversions`, `bot_count`), `by_day/hour` series (via `date_trunc` in `Europe/Berlin`: `date_trunc($bucket, occurred_at AT TIME ZONE 'Europe/Berlin')`), top carriers (join each carrier table for names), by_country, by_city, by_referrer_host, by_browser, by_os, by_device_type, by_email_client, and a weekday×hour matrix (`EXTRACT(dow ...)`, `EXTRACT(hour ...)` in Berlin). Every aggregate respects `bots` and `customer_id`.
  - `GET /api/hits`: paginated 50/page (`?page=`, `?carrier_type=&carrier_id=`), all columns; `GET /api/hits/:id` one row incl. `client`/`engagement`; `GET /api/visitors/:id` all hits for a visitor; `GET /api/live` last 100 (no range); `GET /api/hits.csv` streams CSV of the filtered set with `Content-Disposition: attachment`.

- [ ] **Step 3b: Integration section** — after generating hits in earlier tasks: overview returns non-zero totals and correct `bot_count`; `?bots=1` ≥ `?bots=0`; csv has a header row + N data rows; visitor endpoint returns the multi-hit visitor from the redirect test.
- [ ] **Step 4: Deploy + integration** → passes.
- [ ] **Step 5: Snapshot** — `task14-stats`

---

### Task 15: Final `server.js` assembly + retention job

**Files:**
- Modify: `go/server.js` (final form), `go/test/integration.js` (retention unit-ish check)

**Interfaces:**
- Consumes: all routers. Produces: the ~120-line bootstrap.

- [ ] **Step 1: Final `server.js`**
```js
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { pool, initDb, getSetting } = require("./lib/db");
const { loadAsnDb } = require("./lib/asn");
const publicRoutes = require("./routes/public");
const carriers = require("./routes/carriers");
const mailings = require("./routes/mailings");
const campaigns = require("./routes/campaigns");
const stats = require("./routes/stats");
const admin = require("./routes/admin");

const app = express();
app.get("/healthz", (req, res) => res.status(200).send("ok"));

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(403).type("text/plain").send("Forbidden");
  next();
});
app.set("trust proxy", true);

// Public router first (raw/json handled inside per-route); admin JSON parser scoped to /api admin routes.
publicRoutes.mount(app);                 // registers its own body parsers per route
app.use("/api", express.json({ limit: "1mb" }));
admin.mount(app);
carriers.mount(app);
mailings.mount(app);
campaigns.mount(app);
stats.mount(app);
app.use("/app", express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

// Short-code redirect + carrier catch-alls are inside publicRoutes; ensure /:code registered LAST there.
publicRoutes.mountCatchAll(app);

process.on("unhandledRejection", (err) => console.error("Unhandled rejection (kept running):", err));

// Daily IP-retention job (default off): blanks ip/lat/lng older than N days, keeps geo/asn.
async function runRetention() {
  const days = parseInt(await getSetting("ip_retention_days", "0"), 10);
  if (!days) return;
  const { rowCount } = await pool.query("UPDATE hits SET ip=NULL, lat=NULL, lng=NULL WHERE ip IS NOT NULL AND occurred_at < now() - ($1 || ' days')::interval", [String(days)]);
  if (rowCount) console.log(`retention: cleared ip on ${rowCount} hits older than ${days}d`);
}
setInterval(runRetention, 24 * 3600 * 1000).unref();

loadAsnDb();
initDb().then(() => { runRetention().catch(() => {}); app.listen(3000, () => console.log("go v2 listening on 3000")); })
  .catch((err) => { console.error("DB init failed", err); process.exit(1); });
```
Note: this requires each router module to export `mount(app)` (and public also `mountCatchAll(app)` for `/:code`, `/i`, `/f`, `/px`). Refactor the routers' export shape accordingly in their tasks — capture that in each router's Produces line: **all routers export `mount(app)`; `public` additionally exports `mountCatchAll(app)`.**

- [ ] **Step 2: Full integration run** — `docker exec stack-go-1 node test/integration.js` → every section passes, final line `N passed, 0 failed`.
- [ ] **Step 3: `npm audit`** in the container image context → 0. Run `docker exec stack-go-1 npm audit --omit=dev || true` (npm not in prod image? it is on node:alpine). If unavailable, run `npm audit` locally against the committed lockfile.
- [ ] **Step 4: Snapshot** — `task15-server-final`

---
### Task 16: Frontend SPA rebuild

The SPA grows from 3 files to a router + view modules. Each is a plain `<script>` (no bundler, no inline script — CSP). Views attach to `window` and are called by the router. This is one task because the pieces share the router contract and are only meaningfully testable together in the browser.

**Files:**
- Modify: `go/public/index.html` (sub-navigation, load all scripts)
- Modify: `go/public/app.js` (router + `api()` helper + shared helpers)
- Create: `go/public/charts.js`, `go/public/widgets.js`, `go/public/views-overview.js`, `go/public/views-carriers.js`, `go/public/views-mailings.js`, `go/public/views-campaigns.js`, `go/public/views-hits.js`, `go/public/views-settings.js`
- Modify: `go/public/styles.css` (subnav, filter bar, tables, badges, heatmap, expandable rows, range picker)

**Interfaces:**
- `app.js` provides `window.go = { view, api(method,path,body), escapeHtml, formatDate, copyToClipboard, fmtNum, badge(text,kind), rangeQuery() }` and a `route()` dispatching hashes to `window.render*` functions.
- Each view module defines `window.renderX = async function(params){...}`.

- [ ] **Step 1: `index.html`** — header with a `[role="tablist"]` sub-navigation: Übersicht · Links · Pixel · Bilder · Dateien · Websites · Mailings · Kampagnen · Live. Load order: tokens.css, styles.css, then `theme.js`, `account-menu.js`, `assistant-widget.js` (shared, unchanged), then `charts.js`, `widgets.js`, all `views-*.js`, `app.js` last. Keep the loading skeleton.

- [ ] **Step 2: `app.js`** — `api()` wraps fetch with JSON + error throw; `route()` maps:
  `/`→renderOverview, `/live`→renderLive, `/links`→renderCarrierList('link'), `/link/:id`→renderCarrierDetail('link',id), same for pixel/image/file/site, `/mailings`,`/mailing/:id`,`/mailing/:id/recipient/:rid`, `/campaigns`,`/campaign/:id`, `/hit/:id`→renderHitDetail, `/visitor/:id`→renderVisitor, `/settings`→renderSettings. Wire the tablist with `wireTablist` (shared) and mark the active tab per hash. Keep `escapeHtml` identical to today's.

- [ ] **Step 3: `charts.js`** — pure SVG, theme-colored via CSS vars:
  - `svgLine(points, {width,height})` → responsive `<svg viewBox>` line chart.
  - `barList(rows, {labelKey, valueKey, max})` → the existing `.stat-row` list (reused).
  - `heatmap(matrix)` → 7×24 grid of `<div>`s with opacity by value, weekday labels (Mo–So), Berlin hours.
  All return HTML strings; no external lib (CSP + the existing "one color, inline SVG" house style).

- [ ] **Step 4: `widgets.js`**
  - `rangePicker(current)` → segmented control (7/30/90 Tage · Alles · Zeitraum…) writing `?range=` into the hash query (store range in a module var + re-render; NOT the URL hash to avoid clashing with the route — keep a `window.go._range` and a `bots` toggle, re-call the current render on change).
  - `statsWidgets(stats)` → the stat-tile grid + day/hour line chart + the by_* bar lists + heatmap, from an overview/carrier stats payload (shared by overview and every carrier detail).
  - `hitsTable(hits, {page, total})` → paginated table; each row expandable (a details row toggled by a button, no inline handler — delegate clicks in the module) showing every column incl. `client`/`engagement` as a key/value list; a "Scanner/Bots einblenden" toggle; a "CSV export" button hitting `/api/hits.csv?...`.
  - `badge(text, kind)` → `<span class="badge badge-<kind>">` for bot/proxied/forwarded/capture-mode.

- [ ] **Step 5: `views-overview.js`** — `renderOverview` (range + bots controls, `statsWidgets`, top-carriers list linking to details, live-feed preview) and `renderLive` (polls `/api/live` every 5 s via `setInterval`, cleared on route change through a `window.go._timers` registry the router clears on every navigation).

- [ ] **Step 6: `views-carriers.js`** — generic list + detail + create + edit for all five carrier types, parameterised by type (labels/fields differ: links have target/code/capture_mode/UTM/QR/conversion-snippet; pixels have the `<img>` snippet; images/files have upload + embed URL + `<img>`/link snippet; sites have the `<script src=t.js data-site>` snippet). List: search box, filter chips (campaign/customer/creator/archived), sort select. Detail reuses `statsWidgets` + `hitsTable`. Edit dialog covers every field. Customer dropdown from `/api/customers` (freetext fallback if `error`).

- [ ] **Step 7: `views-mailings.js`** — list; create (name/subject/body textarea with live preview panel showing rendered HTML + red-marked unknown placeholders from `/preview`); recipient CSV paste (shows added/errors); recipient table (status column, sort/filter, CSV export); "Alle herunterladen" → `export.zip`; recipient detail timeline with the forwarded badge; a note that SMTP sending is planned (status column present but inert).

- [ ] **Step 8: `views-campaigns.js`** — list + detail aggregating all carrier types (reuse `.link-row`). `views-hits.js` — `renderHitDetail` (all fields, map link for GPS), `renderVisitor` (visitor summary + chronological hits across carriers). `views-settings.js` — IP-retention select + privacy_text textarea, save via `PUT /api/settings`.

- [ ] **Step 9: `styles.css` additions** — `.subnav[role=tablist]`, `.filter-bar`, `.hits-table`/`.hit-expand`, `.badge`/`.badge-bot`/`.badge-proxied`/`.badge-forwarded`, `.heatmap`, `.range-picker`, using only `tokens.css` variables (reuse `.stat-*`, `.link-row`, `.code-block`, `.danger-zone`). Mobile: table horizontal scroll wrapper, subnav horizontal scroll.

- [ ] **Step 10: Deploy** — `./deploy.sh` (SPA is static, but rebuild anyway to bake files). 

- [ ] **Step 11: Browser verification (Playwright MCP, per proactive-plugin-usage memory)** — against `https://go.emha.app/app/` (user is logged in via SSO in the connected browser): each tab renders; create a test link of each capture_mode; upload a test image + file; create a site and confirm the snippet; create a mailing with a recipient and see the preview substitute + export download; open a carrier detail and expand a hit row to see client JSON; toggle bots; open the heatmap; change the range. Fix any console errors. Delete all test objects via the UI afterward.

- [ ] **Step 12: Snapshot** — `task16-spa`

---

### Task 17: Caddy, compose env, backup, deploy verification

**Files (on VPS):**
- Modify: `/opt/stack/caddy/Caddyfile` (go block public matcher)
- Modify: `/opt/stack/docker-compose.yml` (go: add `DOKU_INTERNAL_SECRET`, `BASE_URL`, `UPLOAD_ROOT`, mount `go_uploads`; add volume)
- Modify: `/opt/stack/scripts/backup.sh` (add `go_uploads`)
- Modify: `/opt/stack/.env` (add `DOKU_INTERNAL_SECRET` value if not already shared — reuse doku's; ask the user to confirm/paste since `.env` reads are blocked)

**Interfaces:** Consumes the built image. Produces the live, publicly-correct routing + persisted uploads + backed-up volume.

- [ ] **Step 1: Caddy go block** — replace the `@public_exact` line with:
```
@public path /t.js /pixel.js /gps-redirect.js /interstitial.js /api/beacon /api/beacon/* /api/conversions /api/hits/*/client /api/hits/*/gps /px/* /i/* /f/* /datenschutz /healthz
handle @public {
    reverse_proxy go:3000 { header_up X-Internal-Auth {env.GO_INTERNAL_SECRET} }
}
```
Keep `@root`, `@admin` (already includes `/outpost.goauthentik.io/*`), and the final short-code `handle {}`. Remove the old `/api/clicks/*/gps` path.

- [ ] **Step 2: Apply Caddy edit via scp (inode-preserving), then restart** (per the Caddyfile bind-mount memory):
```
scp -i ~/.ssh/emha_ed25519 caddy/Caddyfile root@…:/opt/stack/caddy/Caddyfile   # (edit locally, scp whole file)
ssh … 'cd /opt/stack && docker compose restart caddy && docker exec stack-caddy-1 grep -c "/interstitial.js" /etc/caddy/Caddyfile'
```
Expect grep → `1`.

- [ ] **Step 3: compose go service** — add under `go: environment:`:
```yaml
      BASE_URL: https://go.emha.app
      UPLOAD_ROOT: /data/uploads
      DOKU_INTERNAL_SECRET: ${DOKU_INTERNAL_SECRET}
```
add `volumes: [ go_uploads:/data ]` to the go service and `go_uploads:` to top-level `volumes:`. Confirm `DOKU_INTERNAL_SECRET` exists in `.env` (it's already used by doku — reuse the same value so go can call doku's `/api/customers`). If go must reach doku, both are on the `internal` network already — verify `docker exec stack-go-1 wget -qO- --header "X-Internal-Auth: $DOKU_INTERNAL_SECRET" http://doku:3000/api/customers` returns JSON.

- [ ] **Step 4: backup.sh** — add `go_uploads` to the volume loop list.

- [ ] **Step 5: Redeploy full** — `cd /opt/stack && docker compose up -d go caddy` (go rebuilt by deploy.sh in Task 16; here just ensure env/volume applied → may need `docker compose up -d --force-recreate go`). Confirm 15+ containers healthy; confirm an uploaded image survives `docker compose restart go` (persisted in the volume, not the container fs).

- [ ] **Step 6: External smoke test** — from the workstation: `/healthz` 200; `/t.js` 200 + `application/javascript`; a short code 302s with `_gk` + `Set-Cookie: _gv`; `/px/<t>.png` returns image/png; `/api/conversions` OPTIONS returns CORS `*`; `/app/` redirects through auth (302 to auth.emha.app) for a fresh cookie jar; `/datenschutz` 200. Confirm know/doku/share still 302 normally (only go's block changed).

- [ ] **Step 7: Snapshot + note** — `bash scripts/snapshot.sh task17-infra`

---

### Task 18: Final verification, cleanup, memory

- [ ] **Step 1: Full integration suite once more** — `docker exec stack-go-1 node test/integration.js` → `N passed, 0 failed`; confirm no `__itest__` rows remain: `docker exec stack-postgresql-1 psql -U go -d go -tAc "SELECT count(*) FROM hits WHERE user_agent LIKE '__itest__%'"` → 0, and no `__itest__` links/pixels/images/files/sites/mailings/campaigns.
- [ ] **Step 2: `npm audit`** → 0 vulnerabilities (local against committed lockfile).
- [ ] **Step 3: Data-loss check** — the pre-v2 2 links/2 clicks are present as `hits` (`SELECT count(*) FROM hits WHERE event='click'` ≥ 2) and the original links still resolve.
- [ ] **Step 4: Delete every test artifact** created during browser verification.
- [ ] **Step 5: Update memory** — write `emha_app_go_tracking_v2_2026_09_16.md` (project): the hits-unified model, the 5 carriers + mailings, raw-IP/persistent-visitor decision, ASN DB + ua-parser-js 1.x reversal of the earlier no-lib choice, bot/proxy detection, `_gv`/`_gsv` cookies, snippet-only mailings with SMTP fields pre-built, the retention job, and the migration (clicks/pixel_opens→hits). Note what was deferred (§9). Add the one-line index entry to `MEMORY.md`. Update `emha_app_go_link_shortener.md`'s scope note to point here. Cross-link `[[emha-app-standing-build-rules]]`, `[[emha-app-infrastructure]]`, `[[emha-app-doku-scaling-build-2026-09-15]]` (customers source).
- [ ] **Step 6: Report to user** — what shipped, the honest limits (Gmail/Apple proxy, Safari ITP, ASN/SafeLinks heuristics), and that SMTP send is the natural next round.

---

## Self-Review

**1. Spec coverage:**
- §1 model → Tasks 6 (schema), 11/12/13 (carrier tables in use). ✓
- §2 enrichment (IP/ASN/UA/mail/bot/lang/visitor/recipient) → Tasks 2,3,7. ✓
- §3 client capture (t.js, interstitial, beacon/engagement) → Tasks 9 (pages),10 (routes+snippet),16 (nothing client-side missing). ✓
- §4 recipients → Tasks 6 (table),12 (routes+timeline+forwarded badge). ✓
- §5 mailings snippet+ZIP → Task 12. ✓
- §6 UI (overview/live/lists/detail/hit/visitor/settings/customers/charts) → Tasks 13 (customers/settings),14 (stats),16 (SPA). ✓
- §7 routing/security/uploads/privacy → Tasks 9,10,11,17. ✓
- §8 migration+tests → Tasks 6,8, integration throughout. ✓
- §9 out-of-scope respected (no nodemailer dependency; SMTP fields inert). ✓

**2. Placeholder scan:** Tasks 10, 11, 12, 13, 16 describe some handlers in prose rather than full code blocks. This is deliberate for the CRUD/UI tasks — they follow the *existing* server.js/app.js patterns verbatim (shown in full in the plan's context) and each has concrete failing integration tests defining the exact contract (status codes, JSON shape, headers). The novel logic (asn, ua, client-data, render, enrich, hits, uploads, migration, ratelimit) is given as complete code. An executor with the current file open has enough. Not a blocking gap, but flagged.

**3. Type consistency:** `recordHit` returns `{id, token}` (used in public.js redirect). `enrich` keys match `hits` columns and the `cols` map in `recordHit`. `parseUa` keys spread into enrich output and reused in `migrateV2`. `sanitizeClient`/`sanitizeEngagement` outputs stored directly as JSONB. Router export shape unified to `mount(app)` (+`mountCatchAll` for public) in Task 15 and back-annotated. `capture_mode` values consistent (redirect/beacon/gps) across schema, carriers, public, interstitialPage. `?r=` recipient token = `randomCode(12)`, matched by `RECIPIENT_TOKEN_RE` `{8,32}`. ✓

Fixed inline while reviewing: added `source_hit_id` to schema and `recordHit`; unified GPS endpoint to `/api/hits/:token/gps` in spec §3, public.js, gps-redirect.js, and Caddy matcher.
