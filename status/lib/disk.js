// Host disk usage without a Docker socket: the docker-compose.yml block for this service adds a
// read-only bind mount of the host root at /hostfs (see docker-compose.yml comment on the status
// service — named in the commit, per the brief's "nenn mir die Zeile" rule for anything beyond
// status/**). If that mount isn't present (e.g. a dev/test run of this container), the feature
// just reports unavailable instead of throwing, same pattern as the optional SMTP env vars.
const fs = require("fs");

const HOST_MOUNT = "/hostfs";

function diskUsage() {
  if (!fs.existsSync(HOST_MOUNT)) return null;
  try {
    const stats = fs.statfsSync(HOST_MOUNT);
    const totalBytes = stats.blocks * stats.bsize;
    const freeBytes = stats.bfree * stats.bsize;
    const usedBytes = totalBytes - freeBytes;
    return { totalBytes, freeBytes, usedBytes, usedPercent: totalBytes > 0 ? (usedBytes / totalBytes) * 100 : null };
  } catch {
    return null;
  }
}

module.exports = { diskUsage };
