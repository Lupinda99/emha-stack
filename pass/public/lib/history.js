// Optionaler, lokal verschlüsselter Verlauf der letzten erzeugten Werte. Bewusste Kurskorrektur
// gegenüber der ursprünglichen Entscheidung "kein Verlauf" dieses Werkzeugs: der Nutzer hat ihn
// hier ausdrücklich angefragt, deshalb jetzt mit Leitplanken statt ganz ohne — standardmäßig AUS
// (opt-in), auf 20 Einträge begrenzt, jederzeit löschbar, und die Werte liegen nie im Klartext im
// localStorage. Das ist KEIN Schutz gegen eine Seite, die bereits eigenen JavaScript-Code im
// selben Origin ausführt (die könnte den Wert schon vor der Verschlüsselung mitlesen) — es schützt
// nur davor, dass ein Blick ins DevTools-"Application"-Tab, ein Backup-Tool oder ein
// Browser-Sync-Snapshot den Klartext direkt sieht.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassHistory = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ENABLED_KEY = "pass_history_enabled";
  const KEY_KEY = "pass_history_key";
  const LIST_KEY = "pass_history_list";
  const OWNER_KEY = "pass_history_owner";
  const MAX_ENTRIES = 20;

  function toB64(buf) {
    return btoa(String.fromCharCode(...new Uint8Array(buf)));
  }
  function fromB64(str) {
    return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  }

  function isEnabled(store) {
    return (store || localStorage).getItem(ENABLED_KEY) === "true";
  }
  function setEnabled(store, on) {
    const s = store || localStorage;
    s.setItem(ENABLED_KEY, on ? "true" : "false");
    if (!on) clearAll(s);
  }

  async function getOrCreateKey(store) {
    const s = store || localStorage;
    let raw = s.getItem(KEY_KEY);
    if (!raw) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      raw = toB64(bytes);
      s.setItem(KEY_KEY, raw);
    }
    return crypto.subtle.importKey("raw", fromB64(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  function loadList(store) {
    try {
      const raw = JSON.parse((store || localStorage).getItem(LIST_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }
  function saveList(store, list) {
    (store || localStorage).setItem(LIST_KEY, JSON.stringify(list));
  }

  async function recordEntry(store, entry) {
    const s = store || localStorage;
    if (!isEnabled(s)) return;
    const key = await getOrCreateKey(s);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(entry.value);
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    const list = loadList(s);
    list.unshift({
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      ts: Date.now(),
      mode: entry.mode,
      length: entry.value.length,
      entropyBits: entry.entropyBits,
      iv: toB64(iv),
      ciphertext: toB64(ciphertext),
    });
    saveList(s, list.slice(0, MAX_ENTRIES));
  }

  async function decryptEntry(store, id) {
    const s = store || localStorage;
    const entry = loadList(s).find((e) => e.id === id);
    if (!entry) return null;
    const key = await getOrCreateKey(s);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(entry.iv) }, key, fromB64(entry.ciphertext));
    return new TextDecoder().decode(plain);
  }

  function removeEntry(store, id) {
    const s = store || localStorage;
    saveList(s, loadList(s).filter((e) => e.id !== id));
  }

  function clearAll(store) {
    const s = store || localStorage;
    s.removeItem(LIST_KEY);
    s.removeItem(KEY_KEY);
  }

  // Audit E8 (2026-12-02): der Verlauf gehört dem Konto, das ihn angelegt hat (Authentik-uid aus
  // /api/me), nicht dem Browserprofil. Meldet sich auf demselben Gerät jemand anderes an, werden
  // Verlauf, Schlüssel und Schalter vorher gelöscht. Ein Verlauf von vor dieser Bindung geht an das
  // erste angemeldete Konto über. Ohne uid (Antwort fehlt): nichts ändern. Rückgabe: true = gelöscht.
  function bindOwner(store, uid) {
    const s = store || localStorage;
    const owner = String(uid || "");
    if (!owner) return false;
    const previous = s.getItem(OWNER_KEY);
    if (previous && previous !== owner) {
      clearAll(s);
      s.setItem(ENABLED_KEY, "false");
      s.setItem(OWNER_KEY, owner);
      return true;
    }
    if (!previous) s.setItem(OWNER_KEY, owner);
    return false;
  }

  return { isEnabled, setEnabled, recordEntry, decryptEntry, removeEntry, clearAll, loadList, bindOwner, MAX_ENTRIES };
});
