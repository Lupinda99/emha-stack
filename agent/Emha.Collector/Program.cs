using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Emha.Collector.Collectors;
using Emha.Collector.Model;

namespace Emha.Collector;

// EMHA Collector / EMHA Agent.
//
// Ohne Argumente: läuft einmal, sammelt, schreibt eine JSON-Datei — braucht weder Registrierung
// noch Netz (außer dem ausdrücklich angeforderten --public-ip). Mit --upload/--metrics spricht er
// mit emha.app. Seit 2.0 gibt es dazu den Dienst (--service, Stufe 1b des Masterplans): dieselbe
// EXE, dauerhaft laufend, mit Heartbeat und Befehlsabholung (AgentService.cs). Was gesammelt
// wird, ist in allen Betriebsarten identisch (CollectAll).
[SupportedOSPlatform("windows")]
internal static class Program
{
    // Aus der Assembly gelesen, nicht als Konstante gepflegt. Die Version steht ausschließlich in
    // der csproj; jede zweite Stelle waere eine Stelle, an der sie irgendwann abweicht — genau das
    // ist beim ersten Versuch passiert (Code 1.1.0, Paket 1.0.0).
    public static readonly string Version =
        System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.0.0";

    private static async Task<int> Main(string[] args)
    {
        // Letzte Sicherung: ein Werkzeug, das beim Kunden mit einer .NET-Stapelüberwachung
        // abbricht, sagt dem Techniker davor nichts und sieht aus wie ein kaputtes Programm.
        // Die vollständige Ausnahme geht ins Protokoll, auf den Bildschirm kommt ein Satz.
        try
        {
            return await RunAsync(args);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Abbruch: {ex.Message}");
            Config.Log($"Unbehandelter Fehler: {ex}");
            return 9;
        }
    }

    private static async Task<int> RunAsync(string[] args)
    {
        // Updater-Lauf (Updater.cs): eine Kopie dieser EXE außerhalb des Programmordners installiert
        // das neue Paket und prüft danach die Gesundheit. Vor allem anderen, ohne Konsole.
        if (args.Length > 0 && args[0] == "--update-run") return await Updater.RunInstallerAsync(args[1..]);
        // Deinstallation per Befehl (2.7, SelfUninstall.cs): die entkoppelte Kopie aus der
        // geplanten Aufgabe. Ebenso vor allem anderen und ohne Konsole.
        if (args.Length > 0 && args[0] == "--uninstall-run") return await SelfUninstall.RunAsync(args[1..]);

        // Prüft ein Paket genau so, wie der Updater es vor einer Installation prüft — zum Nachsehen
        // nach dem Signieren (agent/release/build-signed.ps1). Rückgabe 0 = würde angenommen.
        if (args.Length == 2 && args[0] == "--verify-package")
        {
            var verdict = Updater.VerifyAuthenticode(Path.GetFullPath(args[1]));
            Console.WriteLine(verdict.Length == 0 ? "in Ordnung" : verdict);
            return verdict.Length == 0 ? 0 : 1;
        }

        var options = Options.Parse(args);

        // Als Dienst gestartet: sofort beim Dienstmanager melden, bevor irgendetwas die Konsole
        // anfasst. Ein Dienst hat keine Konsole — Console.OutputEncoding wirft dann eine
        // IOException, der Prozess endet, und der Dienstmanager meldet 1053 "antwortete nicht
        // rechtzeitig" (so geschehen beim ersten Start von 2.0.1 auf dem Test-PC).
        if (options.Mode is Mode.Service)
        {
            var url = options.ServerUrl.Length > 0 ? options.ServerUrl : Config.ServerUrl;
            return AgentServiceHost.RunAsService(url);
        }

        try { Console.OutputEncoding = Encoding.UTF8; } catch { /* keine Konsole (z.B. Aufgabenplanung ohne Fenster) */ }
        if (options.ShowHelp)
        {
            PrintHelp();
            return 0;
        }

        // Die Serveradresse kommt aus der Registry (vom MSI gesetzt) und laesst sich pro Aufruf
        // ueberschreiben — praktisch beim Testen gegen eine andere Umgebung.
        var serverUrl = options.ServerUrl.Length > 0 ? options.ServerUrl : Config.ServerUrl;

        // Betriebsarten, die mit dem Server sprechen. Alles davon braucht eine Serveradresse;
        // ohne sie waere jeder Versuch ein Fehlschlag mit unklarer Ursache.
        if (options.Mode is not Mode.Collect)
        {
            if (options.Mode is Mode.Status)
            {
                Modes.PrintStatus(serverUrl);
                return 0;
            }
            if (options.Mode is Mode.RemoveTasks) return Modes.Teardown();
            // Vor der Pruefung auf die Serveradresse: entfernt wird auch dann, wenn in der
            // Registry schon nichts mehr steht.
            // serverUrl wird mitgegeben, aber nicht vorausgesetzt: die Abmeldung beim Server
            // (AP-5) ist eine Hoeflichkeit mit 5 s Zeitlimit, kein Schritt, ohne den nicht
            // deinstalliert werden koennte. Ist nichts hinterlegt, entfaellt sie stillschweigend.
            if (options.Mode is Mode.Uninstall) return await Modes.UninstallAsync(options.Quiet, serverUrl);
            // Braucht weder Serveradresse noch Credential: liest nur die Statusdatei.
            if (options.Mode is Mode.Tray) return Tray.Run();

            if (serverUrl.Length == 0)
            {
                // Ins Protokoll, nicht nur auf stderr. Genau dieser Zweig hat bei der ersten echten
                // Installation zugeschlagen — die Einrichtung lief aus dem MSI heraus, bevor der
                // Installer die Registry geschrieben hatte — und hinterliess keine einzige Spur.
                Config.Log("Abbruch: keine Serveradresse (weder als Argument noch in der Registry).");
                Console.Error.WriteLine("Keine Serveradresse. Entweder --server https://doku.emha.app angeben");
                Console.Error.WriteLine("oder das MSI-Paket installieren, das sie in der Registry hinterlegt.");
                return 2;
            }

            switch (options.Mode)
            {
                case Mode.ServiceConsole:
                    return await AgentServiceHost.RunInConsoleAsync(serverUrl);
                case Mode.Enroll:
                    return await Modes.EnrollAsync(options.EnrollToken, serverUrl, options.EnrollFile);
                case Mode.Metrics:
                    return await Modes.SendMetricsAsync(serverUrl);
                case Mode.Setup:
                {
                    // Doppelklick auf die MSI aus doku: kein ENROLLMENT_TOKEN, aber der Token steckt
                    // im Dateinamen (Core/EnrollToken.FromFileName). Ein ausdruecklich uebergebener
                    // Token hat immer Vorrang.
                    var token = options.EnrollToken;
                    if (token.Length == 0 && options.EnrollFile.Length == 0 && options.MsiPath.Length > 0
                        && Config.ReadEnrollmentToken().Length == 0)
                    {
                        token = Core.EnrollToken.FromFileName(options.MsiPath);
                        if (token.Length > 0) Config.Log("Enrollment-Token aus dem Dateinamen des Installationspakets gelesen.");
                    }
                    return await Modes.SetupAsync(serverUrl, options.MetricsMinutes, token, options.EnrollFile);
                }
            }
        }

        var export = CollectAll(options);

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

        // --upload: dieselben Daten zusaetzlich direkt an emha.app. Die Datei wird trotzdem
        // geschrieben — geht die Uebertragung schief, hat man sie wenigstens noch von Hand.
        if (options.Mode == Mode.Upload)
        {
            Log(options, "");
            return await Modes.UploadInventoryAsync(export, serverUrl);
        }

        Log(options, "");
        Log(options, "Weiter in doku: Kunde öffnen → Import → diese Datei hochladen.");

        // Exitcode 0 auch dann, wenn einzelne Module gescheitert sind: eine Teilmenge ist ein
        // brauchbares Ergebnis, und der Export sagt selbst, was gefehlt hat. Nur ein Lauf ohne
        // jedes Ergebnis ist ein echter Fehlschlag.
        return export.Collector.Modules.Any(m => m.Status == "ok") ? 0 : 3;
    }

    // Alles sammeln — von der CLI (Datei/Upload), vom Dienst (tägliches Inventar) und vom
    // Befehl RUN_INVENTORY gleichermaßen benutzt. Eine Quelle für dieselbe Frage.
    internal static ExportRoot CollectAll(Options options)
    {
        var export = new ExportRoot();
        export.Collector.Version = Version;
        export.Collector.CollectedAt = DateTime.UtcNow.ToString("o");
        export.Collector.RanAsAdmin = Config.IsElevated();

        Log(options, $"{Brand.Name} Collector {Version}");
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

        // Seit 2.8: Grundschutz-Felder (lokale Admins, RDP/NLA, SMBv1, Manipulationsschutz,
        // Firewall-Profile, Bildschirmsperre) — einmal je Inventarlauf, nur lesend, unter 5 s.
        if (options.Skip.Contains("security"))
            Skip(export, options, "Grundschutz", "übersprungen (--skip security)");
        else
        {
            var notes = "";
            Step(export, options, "Grundschutz", () =>
            {
                (export.Security, notes) = SecurityCollector.Collect();
                return 1;
            });
            // Was einzeln gefehlt hat (Feld null), steht wie bei den anderen Quellen im Export.
            if (notes.Length > 0 && export.Collector.Modules.LastOrDefault() is { Name: "Grundschutz", Status: "ok" } m)
            {
                m.Detail = notes;
                Log(options, $"            {notes}");
            }
        }

        // Seit 2.9: Inventar-Tiefe (Prozessor, Speicherriegel, Platten, Adapter, BIOS, TPM, Secure Boot,
        // Akku, Monitore, USB, Entra ID, Betriebssystem-Details, letzte Anmeldung) — nur lesend, jeder Teil
        // einzeln fehlertolerant, höchstens zehn Sekunden. Was fehlte, steht im Block (notes) und hier.
        if (options.Skip.Contains("hardware"))
            Skip(export, options, "Hardware", "übersprungen (--skip hardware)");
        else
        {
            var missing = "";
            Step(export, options, "Hardware", () =>
            {
                var (hw, parts) = HardwareCollector.Collect();
                export.Hardware = hw;
                missing = string.Join("; ", hw.Notes.Select(n => $"{n.Key}: {n.Value}"));
                return parts;
            });
            if (missing.Length > 0 && export.Collector.Modules.LastOrDefault() is { Name: "Hardware", Status: "ok" } m)
            {
                m.Detail = missing.Length <= 1000 ? missing : missing[..1000] + "…";
                Log(options, $"            {m.Detail}");
            }
        }

        if (options.PublicIp)
            Step(export, options, "Öffentliche IP", () =>
            {
                export.Network.PublicIp = LookupPublicIp();
                return export.Network.PublicIp.Length > 0 ? 1 : 0;
            });
        else
            Skip(export, options, "Öffentliche IP", "nicht angefordert (--public-ip)");

        return export;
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
        // Der geplante naechtliche Lauf schreibt bewusst NICHT neben die EXE. Dort landete
        // bisher jede Nacht eine weitere Inventardatei in C:\Program Files\EMHA\Collector —
        // mit vollem Inventar (Benutzer, Computer, DHCP, DNS), von niemandem aufgeraeumt, und
        // beim Deinstallieren blieb der Stapel liegen, weil der Installer fremde Dateien in
        // seinem Verzeichnis nicht anfasst.
        //
        // Unter ProgramData liegen sie im selben Ordner wie die uebrigen Daten des Collectors:
        // nur fuer SYSTEM und Administratoren lesbar, und beim Entfernen gehen sie mit.
        if (options.Mode == Mode.Upload)
        {
            Config.EnsureDataDir();
            PruneExports(Config.DataDir);
            return Path.Combine(Config.DataDir, DefaultFileName(hostname));
        }

        // Ein Lauf von Hand legt die Datei weiterhin dort ab, wo das Programm liegt — wer sie
        // hochladen will, sucht sie genau dort und nicht in einem geschuetzten Systemordner.
        return Path.Combine(AppContext.BaseDirectory, DefaultFileName(hostname));
    }

    // Die letzten sieben genuegen, um einen Fehlschlag von vorletzter Woche noch nachzusehen.
    // Ohne Begrenzung waechst der Ordner mit jeder Nacht weiter, und zwar um ein Vollinventar.
    private static void PruneExports(string dir)
    {
        try
        {
            var old = Directory.GetFiles(dir, "emha-export-*.json")
                .OrderByDescending(f => f)
                .Skip(6);
            foreach (var file in old)
            {
                try { File.Delete(file); } catch { }
            }
        }
        catch
        {
            // Aufraeumen ist Beiwerk. Scheitert es, wird trotzdem geschrieben.
        }
    }

    private static string DefaultFileName(string hostname)
    {
        var safe = new string((hostname.Length > 0 ? hostname : "unbekannt")
            .Select(c => char.IsLetterOrDigit(c) || c == '-' ? c : '-').ToArray());
        return $"emha-export-{safe}-{DateTime.Now:yyyyMMdd-HHmmss}.json";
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
            {Brand.Name} Collector {Version}

            Sammelt die Inventardaten eines Windows-Systems für emha.app.

            Betriebsarten:
              (ohne Angabe)    Sammeln und als JSON-Datei ablegen. Braucht keine Registrierung
                               und keine Netzwerkverbindung.
              --setup          Einmalige Einrichtung: registrieren, Dienst "{Brand.Name} Agent" anlegen
                               und starten. Das ist der Normalfall nach der Installation.
              --service        Als Windows-Dienst laufen (wird vom Dienstmanager aufgerufen):
                               Heartbeat, Befehle, Messwerte, tägliches Inventar.
              --service-console  Dieselbe Schleife im Vordergrund, zum Zusehen und Testen.
              --enroll [token] Nur registrieren. Ohne Angabe wird der Token aus der Registry
                               gelesen (vom MSI-Paket gesetzt). Mit --setup kombinierbar.
              --enroll-file <Pfad>
                               Token aus einer Datei lesen; die Datei wird danach gelöscht.
                               Der Token steht so weder in der Prozessliste noch in HKLM.
              --metrics        Messwerte sammeln und senden. Läuft normalerweise als geplante
                               Aufgabe im Fünf-Minuten-Takt.
              --upload         Vollinventar sammeln, als Datei ablegen UND senden.
              --status         Zeigen, was eingerichtet ist.
              --tray           Symbol in der Taskleiste anzeigen, das den Verbindungszustand
                               meldet. Startet automatisch bei der Anmeldung.
              --verify-package <Datei>
                               Signatur eines Installationspakets pruefen, wie es der
                               Selbstupdater vor der Installation tut.
              --remove-tasks   Geplante Aufgaben wieder entfernen.
              --uninstall      Alles entfernen: Aufgaben, Credential, Warteschlange, Protokoll
                               und Registrierungseintraege. Ruft der Installer beim
                               Deinstallieren selbst auf.

            Optionen:
              --server <url>     Serveradresse übersteuern. Standard: aus der Registry.
              --interval <min>   Takt der Messwerte bei --setup. Standard: 5.
              --out <Pfad>       Zieldatei oder Zielordner. Standard: neben der EXE.
              --skip <Liste>     Quellen auslassen: ad, dhcp, dns, hyperv, printers, security, hardware
              --public-ip        Öffentliche IP über api.ipify.org ermitteln.
                                 Standard aus — das ist die einzige ausgehende Verbindung
                                 neben der zu emha.app selbst.
              --quiet            Keine Ausgabe außer Fehlern.
              --help             Diese Hilfe.

            Hinweise:
              Als Administrator ausführen. Ohne erhöhte Rechte fehlen Rollen-, AD- und
              Druckerdaten, und die geplanten Aufgaben lassen sich nicht anlegen.

              Auf einem Domain Controller liefert der Lauf am meisten: Benutzer, Computer,
              DHCP, DNS und Hyper-V auf einmal. Auf einem einzelnen PC beschreibt er nur
              diesen PC — das ist beabsichtigt.

              Es werden keine Passwörter, Hashes oder Schlüssel gelesen.
            """);
    }

    internal enum Mode { Collect, Upload, Enroll, Metrics, Setup, Status, RemoveTasks, Uninstall, Tray, Service, ServiceConsole }

    internal sealed class Options
    {
        public Mode Mode { get; private set; } = Mode.Collect;
        public string? OutPath { get; private set; }
        public string ServerUrl { get; private set; } = "";
        public string EnrollToken { get; private set; } = "";
        public string EnrollFile { get; private set; } = "";
        public string MsiPath { get; private set; } = "";
        public int MetricsMinutes { get; private set; } = 5;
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
                    case "--setup":
                        o.Mode = Mode.Setup;
                        break;
                    case "--enroll":
                        // Mit --setup zusammen (egal in welcher Reihenfolge) bleibt es die
                        // Einrichtung — mit diesem Token. Bis 2.6 gewann das letzte Argument.
                        if (o.Mode != Mode.Setup) o.Mode = Mode.Enroll;
                        // Der Token ist optional: ohne ihn wird der aus der Registry genommen.
                        // Deshalb nur dann als Wert lesen, wenn das nächste Argument keine
                        // weitere Option ist.
                        if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
                            o.EnrollToken = args[++i];
                        break;
                    case "--msi-path" when i + 1 < args.Length:
                        o.MsiPath = args[++i];
                        break;
                    case "--enroll-file" when i + 1 < args.Length:
                        if (o.Mode != Mode.Setup) o.Mode = Mode.Enroll;
                        o.EnrollFile = args[++i];
                        break;
                    case "--metrics":
                        o.Mode = Mode.Metrics;
                        break;
                    case "--upload":
                        o.Mode = Mode.Upload;
                        break;
                    case "--status":
                        o.Mode = Mode.Status;
                        break;
                    case "--remove-tasks":
                        o.Mode = Mode.RemoveTasks;
                        break;
                    case "--uninstall":
                        o.Mode = Mode.Uninstall;
                        break;
                    case "--tray":
                        o.Mode = Mode.Tray;
                        break;
                    case "--service":
                        o.Mode = Mode.Service;
                        break;
                    case "--service-console":
                        o.Mode = Mode.ServiceConsole;
                        break;
                    case "--server" when i + 1 < args.Length:
                        // AP-3: derselbe https-Zwang wie für den Registry-Wert. Abgelehnt heißt
                        // leer — dann greift der Zweig "keine Serveradresse" weiter unten mit
                        // seiner verständlichen Meldung, und der Grund steht im Protokoll.
                        o.ServerUrl = Config.NormalizeServerUrl(args[++i], "--server");
                        break;
                    case "--interval" when i + 1 < args.Length:
                        if (int.TryParse(args[++i], out var minutes) && minutes is >= 1 and <= 1440)
                            o.MetricsMinutes = minutes;
                        break;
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
