// Mint eines einmal gültigen, UNGEBUNDENEN Anmelde-Tokens (browser_hash/code_hash bleiben NULL --
// dieselbe Form, die redeem.js#preview/#consume schon immer unterstützt, siehe browserMatches():
// eine Zeile ohne browser_hash gilt in jedem Browser). Ausgelagert aus server.js, damit "Einladung
// senden" (POST /api/internal/contacts/:id/invite-link) UND seed-demo.js (Vorführung ohne echte
// Mail) exakt denselben Schreibweg benutzen, keine zweite Kopie der INSERT-Logik.
//
// Entwertet zuerst alle noch offenen Token dieses Kontakts -- "nur der jüngste gilt", dieselbe
// Regel wie login-flow.js#requestLogin.
"use strict";
const { randomToken, sha256Hex } = require("./tokens");
const { TOKEN_TTL_MS } = require("./login-flow");

function mintInviteToken(db, { contactId, customerId, emailHash }, now = Date.now()) {
  db.prepare("UPDATE login_tokens SET used_at = ? WHERE contact_id = ? AND used_at IS NULL").run(now, contactId);
  const token = randomToken();
  db.prepare(
    `INSERT INTO login_tokens (hash, contact_id, customer_id, email_hash, created_at, expires_at, used_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`
  ).run(sha256Hex(token), contactId, customerId, emailHash, now, now + TOKEN_TTL_MS);
  return { token, expiresAt: now + TOKEN_TTL_MS };
}

module.exports = { mintInviteToken };
