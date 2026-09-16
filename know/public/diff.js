// Wort-Diff für die Versionshistorie (Verlauf-Tab am Eintrag). Der Vergleich passiert rein im
// Browser -- er hat beide Zustände (historische Version + aktueller Eintrag) schon geladen, ein
// eigener Server-Roundtrip dafür wäre unnötig. Trotzdem als eigenständiges Modul statt direkt in
// app.js, damit die Logik unabhängig vom DOM mit node --test abgedeckt werden kann (siehe
// test/diff.test.js) -- server.js benutzt diese Datei zur Laufzeit nicht, nur der Test lädt sie
// per require, der Browser per <script src="/diff.js">.
function tokenizeWords(text) {
  return String(text || "").split(/(\s+)/).filter((t) => t !== "");
}

// Klassischer LCS-Wortdiff (O(n*m), für Eintragstexte in KB-Größenordnung unproblematisch).
function diffWords(oldText, newText) {
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ type: "equal", value: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: "removed", value: a[i] });
      i++;
    } else {
      raw.push({ type: "added", value: b[j] });
      j++;
    }
  }
  while (i < n) {
    raw.push({ type: "removed", value: a[i] });
    i++;
  }
  while (j < m) {
    raw.push({ type: "added", value: b[j] });
    j++;
  }
  const merged = [];
  for (const tok of raw) {
    const last = merged[merged.length - 1];
    if (last && last.type === tok.type) last.value += tok.value;
    else merged.push({ type: tok.type, value: tok.value });
  }
  return merged;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { tokenizeWords, diffWords };
}
