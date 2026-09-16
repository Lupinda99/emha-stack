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
     RETURNING id`,
    [id, ip || null]
  );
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
