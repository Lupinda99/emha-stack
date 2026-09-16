using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Emha.Collector.Collectors;
using Emha.Collector.Model;

namespace Emha.Collector;

// EMHA Collector — Stufe 1.
//
// Läuft einmal, sammelt, schreibt eine JSON-Datei. Kein Dienst, keine dauerhafte Identität, keine
// Netzwerkverbindung nach außen (außer dem ausdrücklich angeforderten --public-ip). Die Datei wird
// anschließend in doku hochgeladen und geht dort durch dieselbe Review-Strecke wie bisher.
//
// Stufe 2 ergänzt den Direktupload; an dem, was hier gesammelt wird, ändert sich dadurch nichts.
[SupportedOSPlatform("windows")]
internal static class Program
{
    private const string Version = "1.0.0";

    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;

        var options = Options.Parse(args);
        if (options.ShowHelp)
        {
            PrintHelp();
            return 0;
        }

        var export = new ExportRoot();
        export.Collector.Version = Version;
        export.Collector.CollectedAt = DateTime.UtcNow.ToString("o");
        export.Collector.RanAsAdmin = IsElevated();

        Log(options, $"EMHA Collector {Version}");
        Log(options, export.Collector.RanAsAdmin
            ? "Rechte: Administrator"
            : "Rechte: eingeschränkt — ohne Administratorrechte fehlen Rollen-, AD- und Druckerdaten.");
        Log(options, "");

        // Das lokale System ist die einzige Pflichtquelle: ohne Hostnamen ist der Export wertlos,
        // und der Parser lehnt ihn zu Recht ab. Alles andere darf fehlen.
        Step(export, options, "System", () =>
        {
            SystemCollector.Fill(export.Server);
            if (string.IsNullOrWhiteSpace(export.Server.Hostname))
                throw new InvalidOperationException("Hostname nicht ermittelbar");
            return 1;
        });

        Step(export, options, "Netzwerk", () =>
        {
            NetworkCollector.Fill(export.Server, export.Network);
            return export.Server.IpAddresses.Count;
        });

        if (options.Skip.Contains("ad"))
            Skip(export, options, "Active Directory", "übersprungen (--skip ad)");
        else if (!AdCollector.IsDomainJoined(export.Server))
            Skip(export, options, "Active Directory", "System ist nicht in einer Domäne");
        else
            Step(export, options, "Active Directory", () =>
            {
                var (users, computers) = AdCollector.Collect(export);
                return users + computers;
            });

        RoleStep(export, options, "DHCP", "dhcp", "DhcpServer", () => RoleCollectors.CollectDhcp(export));
        RoleStep(export, options, "DNS", "dns", "DnsServer", () => RoleCollectors.CollectDns(export));
        RoleStep(export, options, "Hyper-V", "hyperv", "Hyper-V", () => RoleCollectors.CollectHyperV(export));

        if (options.Skip.Contains("printers"))
            Skip(export, options, "Drucker", "übersprungen (--skip printers)");
        else
            Step(export, options, "Drucker", () => RoleCollectors.CollectPrinters(export));

        if (options.PublicIp)
            Step(export, options, "Öffentliche IP", () =>
            {
                export.Network.PublicIp = LookupPublicIp();
                return export.Network.PublicIp.Length > 0 ? 1 : 0;
            });
        else
            Skip(export, options, "Öffentliche IP", "nicht angefordert (--public-ip)");

        var path = ResolveOutputPath(options, export.Server.Hostname);
        try
        {
            // BOM-los: PowerShell 5.1 schrieb früher ein BOM, an dem JSON.parse serverseitig
            // scheiterte. windows-import.js fängt das inzwischen ab, aber die Datei gar nicht erst
            // mit BOM zu schreiben ist die eigentliche Lösung.
            var json = JsonSerializer.Serialize(export, new JsonSerializerOptions
            {
                WriteIndented = true,
                Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            });
            File.WriteAllText(path, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Datei konnte nicht geschrieben werden: {ex.Message}");
            return 2;
        }

        Log(options, "");
        Log(options, $"Geschrieben: {path}");
        Log(options, Summary(export));
        Log(options, "");
        Log(options, "Weiter in doku: Kunde öffnen → Import → diese Datei hochladen.");

        // Exitcode 0 auch dann, wenn einzelne Module gescheitert sind: eine Teilmenge ist ein
        // brauchbares Ergebnis, und der Export sagt selbst, was gefehlt hat. Nur ein Lauf ohne
        // jedes Ergebnis ist ein echter Fehlschlag.
        return export.Collector.Modules.Any(m => m.Status == "ok") ? 0 : 3;
    }

    // --- Ablaufsteuerung ----------------------------------------------------------------------
    //
    // Jedes Modul ist gekapselt: ein fehlendes Recht, ein kaputter Provider oder eine
    // Zeitüberschreitung kostet genau diese eine Quelle, nicht den ganzen Lauf. Ein Werkzeug, das
    // beim Kunden nach zwanzig Minuten mit einer Ausnahme abbricht und nichts hinterlässt, ist
    // schlimmer als eines, das liefert was geht und sagt, was fehlt.
    private static void Step(ExportRoot export, Options options, string name, Func<int> action)
    {
        try
        {
            var items = action();
            export.Collector.Modules.Add(new ModuleResult { Name = name, Status = "ok", Items = items });
            Log(options, $"  [ok]      {name} — {items}");
        }
        catch (Exception ex)
        {
            export.Collector.Modules.Add(new ModuleResult { Name = name, Status = "failed", Detail = ex.Message });
            Log(options, $"  [FEHLER]  {name} — {ex.Message}");
        }
    }

    private static void Skip(ExportRoot export, Options options, string name, string reason)
    {
        export.Collector.Modules.Add(new ModuleResult { Name = name, Status = "skipped", Detail = reason });
        Log(options, $"  [--]      {name} — {reason}");
    }

    private static void RoleStep(ExportRoot export, Options options, string label, string skipKey, string module, Func<int> action)
    {
        if (options.Skip.Contains(skipKey))
        {
            Skip(export, options, label, $"übersprungen (--skip {skipKey})");
            return;
        }
        if (!PowerShellRunner.ModuleAvailable(module))
        {
            Skip(export, options, label, "Rolle auf diesem System nicht installiert");
            return;
        }
        Step(export, options, label, action);
    }

    private static string Summary(ExportRoot e) =>
        $"{e.Server.Hostname} ({e.Server.DeviceType}) · " +
        $"{e.Users.Count} Benutzer · {e.Computers.Count} Computer · {e.Vms.Count} VMs · " +
        $"{e.Printers.Count} Drucker · {e.DhcpReservations.Count} DHCP-Reservierungen · {e.DnsRecords.Count} DNS-Einträge";

    private static string ResolveOutputPath(Options options, string hostname)
    {
        if (!string.IsNullOrWhiteSpace(options.OutPath))
        {
            var p = options.OutPath!;
            return Directory.Exists(p)
                ? Path.Combine(p, DefaultFileName(hostname))
                : p;
        }
        return Path.Combine(AppContext.BaseDirectory, DefaultFileName(hostname));
    }

    private static string DefaultFileName(string hostname)
    {
        var safe = new string((hostname.Length > 0 ? hostname : "unbekannt")
            .Select(c => char.IsLetterOrDigit(c) || c == '-' ? c : '-').ToArray());
        return $"emha-export-{safe}-{DateTime.Now:yyyyMMdd-HHmmss}.json";
    }

    private static bool IsElevated()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    // Die einzige ausgehende Verbindung des Collectors — und deshalb nur auf ausdrückliche
    // Anforderung. Ein Werkzeug, das beim Kunden unaufgefordert einen fremden Dienst kontaktiert,
    // ist eine unangenehme Überraschung, egal wie harmlos die Abfrage ist.
    private static string LookupPublicIp()
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
        var text = http.GetStringAsync("https://api.ipify.org").GetAwaiter().GetResult().Trim();
        return System.Net.IPAddress.TryParse(text, out _) ? text : "";
    }

    private static void Log(Options options, string line)
    {
        if (!options.Quiet) Console.WriteLine(line);
    }

    private static void PrintHelp()
    {
        Console.WriteLine($"""
            EMHA Collector {Version}

            Sammelt die Inventardaten dieses Windows-Systems und schreibt sie als JSON-Datei,
            die in doku.emha.app hochgeladen wird.

            Aufruf:
              EmhaCollector.exe [Optionen]

            Optionen:
              --out <Pfad>     Zieldatei oder Zielordner. Standard: neben der EXE.
              --skip <Liste>   Quellen auslassen, kommagetrennt:
                               ad, dhcp, dns, hyperv, printers
              --public-ip      Öffentliche IP über api.ipify.org ermitteln.
                               Standard aus — das ist die einzige ausgehende Verbindung.
              --quiet          Keine Ausgabe außer Fehlern.
              --help           Diese Hilfe.

            Hinweise:
              Als Administrator ausführen. Ohne erhöhte Rechte fehlen Rollen-, AD- und
              Druckerdaten.

              Auf einem Domain Controller liefert der Lauf am meisten: Benutzer, Computer,
              DHCP, DNS und Hyper-V auf einmal. Auf einem einzelnen PC beschreibt er nur
              diesen PC — das ist beabsichtigt.

              Es werden keine Passwörter, Hashes oder Schlüssel gelesen.
            """);
    }

    private sealed class Options
    {
        public string? OutPath { get; private set; }
        public HashSet<string> Skip { get; } = new(StringComparer.OrdinalIgnoreCase);
        public bool PublicIp { get; private set; }
        public bool Quiet { get; private set; }
        public bool ShowHelp { get; private set; }

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (var i = 0; i < args.Length; i++)
            {
                switch (args[i].ToLowerInvariant())
                {
                    case "--out" when i + 1 < args.Length:
                        o.OutPath = args[++i];
                        break;
                    case "--skip" when i + 1 < args.Length:
                        foreach (var s in args[++i].Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                            o.Skip.Add(s);
                        break;
                    case "--public-ip":
                        o.PublicIp = true;
                        break;
                    case "--quiet":
                        o.Quiet = true;
                        break;
                    case "--help":
                    case "-h":
                    case "/?":
                        o.ShowHelp = true;
                        break;
                }
            }
            return o;
        }
    }
}
