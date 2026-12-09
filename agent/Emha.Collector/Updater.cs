using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.ServiceProcess;
using System.Text;
using System.Text.Json;

namespace Emha.Collector;

// Selbstupdate (Masterplan Kap. 24, 96–98).
//
// Ablauf, jeder Schritt ein Tor — scheitert eines, bleibt alles, wie es ist:
//   1. Angebot aus der Heartbeat-Antwort: Manifest + Signatur
//   2. Signatur des Manifests gegen den eingebauten öffentlichen Schlüssel (UpdateKeys.cs)
//   3. Manifest passt: Produkt, neuere Version, Kanal der Richtlinie, nicht abgelaufen
//   4. MSI laden, Größe und SHA-256 gegen das Manifest
//   5. Authenticode-Signatur der MSI gültig (WinVerifyTrust) — PFLICHT, ohne sie keine Installation
//      (Nutzerentscheidung 2026-09-23): unverändert und vom angehefteten Zertifikat oder vom
//      erwarteten Herausgeber signiert (UpdateKeys.cs, Core/AuthenticodeRules.cs)
//   6. Rückfallpaket sichern (die MSI der laufenden Version)
//   7. Der Updater — eine Kopie dieser EXE außerhalb des Programmordners — installiert, prüft die
//      Gesundheit (Dienst läuft, neue Version meldet sich) und rollt sonst zurück (Kap. 98)
[SupportedOSPlatform("windows")]
internal static class Updater
{
    private static string Dir => Path.Combine(Config.DataDir, "updates");
    private static string CurrentMsi => Path.Combine(Dir, "current.msi");
    private static string PreviousMsi => Path.Combine(Dir, "previous.msi");
    private static readonly object Gate = new();
    private static string _handled = "";   // Version, die in diesem Prozess schon behandelt wurde
    private static bool _busy;

    public static void HandleOffer(ApiClient api, string credential, JsonElement offer)
    {
        if (offer.ValueKind != JsonValueKind.Object) return;
        // Kopie: das Angebot stammt aus dem JsonDocument der Heartbeat-Antwort, das freigegeben ist,
        // bevor die Prüfung im Hintergrund anläuft.
        offer = offer.Clone();
        var version = offer.TryGetProperty("version", out var v) ? v.GetString() ?? "" : "";
        lock (Gate)
        {
            if (_busy || version.Length == 0 || version == _handled) return;
            _busy = true;
            _handled = version;
        }
        _ = Task.Run(async () =>
        {
            try { await ProcessOfferAsync(api, credential, offer, version); }
            catch (Exception ex) { await Report(api, credential, version, "failed", ex.Message); }
            finally { lock (Gate) _busy = false; }
        });
    }

    private static async Task ProcessOfferAsync(ApiClient api, string credential, JsonElement offer, string version)
    {
        var manifestText = offer.TryGetProperty("manifest", out var m) ? m.GetString() ?? "" : "";
        var signature = offer.TryGetProperty("signature", out var s) ? s.GetString() ?? "" : "";
        var url = offer.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "";

        // 2. Signatur
        if (!VerifyManifest(manifestText, signature))
        {
            await Report(api, credential, version, "blocked", "Manifest-Signatur ungültig — Angebot verworfen");
            return;
        }
        // 3. Inhalt
        using var doc = JsonDocument.Parse(manifestText);
        var root = doc.RootElement;
        string Get(string n) => root.TryGetProperty(n, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
        var size = root.TryGetProperty("size", out var sz) && sz.TryGetInt64(out var l) ? l : -1;
        if (Get("product") != "EmhaCollector" || Get("version") != version)
        {
            await Report(api, credential, version, "blocked", "Manifest passt nicht zum Angebot");
            return;
        }
        if (Compare(version, Program.Version) <= 0)
        {
            await Report(api, credential, version, "blocked", $"Version {version} ist nicht neuer als {Program.Version}");
            return;
        }
        var channel = Policy.Text("updateChannel");
        if (channel.Length > 0 && Get("channel") != channel)
        {
            await Report(api, credential, version, "blocked", $"Kanal {Get("channel")} statt {channel}");
            return;
        }
        if (DateTime.TryParse(Get("notAfter"), null, System.Globalization.DateTimeStyles.RoundtripKind, out var notAfter) && notAfter.ToUniversalTime() < DateTime.UtcNow)
        {
            await Report(api, credential, version, "blocked", "Manifest abgelaufen");
            return;
        }
        // 4. Paket
        Directory.CreateDirectory(Dir);
        var package = Path.Combine(Dir, $"{version}.msi");
        var dl = await api.DownloadToFileAsync(credential, url, package);
        if (!dl.Ok) { await Report(api, credential, version, "failed", $"Download: {ApiClient.Describe(dl)}"); return; }
        var info = new FileInfo(package);
        string hash;
        await using (var fs = info.OpenRead()) hash = Convert.ToHexString(await SHA256.HashDataAsync(fs)).ToLowerInvariant();
        if (info.Length != size || hash != Get("sha256"))
        {
            File.Delete(package);
            await Report(api, credential, version, "blocked", "Prüfsumme oder Größe des Pakets stimmt nicht mit dem Manifest überein");
            return;
        }
        // 5. Authenticode — Pflicht.
        var trust = VerifyAuthenticode(package);
        if (trust.Length > 0)
        {
            File.Delete(package);
            Config.Log($"Update {version} nicht installiert: {trust}");
            await Report(api, credential, version, "blocked", trust);
            return;
        }
        // 6. Rückfallpaket
        if (!File.Exists(CurrentMsi))
        {
            var cur = await api.DownloadToFileAsync(credential, "/api/agent/v1/update/current-package", CurrentMsi + ".part");
            // Nur ein gültig signiertes Paket wird Rückfall — wie das Update selbst (Schritt 5).
            if (cur.Ok && VerifyAuthenticode(CurrentMsi + ".part").Length == 0) File.Move(CurrentMsi + ".part", CurrentMsi, true);
            else { try { File.Delete(CurrentMsi + ".part"); } catch { } }
        }
        // 7. Updater starten — als Kopie außerhalb des Programmordners, denn die Installation ersetzt
        // genau die Datei, aus der dieser Prozess läuft, und hält den Dienst an.
        var updaterDir = Path.Combine(Dir, "updater");
        Directory.CreateDirectory(updaterDir);
        var updaterExe = Path.Combine(updaterDir, "EmhaUpdater.exe");
        File.Copy(Environment.ProcessPath!, updaterExe, true);
        await Report(api, credential, version, "installing", $"Paket geprüft (SHA-256 {hash[..16]}…, signiert)");
        var psi = new ProcessStartInfo(updaterExe) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = updaterDir };
        psi.ArgumentList.Add("--update-run");
        psi.ArgumentList.Add(package);
        psi.ArgumentList.Add(File.Exists(CurrentMsi) ? CurrentMsi : "-");
        psi.ArgumentList.Add(version);
        Process.Start(psi);
        Config.Log($"Update auf {version} an den Updater übergeben");
    }

    // --- Updater-Prozess (--update-run <neu.msi> <rückfall.msi|-> <version>) ---------------------

    public static async Task<int> RunInstallerAsync(string[] args)
    {
        if (args.Length < 3) return 2;
        var package = args[0];
        var rollback = args[1] == "-" ? "" : args[1];
        var version = args[2];
        var serverUrl = Config.ServerUrl;
        var credential = Config.LoadCredential();
        var api = new ApiClient(serverUrl);
        var started = DateTime.UtcNow;
        Config.Log($"Updater: installiere {version}");

        var code = RunMsi(package, Path.Combine(Dir, $"install-{version}.log"));
        if (code is 0 or 3010 && await HealthyAsync(version, started))
        {
            // Rückfall rotiert: das neue Paket ist ab jetzt "current".
            try
            {
                if (File.Exists(CurrentMsi)) File.Move(CurrentMsi, PreviousMsi, true);
                File.Move(package, CurrentMsi, true);
            }
            catch { }
            await Report(api, credential, version, "installed", $"msiexec {code}, Dienst läuft, neue Version meldet sich");
            return 0;
        }
        Config.Log($"Updater: {version} nicht gesund (msiexec {code}) — Rückfall");
        if (rollback.Length > 0 && File.Exists(rollback))
        {
            // Das Rückfallpaket liegt seit einem früheren Lauf auf der Platte und läuft als SYSTEM:
            // unmittelbar vor der Installation erneut prüfen (Audit-Nachprüfung 2026-12-02, K14).
            var rollbackTrust = VerifyAuthenticode(rollback);
            if (rollbackTrust.Length > 0)
            {
                try { File.Delete(rollback); } catch { }
                await Report(api, credential, version, "failed", $"msiexec {code}; Rückfallpaket verworfen: {rollbackTrust}");
                return 1;
            }
            var back = RunMsi(rollback, Path.Combine(Dir, $"rollback-{version}.log"));
            await Report(api, credential, version, "rolled_back", $"Installation msiexec {code} oder Gesundheitsprüfung gescheitert; Rückfall msiexec {back}");
            return 1;
        }
        await Report(api, credential, version, "failed", $"msiexec {code} und kein Rückfallpaket vorhanden");
        return 1;
    }

    private static int RunMsi(string msi, string log)
    {
        var psi = new ProcessStartInfo("msiexec.exe") { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "/i", msi, "/qn", "/norestart", "/l*v", log }) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        if (!p.WaitForExit((int)TimeSpan.FromMinutes(20).TotalMilliseconds)) { try { p.Kill(); } catch { } return -1; }
        return p.ExitCode;
    }

    // Gesund = Dienst läuft, die installierte EXE hat die neue Version, und der neue Dienst hat sich
    // nach dem Start beim Server gemeldet (Statusdatei "ok" nach dem Startzeitpunkt).
    private static async Task<bool> HealthyAsync(string version, DateTime sinceUtc)
    {
        var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "EMHA", "Collector", "EmhaCollector.exe");
        for (var i = 0; i < 36; i++)
        {
            await Task.Delay(5000);
            try
            {
                using var sc = new ServiceController(ServiceInstaller.Name);
                if (sc.Status != ServiceControllerStatus.Running)
                {
                    if (sc.Status == ServiceControllerStatus.Stopped && i == 6) sc.Start();   // nach 30 s einmal anstoßen
                    continue;
                }
                var fileVersion = FileVersionInfo.GetVersionInfo(exe).FileVersion ?? "";
                if (!fileVersion.StartsWith(version, StringComparison.Ordinal)) continue;
                var status = Config.ReadStatus();
                if (status is not null && Core.UpdateHealth.StatusIsFresh(status.Ok, status.At, File.GetLastWriteTimeUtc(Config.StatusFile), sinceUtc)) return true;
            }
            catch { }
        }
        return false;
    }

    // --- Prüfungen -----------------------------------------------------------------------------

    internal static bool VerifyManifest(string text, string signatureB64)
    {
        try
        {
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportFromPem(UpdateKeys.PublicKeyPem);
            return ecdsa.VerifyData(Encoding.UTF8.GetBytes(text), Convert.FromBase64String(signatureB64),
                HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
        catch
        {
            return false;
        }
    }

    // Leer = in Ordnung, sonst der Grund. Das Urteil fällt Core/AuthenticodeRules.cs; hier wird nur
    // Windows befragt. Das Zertifikat stammt aus dem Prüfzustand von WinVerifyTrust selbst — es ist
    // also genau das, gegen das Windows die Signatur geprüft hat, und nicht eines, das eine zweite
    // Lesart der Datei womöglich anders auswählt.
    internal static string VerifyAuthenticode(string file)
    {
        var fileInfo = new WINTRUST_FILE_INFO { cbStruct = (uint)Marshal.SizeOf<WINTRUST_FILE_INFO>(), pcwszFilePath = file };
        var fileInfoPtr = Marshal.AllocHGlobal(Marshal.SizeOf<WINTRUST_FILE_INFO>());
        var marshalled = false;
        var data = new WINTRUST_DATA
        {
            cbStruct = (uint)Marshal.SizeOf<WINTRUST_DATA>(),
            dwUIChoice = 2,              // WTD_UI_NONE
            fdwRevocationChecks = 0,     // WTD_REVOKE_NONE (Sperrlisten sind vom Dienst aus oft nicht erreichbar)
            dwUnionChoice = 1,           // WTD_CHOICE_FILE
            pFile = fileInfoPtr,
            dwStateAction = 1,           // WTD_STATEACTION_VERIFY — Prüfzustand behalten, unten freigeben
            dwProvFlags = 0x00000080,    // WTD_CACHE_ONLY_URL_RETRIEVAL
        };
        try
        {
            Marshal.StructureToPtr(fileInfo, fileInfoPtr, false);
            marshalled = true;
            var result = unchecked((uint)WinVerifyTrust(IntPtr.Zero, WINTRUST_ACTION_GENERIC_VERIFY_V2, ref data));
            var (sha256, subject) = VerifiedSigner(data.hWVTStateData);
            return Core.AuthenticodeRules.Judge(result, sha256, subject, UpdateKeys.PinnedSignerSha256, UpdateKeys.ExpectedPublishers);
        }
        catch (Exception e)
        {
            return $"Authenticode-Prüfung fehlgeschlagen ({e.GetType().Name})";
        }
        finally
        {
            data.dwStateAction = 2;      // WTD_STATEACTION_CLOSE
            try { WinVerifyTrust(IntPtr.Zero, WINTRUST_ACTION_GENERIC_VERIFY_V2, ref data); } catch { }
            // Gibt die Kopie des Dateinamens frei, die StructureToPtr angelegt hat.
            if (marshalled) Marshal.DestroyStructure<WINTRUST_FILE_INFO>(fileInfoPtr);
            Marshal.FreeHGlobal(fileInfoPtr);
        }
    }

    // Das Zertifikat des ersten Unterzeichners aus dem Prüfzustand. Leer, wenn es keines gibt.
    private static (string Sha256, string Subject) VerifiedSigner(IntPtr state)
    {
        if (state == IntPtr.Zero) return ("", "");
        var prov = WTHelperProvDataFromStateData(state);
        if (prov == IntPtr.Zero) return ("", "");
        var signer = WTHelperGetProvSignerFromChain(prov, 0, false, 0);
        if (signer == IntPtr.Zero) return ("", "");
        var provCert = WTHelperGetProvCertFromChain(signer, 0);
        if (provCert == IntPtr.Zero) return ("", "");
        // CRYPT_PROVIDER_CERT: cbStruct (DWORD, auf Zeigerbreite aufgefüllt), dann pCert.
        var context = Marshal.ReadIntPtr(provCert, IntPtr.Size);
        if (context == IntPtr.Zero) return ("", "");
        using var cert = new X509Certificate2(context);   // eigene Kopie des Kontexts
        return (Convert.ToHexString(SHA256.HashData(cert.RawData)).ToLowerInvariant(), cert.Subject);
    }

    private static async Task Report(ApiClient api, string credential, string version, string status, string detail)
    {
        Config.Log($"Update {version}: {status} — {detail}");
        if (credential.Length == 0) return;
        await api.PostJsonAsync(credential, "/api/agent/v1/update/result", JsonSerializer.Serialize(new { version, status, detail }));
    }

    private static int Compare(string a, string b)
    {
        var pa = a.Split('.').Select(x => int.TryParse(x, out var n) ? n : 0).ToArray();
        var pb = b.Split('.').Select(x => int.TryParse(x, out var n) ? n : 0).ToArray();
        for (var i = 0; i < 3; i++)
        {
            var x = i < pa.Length ? pa[i] : 0;
            var y = i < pb.Length ? pb[i] : 0;
            if (x != y) return x.CompareTo(y);
        }
        return 0;
    }

    private static readonly Guid WINTRUST_ACTION_GENERIC_VERIFY_V2 = new("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINTRUST_FILE_INFO
    {
        public uint cbStruct;
        [MarshalAs(UnmanagedType.LPWStr)] public string pcwszFilePath;
        public IntPtr hFile;
        public IntPtr pgKnownSubject;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINTRUST_DATA
    {
        public uint cbStruct;
        public IntPtr pPolicyCallbackData;
        public IntPtr pSIPClientData;
        public uint dwUIChoice;
        public uint fdwRevocationChecks;
        public uint dwUnionChoice;
        public IntPtr pFile;
        public uint dwStateAction;
        public IntPtr hWVTStateData;
        public IntPtr pwszURLReference;
        public uint dwProvFlags;
        public uint dwUIContext;
        public IntPtr pSignatureSettings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true, SetLastError = false, CharSet = CharSet.Unicode)]
    private static extern int WinVerifyTrust(IntPtr hwnd, [MarshalAs(UnmanagedType.LPStruct)] Guid pgActionID, ref WINTRUST_DATA pWVTData);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperProvDataFromStateData(IntPtr hStateData);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr pProvData, uint idxSigner, [MarshalAs(UnmanagedType.Bool)] bool fCounterSigner, uint idxCounterSigner);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperGetProvCertFromChain(IntPtr pSgnr, uint idxCert);
}
