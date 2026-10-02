// Parses the JSON export produced by public/export-windows-server.ps1 (run by the technician on
// the target Windows server) into a general_devices-shaped server row, a network_overview-shaped
// partial update, and lists of it_users-shaped users and general_devices-shaped computers/PCs the
// script found. Unlike import-scan.js/bulk-import.js this format is entirely our own (we ship the
// export script), so there's no header-guessing needed — just defensive handling of a hand-run
// script that may be an old version, or edited, or produce slightly different shapes across
// Windows versions.
const { importDate } = require("./lib/import-date");

function s(v) {
  return String(v ?? "").trim();
}

// Whole days since an ISO timestamp, or null when there is none. Used for the "Karteileichen"
// handling: an AD full of accounts and computer objects nobody ever deleted is the normal case, and
// importing 40 dead PCs as documentation is worse than importing none.
function daysSince(iso) {
  const t = Date.parse(s(iso));
  if (!Number.isFinite(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

// Windows writes DHCP client IDs as raw hex ("001A2B3C4D5E") or dash-separated; doku stores MACs
// colon-separated uppercase, which is also what the network-scan and RMM parsers produce — they
// have to match exactly, since the MAC is the merge key across sources.
function normalizeMac(raw) {
  const hex = s(raw).replace(/[^0-9a-fA-F]/g, "");
  if (hex.length !== 12) return "";
  return (hex.toUpperCase().match(/.{2}/g) || []).join(":");
}

// Windows PowerShell 5.1's `Out-File -Encoding utf8` (the version that ships on Server 2016/2019,
// as opposed to PowerShell 7's `utf8` which is BOM-less) always writes a UTF-8 byte-order-mark —
// JSON.parse chokes on that leading character ("Unexpected token") even though the rest of the
// text is perfectly valid JSON. The script itself now writes BOM-less UTF-8, but this stays as a
// defensive second layer for files produced by an older copy of the script (hit on the very first
// real-world export, from a Server 2016 DC still running the pre-fix version).
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// Identitätsfelder (ab scriptVersion 3, erzeugt vom EMHA Collector — siehe agent/Emha.Collector).
// Ältere Exporte kennen sie nicht; dann bleiben die Felder leer und alles verhält sich wie vorher.
// Die Namen wechseln hier bewusst von camelCase (JSON) auf snake_case (Datenbankspalten), damit
// device-match.js sie ohne weitere Übersetzung gegen den Bestand halten kann.
function identityOf(raw) {
  return {
    machine_guid: s(raw.machineGuid),
    smbios_uuid: s(raw.smbiosUuid),
    serial: s(raw.serialNumber),
    ad_object_guid: s(raw.adObjectGuid),
  };
}

function parseWindowsExport(buf) {
  let data;
  try {
    data = JSON.parse(stripBom(buf.toString("utf8")));
  } catch (err) {
    throw new Error(
      "Keine gültige JSON-Datei. Bitte export-windows-server.ps1 auf dem Server ausführen und die dabei erzeugte .json-Datei hochladen."
    );
  }

  const rawServer = data.server && typeof data.server === "object" ? data.server : {};
  const ipAddresses = Array.isArray(rawServer.ipAddresses)
    ? rawServer.ipAddresses.filter(Boolean)
    : rawServer.ipAddress
    ? [rawServer.ipAddress]
    : [];
  // Kept deliberately short and static — just enough to identify the physical hardware. The
  // domain is already shown once on the Netzwerk-Übersicht tab (repeating it per device just adds
  // clutter), and nothing here should be a value that changes on its own between visits.
  // Roles (v2) are the one addition here that isn't static hardware: they say what the machine
  // actually does ("Active Directory-Domänendienste · Hyper-V"), which is exactly what someone
  // opening the documentation wants to know about a server — and they only change when the server
  // is rebuilt, so they don't churn between imports the way live values would.
  const roles = Array.isArray(rawServer.roles) ? rawServer.roles.map(s).filter(Boolean) : [];
  const remarks = [
    [rawServer.manufacturer, rawServer.model].map(s).filter(Boolean).join(" "),
    rawServer.serialNumber ? `SN: ${s(rawServer.serialNumber)}` : "",
    roles.length > 0 ? `Rollen: ${roles.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const serverMacs = (Array.isArray(rawServer.macAddresses) ? rawServer.macAddresses : []).map(normalizeMac).filter(Boolean);
  const server = {
    name: s(rawServer.hostname),
    ip_adresse: s(ipAddresses[0]),
    mac_adresse: serverMacs[0] || "",
    macList: serverMacs,
    os: s(rawServer.os),
    // Bis scriptVersion 2 lief der Export ausschließlich auf Servern, deshalb war der Typ fest
    // verdrahtet. Der Collector (ab v3) läuft auch auf Arbeitsplätzen und sagt selbst, was er ist —
    // ohne diesen Fallback landet jedes Notebook als "Server" in der Dokumentation.
    geraetetyp: s(rawServer.deviceType) || "Server",
    bemerkungen: remarks,
    // Hardwarealter (Migration 073): vom Collector nur, wenn er ein Beschaffungsdatum kennt.
    anschaffungsdatum: importDate(rawServer.purchaseDate || rawServer.anschaffungsdatum),
    ...identityOf(rawServer),
  };
  if (!server.name) {
    throw new Error("Export enthält keinen Servernamen (server.hostname) — Skript-Version prüfen.");
  }

  // Everything here already exists as a dedicated field on doku's Netzwerk-Übersicht — the export
  // just saves re-typing what the server itself already knows. Only ever offered to the admin as
  // an editable suggestion (see server.js's partial-upsert), never silently overwriting anything.
  const rawNetwork = data.network && typeof data.network === "object" ? data.network : {};
  const network = {
    domaene: s(rawServer.domain),
    dns: s(rawNetwork.dns),
    gateway: s(rawNetwork.gateway),
    ip_adressbereich: s(rawNetwork.ipRangeHint),
    dhcp_bereich: s(rawNetwork.dhcpRange),
    // Both best-effort: publicIp is a live lookup the script makes (see export-windows-server.ps1),
    // domainAdmin only ever populated when the script ran with the AD module available and found a
    // "Domain Admins" member — either can legitimately be empty, handled the same as every other
    // blank field here (upsertNetworkOverviewPartial in server.js never overwrites an already-set
    // value with a blank one).
    oeffentliche_ip: s(rawNetwork.publicIp),
    domaenen_admin: s(rawNetwork.domainAdmin),
  };

  const rawUsers = Array.isArray(data.users) ? data.users : [];
  const seenUsers = new Set();
  const users = [];
  for (const u of rawUsers) {
    if (!u || typeof u !== "object") continue;
    const benutzer = s(u.username || u.samAccountName);
    if (!benutzer) continue;
    const key = benutzer.toLowerCase();
    if (seenUsers.has(key)) continue;
    seenUsers.add(key);
    const enabled = u.enabled !== false;
    const inactiveDays = daysSince(u.lastLogon);
    const sonstigesParts = [
      u.displayName && u.displayName !== benutzer ? s(u.displayName) : "",
      s(u.title),
      s(u.department),
      enabled ? "" : "deaktiviert",
      u.isAdmin ? "Administrator" : "",
    ].filter(Boolean);
    users.push({
      benutzer,
      email: s(u.email),
      sonstiges: sonstigesParts.join(" · "),
      // Not written into any field — only used by the review screen to pre-uncheck accounts that
      // look abandoned, and to say why ("seit 412 Tagen nicht angemeldet").
      inactiveDays,
      disabled: !enabled,
    });
  }

  // Only populated when the export ran on a domain controller with the AD module (Get-ADComputer)
  // — a pure workgroup network has no such inventory to read, and needs the existing
  // network-scan (Advanced IP Scanner) importer instead, which finds non-domain PCs by IP scan.
  const rawComputers = Array.isArray(data.computers) ? data.computers : [];
  const seenComputers = new Set();
  const computers = [];
  for (const c of rawComputers) {
    if (!c || typeof c !== "object") continue;
    const name = s(c.name || c.hostname);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seenComputers.has(key)) continue;
    seenComputers.add(key);
    const enabled = c.enabled !== false;
    const bemerkungenParts = [s(c.description), enabled ? "" : "deaktiviert"].filter(Boolean);
    const os = s(c.os);
    // AD's Get-ADComputer inventory has no explicit "workstation vs. server" flag, so this is
    // inferred from the OS string — good enough to catch a domain-joined member server (physical
    // or VM alike) that would otherwise land in the review screen mislabeled "PC".
    computers.push({
      name,
      ip_adresse: s(c.ipAddress),
      os,
      geraetetyp: /server/i.test(os) ? "Server" : "PC",
      bemerkungen: bemerkungenParts.join(" · "),
      inactiveDays: daysSince(c.lastLogon),
      disabled: !enabled,
      ...identityOf(c),
    });
  }

  // --- v2-Quellen: Geräte, die im AD gar nicht stehen ---------------------------------------
  // All four are shaped exactly like the `computers` list above, so mergeDeviceSources can treat
  // them as just more sources (see the priority order in server.js's combined-import route).

  // Hyper-V VMs. `hostName` is carried along so the commit step can link every imported VM to the
  // host it runs on via device_relations ("hostet") — the reason VMs are documented as their own
  // devices at all rather than a line in the host's remarks.
  const vms = [];
  for (const v of Array.isArray(data.vms) ? data.vms : []) {
    if (!v || typeof v !== "object") continue;
    const name = s(v.name);
    if (!name) continue;
    const macs = (Array.isArray(v.macAddresses) ? v.macAddresses : []).map(normalizeMac).filter(Boolean);
    const ips = (Array.isArray(v.ipAddresses) ? v.ipAddresses : []).map(s).filter(Boolean);
    const specs = [
      v.cpuCount ? `${v.cpuCount} vCPU` : "",
      v.memoryGB ? `${v.memoryGB} GB RAM` : "",
      s(v.state) && s(v.state).toLowerCase() !== "running" ? `Status: ${s(v.state)}` : "",
      s(v.notes),
    ].filter(Boolean);
    vms.push({
      name,
      ip_adresse: ips[0] || "",
      mac_adresse: macs[0] || "",
      macList: macs,
      os: "",
      // Left as "VM" rather than "Server": Hyper-V knows nothing about the guest OS, and when the
      // same machine also exists as an AD computer object, that source (which does know the OS)
      // comes first in the merge and its type wins anyway.
      geraetetyp: "VM",
      bemerkungen: [`VM auf ${server.name}`, ...specs].join(" · "),
      hostName: server.name,
      isVm: true,
      // Die BIOS-GUID der VM ist dieselbe UUID, die der Collector INNERHALB des Gastes als
      // smbios_uuid liest. Dadurch erkennen Host-Sicht und Gast-Sicht desselben Systems einander,
      // statt zwei Geräte zu erzeugen.
      ...identityOf(v),
    });
  }

  // Netzwerkdrucker vom Printserver.
  const printers = [];
  for (const p of Array.isArray(data.printers) ? data.printers : []) {
    if (!p || typeof p !== "object") continue;
    const name = s(p.name);
    const ip = s(p.ipAddress);
    if (!name || !ip) continue;
    printers.push({
      name,
      ip_adresse: ip,
      mac_adresse: "",
      os: "",
      geraetetyp: "Drucker",
      standort: s(p.location),
      bemerkungen: [s(p.driverName), p.shared ? "freigegeben" : ""].filter(Boolean).join(" · "),
    });
  }

  // DHCP-Reservierungen: Name + IP + MAC für genau die Geräte (Drucker, NAS, Kassen), die weder im
  // AD stehen noch im Netzwerk-Scan mit brauchbarem Namen auftauchen. `staticLease` matters: their
  // IPs sit inside the DHCP range by definition, and the import's DHCP-noise filter would otherwise
  // throw away the most reliable records in the whole export.
  const dhcpReservations = [];
  for (const r of Array.isArray(data.dhcpReservations) ? data.dhcpReservations : []) {
    if (!r || typeof r !== "object") continue;
    const mac = normalizeMac(r.macAddress);
    const name = s(r.name) || (mac ? `Reservierung ${mac}` : "");
    const ip = s(r.ipAddress);
    if (!name || !ip) continue;
    dhcpReservations.push({
      name,
      ip_adresse: ip,
      mac_adresse: mac,
      macList: mac ? [mac] : [],
      os: "",
      geraetetyp: "",
      bemerkungen: ["DHCP-Reservierung", s(r.description)].filter(Boolean).join(" · "),
      staticLease: true,
    });
  }

  // DNS-A-Einträge: die schwächste Quelle (ein Eintrag beweist nur, dass der Name mal vergeben
  // wurde), deshalb ganz am Ende der Merge-Reihenfolge — füllt nur Lücken, überschreibt nichts.
  const dnsRecords = [];
  const serverIpSet = new Set(ipAddresses.map(s));
  for (const rec of Array.isArray(data.dnsRecords) ? data.dnsRecords : []) {
    if (!rec || typeof rec !== "object") continue;
    const name = s(rec.name);
    const ip = s(rec.ipAddress);
    if (!name || !ip) continue;
    // The DC's own A record (and any second record pointing at it) is the server itself, which is
    // already handled as the `server` entry — importing it again as a nameless extra device is noise.
    if (serverIpSet.has(ip) || name.toLowerCase() === server.name.toLowerCase()) continue;
    dnsRecords.push({
      name,
      ip_adresse: ip,
      mac_adresse: "",
      os: "",
      geraetetyp: "",
      bemerkungen: "laut DNS-Eintrag",
    });
  }

  return {
    scriptVersion: Number(data.scriptVersion) || 1,
    server,
    network,
    users,
    computers,
    vms,
    printers,
    dhcpReservations,
    dnsRecords,
  };
}

function normName(v) {
  return String(v || "")
    .toLowerCase()
    // Umlaute transliterieren, bevor alles Nicht-Alphanumerische wegfällt: ohne das wird aus "Büro"
    // ein "bro" und aus "Buero" ein "buero" — zwei Schreibweisen desselben Geräts, die dann NICHT
    // als dasselbe erkannt werden. In deutschen Netzen ist genau das der Normalfall (der Printserver
    // schreibt "Kyocera Büro", die DHCP-Reservierung "Kyocera-Buero").
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]/g, "");
}

// Merges general_devices-shaped candidate lists from multiple import sources (Windows AD
// computers, an Advanced-IP-Scanner network scan, an RMM export) into one deduplicated list for
// the combined-import review screen — the same physical PC often shows up in more than one
// source (a domain-joined laptop is both an AD computer object AND something a network scan
// pings), and showing it three times with three different guesses at its IP would be worse than
// no merge at all. Two candidates are the same device if they share a MAC address (the only
// reliable identity key across sources — see import-scan.js's own diffAgainstExisting for the
// same reasoning) or, failing that, have the same normalized name. Later sources fill in blanks
// left by earlier ones rather than overwriting anything already present, and every contributing
// source's Bemerkungen text is kept (deduplicated) rather than the later one winning outright.
// Absichtlich hier dupliziert statt aus device-match.js importiert: dieses Modul ist der Parser für
// EIN Exportformat und soll nicht vom Abgleichmodul abhängen. Die Liste ist vier Zeilen lang und
// ändert sich praktisch nie; ein Test in device-match.test.js hält beide Seiten zusammen.
const IDENTITY_MERGE_FIELDS = ["machine_guid", "smbios_uuid", "serial", "ad_object_guid"];

function mergeDeviceSources(sourceLists) {
  const merged = [];
  function findMatch(cand) {
    const cmac = (cand.mac_adresse || "").toUpperCase();
    const cnorm = normName(cand.name);
    const cip = String(cand.ip_adresse || "").trim();
    for (const m of merged) {
      // Identität zuerst, aus demselben Grund wie in device-match.js: sie schlägt jedes andere
      // Signal. Relevant vor allem für den Fall Hyper-V-Host meldet eine VM + dieselbe VM steht als
      // AD-Computerobjekt — beide kennen die SMBIOS-UUID, sonst nichts Gemeinsames.
      for (const field of IDENTITY_MERGE_FIELDS) {
        const v = String(cand[field] || "").trim().toUpperCase();
        if (v && String(m[field] || "").trim().toUpperCase() === v) return m;
      }
      if (cmac && m.macList.includes(cmac)) return m;
      if (cnorm && normName(m.name) === cnorm) return m;
      // Gleiche IP innerhalb EINES Import-Laufs: anders als beim Abgleich gegen den Bestand (siehe
      // device-match.js, wo eine IP nur ein Verdacht ist) ist das hier belastbar — alle Quellen
      // beschreiben denselben Moment, und zwei Geräte können nicht gleichzeitig dieselbe Adresse
      // haben. Genau so finden Printserver-Eintrag und DHCP-Reservierung desselben Druckers
      // zusammen, obwohl beide ihn anders nennen. "DHCP" ist der Platzhalter für eine dynamische
      // Adresse und identifiziert gar nichts.
      if (cip && cip !== "DHCP" && String(m.ip_adresse || "").trim() === cip) return m;
    }
    return null;
  }
  // Every MAC a candidate brought along (a VM or a server can have several NICs) — matching on any
  // one of them is what makes "same device, two sources" reliable.
  function macsOf(item) {
    const list = Array.isArray(item.macList) ? item.macList : item.mac_adresse ? [item.mac_adresse] : [];
    return list.map((m) => String(m).toUpperCase()).filter(Boolean);
  }
  for (const { label, items } of sourceLists) {
    for (const item of items) {
      if (!item.name) continue;
      const match = findMatch(item);
      if (!match) {
        merged.push({
          name: item.name,
          ip_adresse: item.ip_adresse || "",
          mac_adresse: item.mac_adresse || macsOf(item)[0] || "",
          macList: macsOf(item),
          os: item.os || "",
          geraetetyp: item.geraetetyp || "",
          standort: item.standort || "",
          bemerkungen: item.bemerkungen || "",
          anschaffungsdatum: item.anschaffungsdatum || "",
          lastLogonUser: item.lastLogonUser || "",
          // v2 extras — carried through the merge so the review screen and the commit step can use
          // them: a VM knows which host to link itself to, a DHCP reservation must survive the
          // DHCP-range noise filter, and an inactive AD object starts out unchecked.
          hostName: item.hostName || "",
          isVm: !!item.isVm,
          staticLease: !!item.staticLease,
          inactiveDays: item.inactiveDays ?? null,
          disabled: !!item.disabled,
          machine_guid: item.machine_guid || "",
          smbios_uuid: item.smbios_uuid || "",
          serial: item.serial || "",
          ad_object_guid: item.ad_object_guid || "",
          sources: [label],
        });
        continue;
      }
      match.ip_adresse = match.ip_adresse || item.ip_adresse || "";
      for (const mac of macsOf(item)) {
        if (!match.macList.includes(mac)) match.macList.push(mac);
      }
      match.mac_adresse = match.mac_adresse || match.macList[0] || "";
      match.os = match.os || item.os || "";
      match.geraetetyp = match.geraetetyp || item.geraetetyp || "";
      match.standort = match.standort || item.standort || "";
      match.lastLogonUser = match.lastLogonUser || item.lastLogonUser || "";
      match.anschaffungsdatum = match.anschaffungsdatum || item.anschaffungsdatum || "";
      match.hostName = match.hostName || item.hostName || "";
      match.isVm = match.isVm || !!item.isVm;
      // Identität nur ergänzen, nie ersetzen: die erste Quelle, die sie kennt, hat sie direkt vom
      // System gelesen. Eine spätere Quelle, die denselben Wert anders schreibt, brächte nur Rauschen.
      for (const field of IDENTITY_MERGE_FIELDS) {
        match[field] = match[field] || item[field] || "";
      }
      // A device that is a DHCP reservation in ANY source has a static address — one source saying
      // so is enough to keep it out of the dynamic-lease filter.
      match.staticLease = match.staticLease || !!item.staticLease;
      // The most recent activity wins: an AD computer object untouched for a year that the network
      // scan just answered on is not a Karteileiche.
      if (item.inactiveDays !== undefined && item.inactiveDays !== null) {
        match.inactiveDays = match.inactiveDays === null ? item.inactiveDays : Math.min(match.inactiveDays, item.inactiveDays);
      }
      if (item.bemerkungen && !match.bemerkungen.includes(item.bemerkungen)) {
        match.bemerkungen = [match.bemerkungen, item.bemerkungen].filter(Boolean).join(" · ");
      }
      if (!match.sources.includes(label)) match.sources.push(label);
    }
  }
  return merged;
}

module.exports = { parseWindowsExport, mergeDeviceSources };
