const test = require("node:test");
const assert = require("node:assert/strict");
const { childEnv, looksLikeMediaPlaylist } = require("../lib");

test("childEnv drops secrets but keeps PATH and explicit extras", () => {
  const before = { ...process.env };
  process.env.INTERNAL_SECRET = "geheim";
  process.env.ELEVENLABS_API_KEY = "k";
  process.env.SOME_TOKEN = "t";
  try {
    const env = childEnv({ CONVERT_PASS: "pw" });
    assert.equal(env.INTERNAL_SECRET, undefined);
    assert.equal(env.ELEVENLABS_API_KEY, undefined);
    assert.equal(env.SOME_TOKEN, undefined);
    assert.equal(env.CONVERT_PASS, "pw");
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH");
    if (pathKey) assert.equal(env[pathKey], process.env[pathKey]);
  } finally {
    for (const k of ["INTERNAL_SECRET", "ELEVENLABS_API_KEY", "SOME_TOKEN"]) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
});

test("playlists and concat lists are recognized, media files are not", () => {
  assert.equal(looksLikeMediaPlaylist(Buffer.from("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n")), true);
  assert.equal(looksLikeMediaPlaylist(Buffer.from("﻿  #extm3u\n")), true);
  assert.equal(looksLikeMediaPlaylist(Buffer.from("ffconcat version 1.0\nfile /etc/passwd\n")), true);
  assert.equal(looksLikeMediaPlaylist(Buffer.from('<?xml version="1.0"?><MPD>')), true);
  assert.equal(looksLikeMediaPlaylist(Buffer.from("ID3\u0004\u0000\u0000")), false);
  assert.equal(looksLikeMediaPlaylist(Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70])), false);
  assert.equal(looksLikeMediaPlaylist(Buffer.from("RIFF$\u0000\u0000\u0000WAVE")), false);
});
