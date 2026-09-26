using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace Emha.Collector;

// Deinstallation per Befehl (UNINSTALL_AGENT, Agent 2.7, Tiefen-Audit A8 Szenario 8 / P1-8).
//
// Der Dienst kann sich nicht selbst entfernen: msiexec hält ihn an und löscht genau die EXE, aus
// der er läuft. Deshalb zweistufig und entkoppelt:
//
//   1. Der Dienst (Schedule) prüft den bestätigten Rechnernamen, kopiert sich nach
//      <Datenordner>\uninstall\EmhaUninstall-<id>.exe (nur SYSTEM/Administratoren) und legt eine einmalige geplante Aufgabe
//      \EmhaAgentUninstall an (SYSTEM), die er sofort startet. Dem Server meldet er nur "running".
//   2. Die Kopie (RunAsync, --uninstall-run <befehls-id>) — kein Kind des Dienstes, also auch in
//      keinem seiner Job-Objekte — hält den Dienst an, entfernt Aufgaben und Taskleistensymbol,
//      meldet das ENDERGEBNIS an den Server (solange das Credential noch da ist) und ruft dann
//      msiexec /x auf. Die Deinstallationsaktion des Pakets (--uninstall) meldet den Agenten ab
//      und löscht Daten, Credential und Registry. Ohne MSI-Installation erledigt die Kopie das
//      selbst. Zum Schluss entfernt sie die Aufgabe und sich selbst.
//
// Protokoll der Kopie: <Datenordner>\uninstall\EmhaUninstall-<id>.log. Config.RemoveDataDir lässt
// diesen Ordner stehen; ist alles gut gegangen, entfernt die Kopie ihn am Ende samt sich selbst,
// sonst bleibt das Protokoll für die Fehlersuche. Bewusst nicht %TEMP%: dort könnte ein anderer
// Prozess die EXE zwischen Kopieren und Starten der SYSTEM-Aufgabe austauschen.
[SupportedOSPlatform("windows")]
internal static class SelfUninstall
{
    public const string TaskName = @"\EmhaAgentUninstall";
    // Dieselbe UpgradeCode wie in Installer/Package.wxs — die dauerhafte Identität des Pakets.
    private const string UpgradeCode = "{7C4F1B2E-5A93-4D18-9E6C-2B8F0A3D7E51}";

    private static string SafeId(string commandId) =>
        new(commandId.Where(char.IsLetterOrDigit).Take(32).ToArray());

    // --- Stufe 1: im Dienst ------------------------------------------------------------------

    public static CommandRunner.Outcome Schedule(string commandId, string hostname)
    {
        if (!Core.AgentCommands.HostnameMatches(hostname, Environment.MachineName))
            return new(false, 6, $"Rechnername passt nicht: bestätigt wurde „{hostname}\", dieser Rechner heißt „{Environment.MachineName}\" — nichts entfernt");
        var self = Environment.ProcessPath ?? "";
        if (self.Length == 0) return new(false, 1, "Eigener Programmpfad nicht ermittelbar");
        var id = SafeId(commandId);
        if (id.Length == 0) return new(false, 2, "Befehls-ID fehlt");
        try
        {
            Config.EnsureDataDir();
            var dir = Config.UninstallDir;
            // Frisch anlegen und ausdrücklich auf SYSTEM/Administratoren beschränken — ein Rest von
            // früher soll keine eigenen Rechte mitbringen.
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
            Directory.CreateDirectory(dir);
            Config.RestrictToAdminsAndSystem(dir);
            var copy = Path.Combine(dir, $"EmhaUninstall-{id}.exe");
            File.Copy(self, copy, overwrite: true);
            if (!ScheduledTasks.CreateUninstallTask(copy, commandId, out var error))
                return new(false, 1, $"Geplante Aufgabe für die Deinstallation nicht angelegt: {error}");
            Config.Log($"Deinstallation per Befehl geplant (Aufgabe {TaskName}, Kopie {copy})");
            return new(true, 0, "Deinstallation eingeleitet — das Ergebnis meldet der Deinstallationslauf") { ReportLater = true };
        }
        catch (Exception ex)
        {
            return new(false, 1, $"Deinstallation nicht eingeleitet: {ex.Message}");
        }
    }

    // --- Stufe 2: entkoppelte Kopie (--uninstall-run <befehls-id>) -------------------------------

    public static async Task<int> RunAsync(string[] args)
    {
        var commandId = args.Length > 0 ? args[0] : "";
        var self = Environment.ProcessPath ?? "";
        var logFile = Path.Combine(Config.UninstallDir, $"EmhaUninstall-{SafeId(commandId)}.log");
        var problems = 0;
        var steps = new List<string>();
        void Log(string line)
        {
            steps.Add(line);
            try { File.AppendAllText(logFile, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {line}{Environment.NewLine}", Encoding.UTF8); } catch { }
        }

        Log($"Deinstallation per Befehl {commandId} ({Brand.Name} Collector {Program.Version}) auf {Environment.MachineName}");
        var serverUrl = Config.ServerUrl;
        var credential = Config.LoadCredential();

        // 1. Dienst, Symbol, Aufgaben — danach läuft nichts mehr, was Gelöschtes neu anlegt.
        ServiceInstaller.Remove();
        Log(ServiceInstaller.Exists() ? "Dienst konnte nicht entfernt werden" : "Dienst angehalten und entfernt");
        Modes.StopRunningInstances(Log);
        ScheduledTasks.Remove();
        Log("Geplante Aufgaben entfernt");

        // 2. Endergebnis melden, SOLANGE das Credential noch gilt. Danach meldet die Abmeldung
        //    (deregister) den Agenten ab; ein Befehl in "running" würde dabei auf "abgelaufen"
        //    gesetzt — deshalb vorher.
        if (serverUrl.Length > 0 && credential.Length > 0 && commandId.Length > 0)
        {
            var api = new ApiClient(serverUrl);
            var r = await api.SendResultAsync(credential, commandId, JsonSerializer.Serialize(new
            {
                resultId = Guid.NewGuid().ToString("N"),
                status = "success",
                exitCode = 0,
                output = string.Join("\n", steps) + "\nProgramm, Daten und Registry werden jetzt entfernt; die Abmeldung beim Server folgt.",
                data = new { uninstall = "started", host = Environment.MachineName },
            }));
            Log(r.Ok ? "Endergebnis an den Server gemeldet" : $"Endergebnis nicht gemeldet: {ApiClient.Describe(r)}");
        }

        // 3. Das Paket entfernen (seine Deinstallationsaktion meldet ab und löscht Daten/Registry).
        var product = FindProductCode();
        if (product.Length > 0)
        {
            var code = RunMsiexec(product, Path.Combine(Config.UninstallDir, $"EmhaUninstall-{SafeId(commandId)}-msi.log"));
            Log($"msiexec /x {product}: Exitcode {code}");
            if (code is not (0 or 3010 or 1605)) problems++;
        }
        else
        {
            Log("Keine MSI-Installation gefunden — entferne selbst");
        }

        // 4. Was übrig ist (kein MSI, oder die Paketaktion ist gescheitert), selbst entfernen.
        if (Config.DataDirHasLeftovers() || Config.HasCredential())
        {
            await Modes.UninstallAsync(quiet: true, serverUrl);
            var left = Config.DataDirHasLeftovers();
            if (left) problems++;
            Log(left ? "Datenordner konnte nicht vollständig entfernt werden" : "Daten, Credential und Registry entfernt");
        }
        var programDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "EMHA", "Collector");
        if (Directory.Exists(programDir))
        {
            try { Directory.Delete(programDir, recursive: true); Log("Programmordner entfernt"); }
            catch (Exception ex) { problems++; Log($"Programmordner nicht entfernt: {ex.Message}"); }
            try
            {
                var parent = Path.GetDirectoryName(programDir);
                if (parent is not null && Directory.Exists(parent) && !Directory.EnumerateFileSystemEntries(parent).Any()) Directory.Delete(parent);
            }
            catch { }
        }

        // 5. Aufgabe und diese Kopie. Die laufende EXE lässt sich nicht selbst löschen: Windows
        //    entfernt sie beim nächsten Neustart, ein kurz verzögertes "del" meistens schon vorher.
        ScheduledTasks.RemoveUninstallTask();
        Log(problems == 0 ? "Deinstallation abgeschlossen" : $"Deinstallation mit {problems} Problem(en) — Protokoll bleibt in {Config.UninstallDir}");
        // Ohne Probleme verschwindet der ganze Ordner (samt Protokoll und leerem Datenordner); mit
        // Problemen bleibt das Protokoll liegen, nur die EXE geht.
        ScheduleSelfDelete(self, problems == 0 ? Config.UninstallDir : "");
        return 0;
    }

    private static string FindProductCode()
    {
        try
        {
            var buf = new StringBuilder(39);
            return MsiEnumRelatedProducts(UpgradeCode, 0, 0, buf) == 0 ? buf.ToString() : "";
        }
        catch
        {
            return "";
        }
    }

    private static int RunMsiexec(string productCode, string log)
    {
        try
        {
            var psi = new ProcessStartInfo("msiexec.exe") { UseShellExecute = false, CreateNoWindow = true };
            foreach (var a in new[] { "/x", productCode, "/qn", "/norestart", "/l*v", log }) psi.ArgumentList.Add(a);
            using var p = Process.Start(psi)!;
            if (!p.WaitForExit((int)TimeSpan.FromMinutes(15).TotalMilliseconds)) { try { p.Kill(); } catch { } return -1; }
            return p.ExitCode;
        }
        catch
        {
            return -2;
        }
    }

    private static void ScheduleSelfDelete(string self, string removeDir)
    {
        if (self.Length == 0) return;
        try { MoveFileExW(self, null, 0x4 /* MOVEFILE_DELAY_UNTIL_REBOOT */); } catch { }
        try
        {
            // Arguments statt ArgumentList: cmd.exe versteht die \"-Maskierung von .NET nicht.
            var psi = new ProcessStartInfo("cmd.exe", removeDir.Length > 0
                ? $"/c ping -n 6 127.0.0.1 >nul & rmdir /s /q \"{removeDir}\" & rmdir \"{Config.DataDir}\" & rmdir \"{Path.GetDirectoryName(Config.DataDir)}\""
                : $"/c ping -n 6 127.0.0.1 >nul & del /f /q \"{self}\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            Process.Start(psi);
        }
        catch { }
    }

    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiEnumRelatedProducts(string lpUpgradeCode, uint dwReserved, uint iProductIndex, StringBuilder lpProductBuf);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileExW(string lpExistingFileName, string? lpNewFileName, uint dwFlags);
}
