// Persistence layer. No Postgres for this app — metadata lives as JSON in the existing
// share_files volume (DATA_DIR/index.json), written atomically (tmp file + rename) exactly like
// the original single-file-share implementation. createStore(dataDir) is a factory so tests can
// point it at a throwaway directory instead of the real /data/shares mount.
const fs = require("fs");
const path = require("path");

const SCHEMA_VERSION = 2;

function createStore(dataDir) {
  const FILES_DIR = path.join(dataDir, "files");
  const TMP_DIR = path.join(dataDir, "tmp");
  const BRANDING_DIR = path.join(dataDir, "branding");
  const INDEX_PATH = path.join(dataDir, "index.json");
  fs.mkdirSync(FILES_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(BRANDING_DIR, { recursive: true });

  // v1 index.json was a flat array of single-file shares (token/filename/storedName/... at the
  // top level). Wrap each one as a one-file "send" share under the new { version, shares } shape
  // the first time this store touches the file — existing links must keep working unchanged.
  function migrate(raw) {
    if (Array.isArray(raw)) {
      return {
        version: SCHEMA_VERSION,
        shares: raw.map((it) => ({
          id: it.id,
          kind: "send",
          token: it.token,
          title: it.filename,
          message: "",
          createdBy: it.createdBy,
          createdByEmail: "",
          createdAt: it.uploadedAt,
          expiresAt: it.expiresAt,
          maxDownloads: it.deleteAfterDownload ? 1 : null,
          downloadCount: it.downloadCount || 0,
          lastDownloadAt: null,
          disabled: false,
          passwordAttempts: it.passwordAttempts || 0,
          ...(it.passwordHash ? { passwordHash: it.passwordHash, passwordSalt: it.passwordSalt } : {}),
          notifyOnDownload: false,
          notifyOnUpload: false,
          brandingLogo: null,
          maxFiles: null,
          maxTotalSize: null,
          deletedAt: null,
          files: [
            {
              id: it.id,
              filename: it.filename,
              storedName: it.storedName,
              size: it.size,
              mime: it.mime,
              uploadedAt: it.uploadedAt,
              uploaderName: null,
              downloadCount: it.downloadCount || 0,
              lastDownloadAt: null,
              seenAt: Date.now(),
            },
          ],
        })),
      };
    }
    if (raw && raw.version === SCHEMA_VERSION) return raw;
    return { version: SCHEMA_VERSION, shares: [] };
  }

  function loadIndex() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
    } catch (e) {
      raw = { version: SCHEMA_VERSION, shares: [] };
    }
    return migrate(raw).shares;
  }

  function saveIndex(shares) {
    const tmp = INDEX_PATH + ".tmp-" + process.pid + "-" + Date.now();
    fs.writeFileSync(tmp, JSON.stringify({ version: SCHEMA_VERSION, shares }));
    fs.renameSync(tmp, INDEX_PATH);
  }

  return { FILES_DIR, TMP_DIR, BRANDING_DIR, INDEX_PATH, loadIndex, saveIndex };
}

module.exports = { createStore, SCHEMA_VERSION };
