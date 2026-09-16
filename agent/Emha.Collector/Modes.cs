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
            return 3;
        }

        Config.SaveCredential(result.Credential);
        if (!Config.IsElevated())
        {
            Console.WriteLine("Hinweis: ohne Administratorrechte registriert — das Credential liegt");
            Console.WriteLine("ungeschützt durch Dateirechte (DPAPI schützt es weiterhin). Für den");
            Console.WriteLine("Regelbetrieb --setup als Administrator ausführen.");
        }
        Config.ClearEnrollmentToken();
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
        Console.WriteLine($"EMHA Collector {Program.Version} — Einrichtung");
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
        ScheduledTasks.Remove();
        Console.WriteLine("Geplante Aufgaben entfernt. Das Credential bleibt bestehen —");
        Console.WriteLine($"zum vollständigen Entfernen: {Config.DataDir} löschen.");
        return 0;
    }

    public static void PrintStatus(string serverUrl)
    {
        Console.WriteLine($"EMHA Collector {Program.Version}");
        Console.WriteLine($"  Server            {(serverUrl.Length > 0 ? serverUrl : "nicht gesetzt")}");
        Console.WriteLine($"  Registriert       {(Config.HasCredential() ? "ja" : "nein")}");
        Console.WriteLine($"  Aufgabe Messwerte {(ScheduledTasks.Exists(ScheduledTasks.MetricsTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Inventar  {(ScheduledTasks.Exists(ScheduledTasks.InventoryTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Symbol    {(ScheduledTasks.Exists(ScheduledTasks.TrayTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Warteschlange     {Spool.Count()} Paket(e)");
        Console.WriteLine($"  Daten             {Config.DataDir}");
    }
}
