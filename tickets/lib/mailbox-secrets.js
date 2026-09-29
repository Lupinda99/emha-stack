// Zugangsdaten der Eingangs-Postfächer (IMAP-/SMTP-Passwort) liegen nur verschlüsselt in der
// Datenbank: AES-256-GCM, Schlüssel per HKDF aus TICKETS_MAILBOX_KEY. Es gibt bewusst keinen
// Ersatzschlüssel: ohne ihn lassen sich keine Passwörter speichern, damit nie welche unter einem
// Schlüssel landen, der später wechselt. Der Feldname geht als zusätzlich
// authentifizierte Angabe (AAD) mit ein — ein Wert lässt sich nicht in ein anderes Feld kopieren.
// Ein Wert, der sich nicht öffnen lässt (Schlüssel gewechselt, Datenbank verändert), gilt als
// „nicht gesetzt" (null) und wirft nie: das Postfach meldet dann „Passwort fehlt", statt den Dienst
// zu stören. Klartext verlässt diese Datei nur in Richtung IMAP-/SMTP-Client.
const crypto = require("crypto");

const PREFIX = "v1:";

function keyMaterial() {
  return process.env.TICKETS_MAILBOX_KEY || "";
}

function ready() {
  return !!keyMaterial();
}

function key() {
  const material = keyMaterial();
  if (!material) throw new Error("kein-schluessel");
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(material), Buffer.from("tickets-mailbox-v1"), Buffer.from("aes-256-gcm"), 32));
}

function seal(plain, field) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(String(field)));
  const ct = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

function open(enc, field) {
  if (!enc || typeof enc !== "string" || !enc.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(enc.slice(PREFIX.length), "base64");
    if (raw.length < 29) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(String(field)));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

module.exports = { seal, open, ready };
