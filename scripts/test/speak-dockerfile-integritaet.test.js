// Audit D3 (Nachprüfung 2026-12-02): Piper und die Stimmen wurden ohne Integritätsprüfung geladen
// (`curl -L` ohne -f, Stimmen von "resolve/main"). Jede heruntergeladene Datei muss jetzt gegen eine
// festgelegte SHA-256-Summe geprüft werden, die Stimmen kommen aus einem festen Commit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Liegt hier und nicht in speak/test: das Dockerfile steht in .dockerignore und ist im Test-Container nicht da.
const src = fs.readFileSync(path.join(__dirname, "..", "..", "speak", "Dockerfile"), "utf8").replace(/\\\n/g, " ");

test("jeder curl-Download im speak-Dockerfile ist mit -f und sha256sum -c abgesichert", () => {
  const downloads = [...src.matchAll(/curl\s+(-\S+)\s+-o\s+(\S+)/g)];
  assert.ok(downloads.length >= 5, "Piper + 4 Stimmdateien");
  for (const [, flags, out] of downloads) {
    assert.match(flags, /f/, `curl für ${out} ohne -f`);
    const re = new RegExp(`echo "(\\$PIPER_SHA256|[0-9a-f]{64})  ${out.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" \\| sha256sum -c -`);
    assert.match(src, re, `keine Prüfsumme für ${out}`);
  }
  assert.match(src, /ARG PIPER_SHA256=[0-9a-f]{64}\n/);
});

test("Stimmen kommen aus einem festen Commit, nicht aus main", () => {
  assert.doesNotMatch(src, /resolve\/main\//);
  assert.match(src, /piper-voices\/resolve\/[0-9a-f]{40}\//);
});
