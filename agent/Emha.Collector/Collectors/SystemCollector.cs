using System.Runtime.Versioning;
using Emha.Collector.Model;
using Microsoft.Win32;

namespace Emha.Collector.Collectors;

// Identität, Betriebssystem, Hardware und Geräteart des Systems, auf dem der Collector läuft.
[SupportedOSPlatform("windows")]
internal static class SystemCollector
{
    public static void Fill(ServerInfo server)
    {
        server.Hostname = Environment.MachineName;

        FillIdentity(server);
        FillOs(server);
        FillHardware(server);
        FillRoles(server);

        // Erst jetzt, weil die Ableitung Rollen, Modell und OS-Text braucht.
        server.DeviceType = DeriveDeviceType(server);
    }

    // --- Identität (Masterplan Kap. 13, 52) ---------------------------------------------------
    //
    // Drei Quellen nebeneinander, weil keine für sich allein alles überlebt:
    //   MachineGuid  — bei der Windows-Installation erzeugt. Überlebt Umbenennung und
    //                  Hardwaretausch, NICHT die Neuinstallation.
    //   SMBIOS-UUID  — im Mainboard. Überlebt die Neuinstallation, nicht den Mainboardtausch.
    //   Seriennummer — im BIOS/Gehäuse. Wie SMBIOS, aber von Herstellern häufiger schlampig
    //                  gefüllt; die Platzhalterwerte fängt die Sperrliste in device-match.js ab.
    private static void FillIdentity(ServerInfo server)
    {
        try
        {
            // 64-Bit-View explizit: unter WOW64 landet man sonst in Wow6432Node und findet den
            // Schlüssel nicht.
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography");
            server.MachineGuid = key?.GetValue("MachineGuid")?.ToString()?.Trim() ?? "";
        }
        catch
        {
            // Kein Zugriff auf die Registry — die anderen beiden Signale reichen dann.
        }

        foreach (var o in Wmi.Query("SELECT UUID FROM Win32_ComputerSystemProduct"))
        {
            server.SmbiosUuid = Wmi.Str(o, "UUID");
            break;
        }

        foreach (var o in Wmi.Query("SELECT SerialNumber FROM Win32_BIOS"))
        {
            server.SerialNumber = Wmi.Str(o, "SerialNumber");
            break;
        }

        // Seriennummer des Gehäuses als Rückfallebene: manche Hersteller lassen Win32_BIOS leer,
        // füllen aber Win32_SystemEnclosure.
        if (string.IsNullOrWhiteSpace(server.SerialNumber))
        {
            foreach (var o in Wmi.Query("SELECT SerialNumber FROM Win32_SystemEnclosure"))
            {
                server.SerialNumber = Wmi.Str(o, "SerialNumber");
                break;
            }
        }
    }

    private static void FillOs(ServerInfo server)
    {
        foreach (var o in Wmi.Query("SELECT Caption, Version, BuildNumber FROM Win32_OperatingSystem"))
        {
            var caption = Wmi.Str(o, "Caption");
            var build = Wmi.Str(o, "BuildNumber");

            // Windows 11 meldet sich in Win32_OperatingSystem weiterhin als "Windows 10" — die
            // Unterscheidung steckt ausschließlich in der Buildnummer (>= 22000). Ohne diese
            // Korrektur landet jedes Windows 11 als "Windows 10" in der Dokumentation.
            if (caption.Contains("Windows 10", StringComparison.OrdinalIgnoreCase)
                && long.TryParse(build, out var b) && b >= 22000)
            {
                caption = caption.Replace("Windows 10", "Windows 11", StringComparison.OrdinalIgnoreCase);
            }

            var display = ReadDisplayVersion();
            server.Os = string.Join(" ", new[] { caption, display }.Where(x => !string.IsNullOrWhiteSpace(x))).Trim();
            break;
        }
    }

    // "24H2" statt der nackten Buildnummer — das ist die Angabe, nach der in der Praxis gefragt wird.
    private static string ReadDisplayVersion()
    {
        try
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
            return key?.GetValue("DisplayVersion")?.ToString()?.Trim()
                ?? key?.GetValue("ReleaseId")?.ToString()?.Trim()
                ?? "";
        }
        catch
        {
            return "";
        }
    }

    private static void FillHardware(ServerInfo server)
    {
        foreach (var o in Wmi.Query("SELECT Manufacturer, Model, Domain, PartOfDomain, Workgroup FROM Win32_ComputerSystem"))
        {
            server.Manufacturer = Wmi.Str(o, "Manufacturer");
            server.Model = Wmi.Str(o, "Model");
            server.Domain = Wmi.Bool(o, "PartOfDomain") ? Wmi.Str(o, "Domain") : "";
            break;
        }
    }

    // Serverrollen. Win32_ServerFeature gibt es nur auf Server-Editionen; auf einem Client bleibt
    // die Liste leer, was richtig ist und kein Fehler.
    private static void FillRoles(ServerInfo server)
    {
        try
        {
            foreach (var o in Wmi.Query("SELECT Name FROM Win32_ServerFeature"))
            {
                var name = Wmi.Str(o, "Name");
                if (!string.IsNullOrWhiteSpace(name) && !server.Roles.Contains(name)) server.Roles.Add(name);
            }
        }
        catch
        {
            // Client-Betriebssystem oder Provider nicht verfügbar.
        }
    }

    // Die Geräteart bestimmt, wie das System in der Dokumentation einsortiert wird. Bewusst grob
    // und erklärbar statt clever: jeder Zweig lässt sich in einem Satz begründen.
    private static string DeriveDeviceType(ServerInfo server)
    {
        var roles = string.Join(" ", server.Roles);
        var isServerOs = server.Os.Contains("Server", StringComparison.OrdinalIgnoreCase);

        if (roles.Contains("Active Directory Domain Services", StringComparison.OrdinalIgnoreCase)
            || roles.Contains("Active Directory-Domänendienste", StringComparison.OrdinalIgnoreCase))
            return "Domain Controller";

        // Genau die Rolle "Hyper-V" — nicht "Hyper-V-Verwaltungstools" oder das PowerShell-Modul,
        // die auf fast jedem verwalteten Server stehen (Review 2026-09-23).
        if (server.Roles.Any(r => r.Equals("Hyper-V", StringComparison.OrdinalIgnoreCase)))
            return "Hyper-V Host";

        // Nur der Sitzungshost ist ein Terminalserver; Gateway, Lizenzierung und Web Access sind
        // ebenfalls "Remote Desktop …"-Rollen, aber keine.
        if (roles.Contains("Remote Desktop Session Host", StringComparison.OrdinalIgnoreCase)
            || roles.Contains("Remotedesktop-Sitzungshost", StringComparison.OrdinalIgnoreCase))
            return "Terminalserver";

        if (isServerOs) return "Server";

        // Virtuelle Maschine erkennen: das Modell verrät den Hypervisor zuverlässiger als alles
        // andere, und eine VM als "PC" zu dokumentieren führt in der Doku regelmäßig in die Irre.
        var hw = $"{server.Manufacturer} {server.Model}";
        foreach (var marker in new[] { "Virtual Machine", "VMware", "VirtualBox", "KVM", "QEMU", "Xen", "Hyper-V" })
        {
            if (hw.Contains(marker, StringComparison.OrdinalIgnoreCase)) return "VM";
        }

        // Akku vorhanden = tragbar. Win32_SystemEnclosure.ChassisTypes wäre die "richtige" Quelle,
        // ist aber auf Standardgehäusen oft schlicht falsch gefüllt; ein Akku lügt nicht.
        try
        {
            foreach (var _ in Wmi.Query("SELECT DeviceID FROM Win32_Battery")) return "Notebook";
        }
        catch
        {
            // Ohne Batterieprovider bleibt es ein PC.
        }

        return "PC";
    }
}
