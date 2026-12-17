// Shared by the staff dashboard (app.js) and the public file-request page (upload-request.js).
// Uploads one File in fixed-size chunks with resume-on-error: a network blip mid-file retries the
// same chunk (or resyncs to the server's real byte offset on a 409) instead of failing the whole
// upload, which matters once files are gigabytes and take minutes. Resume only survives within
// this page session — reloading the tab loses the in-memory File handle, same as most upload UIs
// without a persisted-file-handle API.
const CHUNK_SIZE = 8 * 1024 * 1024;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Texte für Netz- und Serverfehler: im Dashboard aus friendlyFetchError (shared/dialog.js), auf der
// öffentlichen Upload-Seite (lädt dialog.js nicht) ein eigener Satz mit Ausweg.
function friendlyUploadError(err, res, data) {
  if (typeof friendlyFetchError === "function") return friendlyFetchError(err, res, data);
  if (res) return (data && data.error) || `Der Server hat den Upload abgelehnt (${res.status}). Bitte in einer Minute erneut versuchen.`;
  return "Keine Verbindung zum Server. Bitte Verbindung prüfen und erneut versuchen.";
}

async function readError(res) {
  let data = {};
  try {
    data = await res.json();
  } catch (e) {
    data = {};
  }
  return friendlyUploadError(null, res, data);
}

// opts: { initUrl, extraInit, chunkUrl(uploadId), completeUrl(uploadId), extraComplete,
//         onProgress({loaded,total,bytesPerSec}), signal }
async function uploadFileChunked(file, opts) {
  let initRes;
  try {
    initRes = await fetch(opts.initUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size, mime: file.type || "application/octet-stream", ...(opts.extraInit || {}) }),
      signal: opts.signal,
    });
  } catch (e) {
    throw new Error(friendlyUploadError(e));
  }
  if (!initRes.ok) throw new Error(await readError(initRes));
  const { uploadId } = await initRes.json();

  let offset = 0;
  const startedAt = Date.now();
  while (offset < file.size) {
    if (opts.signal && opts.signal.aborted) throw new Error("Abgebrochen.");
    const blob = file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size));
    let attempt = 0;
    let advanced = false;
    while (!advanced) {
      try {
        const res = await fetch(`${opts.chunkUrl(uploadId)}`, {
          method: "PUT",
          headers: { "X-Chunk-Offset": String(offset), "Content-Type": "application/octet-stream" },
          body: blob,
          signal: opts.signal,
        });
        if (res.status === 409) {
          const body = await res.json().catch(() => ({}));
          if (typeof body.receivedBytes === "number") offset = body.receivedBytes;
          advanced = true; // resynced; outer loop re-slices from the corrected offset
          break;
        }
        if (!res.ok) throw new Error(await readError(res));
        const body = await res.json();
        offset = body.receivedBytes;
        advanced = true;
      } catch (e) {
        if (opts.signal && opts.signal.aborted) throw new Error("Abgebrochen.");
        attempt++;
        if (attempt > 6) throw e instanceof Error && e.name !== "TypeError" ? e : new Error(friendlyUploadError(e));
        await sleep(Math.min(800 * attempt, 6000));
      }
    }
    const elapsedMs = Date.now() - startedAt;
    if (opts.onProgress) opts.onProgress({ loaded: offset, total: file.size, bytesPerSec: elapsedMs > 0 ? (offset / elapsedMs) * 1000 : 0 });
  }

  let completeRes;
  try {
    completeRes = await fetch(opts.completeUrl(uploadId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts.extraComplete || {}),
      signal: opts.signal,
    });
  } catch (e) {
    throw new Error(friendlyUploadError(e));
  }
  if (!completeRes.ok) throw new Error(await readError(completeRes));
  return completeRes.json();
}

function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || !isFinite(bytesPerSec)) return "";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  let v = bytesPerSec;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

function formatEta(loaded, total, bytesPerSec) {
  if (!bytesPerSec || !isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  const remaining = (total - loaded) / bytesPerSec;
  if (remaining < 1) return "";
  if (remaining < 60) return `noch ${Math.ceil(remaining)} Sek.`;
  return `noch ${Math.ceil(remaining / 60)} Min.`;
}
