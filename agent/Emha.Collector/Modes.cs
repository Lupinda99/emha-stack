using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using Emha.Collector.Collectors;
using Emha.Collector.Model;

namespace Emha.Collector;

// Die Betriebsarten, die mit emha.app sprechen. Getrennt von Program.cs, weil dort das reine
// Sammeln und Schreiben steht — der Teil, der ohne jede Netzwerkverbindung funktioniert und
// deshalb auch weiterhin ohne Registrierung benutzbar bleiben soll.
[SupportedOSPlatform("windows")]
internal static class Modes
{
    private static readonly JsonSerializerOptions Json = new()
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    // --- Registrierung --------------------------------------------------------------------------
    //
    // Der Enrollment-Token ist nur der Eintrittsschein (Masterplan Kap. 49). Was danach bleibt, ist
    // ein Credential, das nur für dieses eine Gerät gilt. Der Token wird anschließend aus der
    // Registry entfernt.
    public static async Task<int> EnrollAsync(string explicitToken, string serverUrl)
    {
        if (Config.HasCredential())
        {
            Console.WriteLine("Bereits registriert. Zum erneuten Registrieren zuerst die Datei");
            Console.WriteLine($"  {Config.CredentialFile}");
            Console.WriteLine("löschen.");
            return 0;
        }

        var token = explicitToken.Length > 0 ? explicitToken : Config.ReadEnrollmentToken();
        if (token.Length == 0)
        {
            // Ins Protokoll, nicht nur auf stderr: aus dem MSI heraus laeuft die Einrichtung
            // unsichtbar im Hintergrund, und dann ist die Logdatei die einzige Spur. Genau dieser
            // Fall ist bei der ersten echten Installation eingetreten und war von aussen nicht
            // von "hat funktioniert" zu unterscheiden.
            Config.Log("Registrierung abgebrochen: kein Enrollment-Token (weder als Argument noch in der Registry).");
            Console.Error.WriteLine("Kein Enrollment-Token.");
            Console.Error.WriteLine("In doku unter Kunde -> Agent installieren einen Token erzeugen, dann:");
            Console.Error.WriteLine("  msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=emha_...");
            Console.Error.WriteLine("oder auf einem bereits installierten Rechner:");
            Console.Error.WriteLine("  EmhaCollector.exe --setup --enroll emha_...");
            return 2;
        }

        // Die roh gebaute Installationsdatei traegt einen Platzhalter statt eines Zugangs. Sie ist
        // in doku nirgends mehr verlinkt, laesst sich aber weiterhin von Hand besorgen — und dann
        // waere die Fehlermeldung ein nichtssagendes "Token ungueltig". Lieber hier benennen, was
        // wirklich los ist.
        if (token.StartsWith("emha_TOKENPLACEHOLDER", StringComparison.Ordinal))
        {
            Config.Log("Registrierung abgebrochen: Platzhalter statt Zugang — Rohdatei installiert.");
            Console.Error.WriteLine("Diese Installationsdatei enthaelt keinen Zugang, nur einen Platzhalter.");
            Console.Error.WriteLine("In doku unter Kunde -> Agent installieren die Datei fuer den richtigen");
            Console.Error.WriteLine("Standort herunterladen — dort steckt der Zugang bereits darin.");
            return 2;
        }

        var server = new ServerInfo();
        var network = new NetworkInfo();
        SystemCollector.Fill(server);
        // Auch das Netzwerk: IP und MAC gehoeren zu dem, was ein neu angelegtes Geraet von Anfang
        // an haben soll. Beides ist ohnehin in Sekundenbruchteilen ermittelt.
        try { NetworkCollector.Fill(server, network); } catch { }

        Console.WriteLine($"Registriere {server.Hostname} bei {serverUrl} …");
        var api = new ApiClient(serverUrl);
        var result = await api.EnrollAsync(token, network, server);

        if (!result.Ok)
        {
            Console.Error.WriteLine($"Registrierung fehlgeschlagen: {result.Error}");
            Config.Log($"Registrierung fehlgeschlagen: {result.Error}");

            // AP-1 (Sicherheitsbericht 1.8): endgültige Ablehnung → der Klartext-Token muss weg.
            // 401 heißt „Token ungültig, abgelaufen, widerrufen oder verbraucht", 403 „für dieses
            // Geraet gesperrt". In beiden Fällen wird aus diesem Token nie wieder eine
            // Registrierung; liegen bleibt er nur noch als lesbares Geheimnis in HKLM. Der
            // Installer laeuft mit Return="ignore" — ohne diese Zeilen blieb er nach einer
            // gescheiterten Verteilung unbegrenzt stehen.
            //
            // Bei allem anderen (kein Netz, 5xx, Zeitüberschreitung) bleibt er: dann ist der Token
            // in Ordnung, und der Dienst versucht es jede Minute erneut (AgentService.cs:59-67).
            var code = (int)result.Status;
            if (code == 401 || code == 403)
            {
                Console.Error.WriteLine("Dieser Zugangsschlüssel ist endgültig ungültig. In doku unter");
                Console.Error.WriteLine("Kunde -> Agent installieren ein neues Paket erzeugen.");
                Config.ClearEnrollmentToken($"endgültig abgelehnt, HTTP {code}");
            }
            return 3;
        }

        Config.SaveCredential(result.Credential);
        if (!Config.IsElevated())
        {
            Console.WriteLine("Hinweis: ohne Administratorrechte registriert — das Credential liegt");
            Console.WriteLine("ungeschützt durch Dateirechte (DPAPI schützt es weiterhin). Für den");
            Console.WriteLine("Regelbetrieb --setup als Administrator ausführen.");
        }
        Config.ClearEnrollmentToken("nach erfolgreicher Registrierung");
        Config.Log($"Registriert als {server.Hostname}, Gerät verknüpft: {result.DeviceLinked}");

        Console.WriteLine("Registrierung erfolgreich.");
        Console.WriteLine(result.DeviceLinked
            ? "Das Gerät wurde einem vorhandenen Eintrag in der Dokumentation zugeordnet."
            : "Noch keinem dokumentierten Gerät zugeordnet — das lässt sich in doku nachholen.");
        return 0;
    }

    // --- Messwerte -------------------------------------------------------------------------------
    public static async Task<int> SendMetricsAsync(string serverUrl)
    {
        var credential = Config.LoadCredential();
        if (credential.Length == 0)
        {
            Config.Log("Messwerte: kein Credential, überspringe");
            Console.Error.WriteLine("Nicht registriert. Zuerst --enroll ausführen.");
            return 2;
        }

        var payload = JsonSerializer.Serialize(MetricsCollector.Collect(), Json);
        var api = new ApiClient(serverUrl);

        // Zuerst Liegengebliebenes, dann das Aktuelle — sonst kämen die Messwerte in falscher
        // Reihenfolge an, und eine Störung sähe im Verlauf hinterher aus wie ein Sprung.
        var flushed = await Spool.FlushAsync(api, credential);

        var result = await api.SendMetricsAsync(credential, payload);
        if (!result.Ok)
        {
            Spool.Add("metrics", payload);
            Config.WriteStatus(false, ApiClient.Describe(result));
            Config.Log($"Messwerte: nicht zugestellt ({ApiClient.Describe(result)}), in Warteschlange ({Spool.Count()})");
            Console.Error.WriteLine($"Nicht zugestellt: {ApiClient.Describe(result)} — in Warteschlange gelegt.");
            return 4;
        }

        if (!ApiClient.WasStored(result))
        {
            var reason = ApiClient.ReasonOf(result) == "device_not_linked"
                ? "Verbindung steht, aber das Gerät ist in doku noch keinem Eintrag zugeordnet"
                : "Verbindung steht, die Werte wurden aber nicht gespeichert";
            Config.WriteStatus(false, reason);
            Config.Log($"Messwerte angenommen, aber nicht gespeichert: {ApiClient.ReasonOf(result)}");
            Console.WriteLine(reason + ".");
            Console.WriteLine("In doku unter Agenten zuordnen — danach kommen die Werte an.");
            // Kein Fehler im eigentlichen Sinn: der Lauf hat alles richtig gemacht, es fehlt eine
            // Entscheidung auf der anderen Seite.
            return 0;
        }

        Config.WriteStatus(true, "Messwerte gesendet");
        Config.Log($"Messwerte gesendet{(flushed > 0 ? $", zusätzlich {flushed} aus der Warteschlange" : "")}");
        Console.WriteLine("Messwerte gesendet." + (flushed > 0 ? $" {flushed} nachgeliefert." : ""));
        return 0;
    }

    // --- Vollinventar ----------------------------------------------------------------------------
    public static async Task<int> UploadInventoryAsync(ExportRoot export, string serverUrl)
    {
        var credential = Config.LoadCredential();
        if (credential.Length == 0)
        {
            Console.Error.WriteLine("Nicht registriert. Zuerst --enroll ausführen.");
            return 2;
        }

        var payload = JsonSerializer.Serialize(export, Json);
        var api = new ApiClient(serverUrl);
        var result = await api.SendInventoryAsync(credential, payload);

        if (!result.Ok)
        {
            Spool.Add("inventory", payload);
            Config.Log($"Inventar: nicht zugestellt ({ApiClient.Describe(result)}), in Warteschlange");
            Console.Error.WriteLine($"Nicht zugestellt: {ApiClient.Describe(result)} — in Warteschlange gelegt.");
            return 4;
        }

        Config.Log("Inventar gesendet");
        Console.WriteLine("Inventar übertragen. Es wartet in doku auf Prüfung.");
        return 0;
    }

    // --- Einrichtung ------------------------------------------------------------------------------
    //
    // Was nach der Installation einmal passieren muss: registrieren und die geplanten Aufgaben
    // anlegen. Bewusst ein eigener Aufruf statt einer Aktion im MSI-Paket — so lässt sich dasselbe
    // auch von Hand nachholen, wenn eine Verteilung schiefgegangen ist, und man sieht dabei zu.
    public static async Task<int> SetupAsync(string serverUrl, int metricsMinutes)
    {
        Config.Log($"Einrichtung gestartet (Version {Program.Version}, Server {serverUrl}, erhoehte Rechte: {Config.IsElevated()})");
        Console.WriteLine($"{Brand.Name} Collector {Program.Version} — Einrichtung");
        Console.WriteLine($"Server: {serverUrl}");
        Console.WriteLine();

        if (!Config.HasCredential())
        {
            var code = await EnrollAsync("", serverUrl);
            if (code != 0) return code;
        }
        else
        {
            Console.WriteLine("Bereits registriert.");
        }

        // Erst der Dienst. Läuft er, übernimmt er Messwerte und Inventar selbst; die geplanten
        // Aufgaben bleiben als Rückfallebene für den Fall, dass der Dienst nicht angelegt werden
        // kann (z.B. ohne erhöhte Rechte) — dann arbeitet das Gerät wie unter Version 1.x weiter.
        if (ServiceInstaller.Install(out var serviceError))
        {
            Console.WriteLine($"Dienst \"{Brand.Name} Agent\" eingerichtet und gestartet.");
            Config.Log("Dienst eingerichtet");
            ScheduledTasks.RemoveDataTasks();
            if (ScheduledTasks.InstallTrayOnly(out var trayError))
                Console.WriteLine("Taskleistensymbol eingerichtet.");
            else if (trayError.Length > 0)
                Console.WriteLine($"Taskleistensymbol nicht eingerichtet: {trayError}");
            return 0;
        }
        Console.WriteLine($"Dienst konnte nicht angelegt werden ({serviceError}) — Rückfall auf geplante Aufgaben.");
        Config.Log($"Dienst nicht angelegt: {serviceError}; Rückfall auf Aufgaben");

        if (ScheduledTasks.Install(metricsMinutes, out var error))
        {
            Console.WriteLine($"Geplante Aufgaben eingerichtet: Messwerte alle {metricsMinutes} Minuten, Inventar täglich.");
        }
        else
        {
            Console.Error.WriteLine($"Geplante Aufgaben konnten nicht eingerichtet werden: {error}");
            Config.Log($"Aufgaben nicht eingerichtet: {error}");
            return 5;
        }

        // Gleich einmal melden, statt bis zum ersten Takt zu warten — dann steht das Gerät sofort
        // in der Oberfläche und man sieht beim Einrichten, dass es funktioniert hat.
        await SendMetricsAsync(serverUrl);
        return 0;
    }

    public static int Teardown()
    {
        ServiceInstaller.Remove();
        ScheduledTasks.Remove();
        Console.WriteLine("Geplante Aufgaben entfernt. Das Credential bleibt bestehen —");
        Console.WriteLine($"zum vollständigen Entfernen: --uninstall (oder {Config.DataDir} löschen).");
        return 0;
    }

    // Alles wieder entfernen, was auf diesem Rechner angelegt wurde. Der Installer ruft das beim
    // Deinstallieren auf; von Hand geht es genauso.
    //
    // Der Installer allein reicht nicht: er kennt nur die Dateien, die er selbst kopiert hat.
    // Geplante Aufgaben, Credential, Warteschlange, Protokoll und die naechtlichen Inventardateien
    // entstehen erst im Betrieb. Ohne diesen Schritt blieb nach dem Deinstallieren ein Ordner
    // voller Inventardaten stehen, und drei Aufgaben feuerten weiter gegen eine EXE, die es nicht
    // mehr gab.
    //
    // Die Reihenfolge ist nicht beliebig:
    //   1. Symbol beenden — laeuft es weiter, haelt es die EXE offen und der Installer kann sie
    //      nicht loeschen; Windows verschiebt das Loeschen dann auf den naechsten Neustart.
    //   2. Aufgaben entfernen — sonst startet womoeglich mitten im Aufraeumen noch ein Lauf und
    //      legt gerade Geloeschtes wieder an.
    //   3. Abmelden, SOLANGE es noch ein Credential gibt (AP-5).
    //   4. Erst dann die Daten.
    //
    // Der Rueckgabewert ist immer 0. Eine Deinstallation, die an einer gesperrten Datei scheitert,
    // waere fuer den Anwender deutlich aergerlicher als ein Rest, der beim naechsten Mal mitgeht.
    public static async Task<int> UninstallAsync(bool quiet, string serverUrl)
    {
        void Report(string line) { if (!quiet) Console.WriteLine("  " + line); }

        if (!quiet) Console.WriteLine($"{Brand.Name} Collector wird entfernt:");

        // Der Dienst zuerst und sauber — er IST eine laufende Instanz dieser EXE; ihn per Kill zu
        // beenden ließe den Dienstmanager mit einem "unerwartet beendet" zurück.
        ServiceInstaller.Remove();
        Report("Dienst entfernt.");
        StopRunningInstances(Report);
        ScheduledTasks.Remove();
        Report("Geplante Aufgaben entfernt.");
        RemoveStrayExports(Report);
        await DeregisterAsync(serverUrl, Report);
        Config.RemoveDataDir(Report);
        Config.RemoveRegistry(Report);

        if (!quiet) Console.WriteLine("Fertig.");
        return 0;
    }

    // Dem Server sagen, dass dieses Geraet abgebaut wird (Sicherheitsbericht 1.19, AP-5).
    //
    // VOR Config.RemoveDataDir, weil genau dort das Credential liegt, mit dem wir uns ausweisen.
    // Danach waere die Abmeldung unmoeglich — und genau das war der Zustand: ein deinstallierter
    // Agent blieb 'active' in rmm_agents, bis der Offline-Check nach 30 Minuten einen Alarm
    // oeffnete. Aus "abgebaut" wurde dauerhaft "gestoert".
    //
    // Ein Fehlschlag ist KEIN Fehler: eine Deinstallation ohne Netz (Geraet bereits vom Kunden
    // abgeholt, Server nicht erreichbar) muss weiterhin sauber durchlaufen. Fuenf Sekunden sind
    // die Obergrenze; laenger darf niemand auf eine Hoeflichkeit warten.
    private static async Task DeregisterAsync(string serverUrl, Action<string> report)
    {
        if (serverUrl.Length == 0) { report("Abmeldung uebersprungen: keine Serveradresse."); return; }
        var credential = Config.LoadCredential();
        if (credential.Length == 0) { report("Abmeldung uebersprungen: nicht registriert."); return; }

        try
        {
            var api = new ApiClient(serverUrl);
            var ok = await api.DeregisterAsync(credential, TimeSpan.FromSeconds(5));
            report(ok
                ? "Beim Server abgemeldet."
                : "Abmeldung beim Server nicht moeglich (offline?) — in doku bleibt der Agent stehen und muss dort gesperrt werden.");
            Config.Log(ok ? "Beim Server abgemeldet (Deinstallation)" : "Abmeldung beim Server fehlgeschlagen (Deinstallation)");
        }
        catch (Exception ex)
        {
            report($"Abmeldung beim Server nicht moeglich: {ex.Message}");
        }
    }

    // Das Tray-Symbol laeuft dauerhaft in der Sitzung des angemeldeten Benutzers. Aus dem
    // Installer heraus laeuft dieser Aufruf als SYSTEM und darf es beenden.
    private static void StopRunningInstances(Action<string> report)
    {
        var self = Environment.ProcessId;
        var stopped = 0;
        try
        {
            foreach (var proc in Process.GetProcessesByName("EmhaCollector"))
            {
                using (proc)
                {
                    if (proc.Id == self) continue;
                    try
                    {
                        proc.Kill(entireProcessTree: true);
                        proc.WaitForExit(5000);
                        stopped++;
                    }
                    catch
                    {
                        // Schon beendet oder kein Zugriff — beides kein Grund abzubrechen.
                    }
                }
            }
        }
        catch (Exception ex)
        {
            report($"Laufende Instanzen konnten nicht geprueft werden: {ex.Message}");
            return;
        }
        report(stopped > 0 ? $"{stopped} laufende Instanz(en) beendet." : "Es lief keine Instanz.");
    }

    // Aufraeumen fuer Installationen aus der Zeit, als der naechtliche Lauf seine Inventardatei
    // noch neben die EXE legte. Dort sammelten sie sich unbegrenzt an, und der Installer haette
    // sie nicht angefasst — fremde Dateien in seinem Verzeichnis loescht er nicht.
    private static void RemoveStrayExports(Action<string> report)
    {
        try
        {
            var count = 0;
            foreach (var file in Directory.EnumerateFiles(AppContext.BaseDirectory, "emha-export-*.json"))
            {
                try { File.Delete(file); count++; } catch { }
            }
            if (count > 0) report($"{count} zurueckgebliebene Inventardatei(en) geloescht.");
        }
        catch (Exception ex)
        {
            report($"Inventardateien konnten nicht geprueft werden: {ex.Message}");
        }
    }

    public static void PrintStatus(string serverUrl)
    {
        Console.WriteLine($"{Brand.Name} Collector {Program.Version}");
        Console.WriteLine($"  Server            {(serverUrl.Length > 0 ? serverUrl : "nicht gesetzt")}");
        Console.WriteLine($"  Registriert       {(Config.HasCredential() ? "ja" : "nein")}");
        Console.WriteLine($"  Dienst {Brand.Name} Agent {(ServiceInstaller.Exists() ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Messwerte {(ScheduledTasks.Exists(ScheduledTasks.MetricsTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Inventar  {(ScheduledTasks.Exists(ScheduledTasks.InventoryTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Symbol    {(ScheduledTasks.Exists(ScheduledTasks.TrayTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Warteschlange     {Spool.Count()} Paket(e)");
        Console.WriteLine($"  Daten             {Config.DataDir}");
    }
}
