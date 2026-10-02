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
    //
    // Seit 2.7 kann der Token auch aus einer Datei kommen (--enroll-file <pfad>): die Datei wird
    // gelesen und sofort gelöscht (Core/EnrollToken.cs). Scheitert die Registrierung nur
    // vorübergehend (kein Netz, 429, 5xx), wird ein von Hand übergebener Token DPAPI-geschützt im
    // Datenordner weitergeführt, und der Dienst versucht es mit wachsender Pause erneut.
    public static async Task<int> EnrollAsync(string explicitToken, string serverUrl, string tokenFile = "")
    {
        if (Config.HasCredential())
        {
            Console.WriteLine("Bereits registriert. Zum erneuten Registrieren zuerst die Datei");
            Console.WriteLine($"  {Config.CredentialFile}");
            Console.WriteLine("löschen.");
            if (tokenFile.Length > 0)
            {
                // Auch dann nicht liegen lassen — die Datei ist ein Geheimnis.
                Core.EnrollToken.ReadAndDelete(tokenFile, out _, out var delErr);
                if (delErr.Length > 0) Config.Log($"ACHTUNG: Token-Datei {tokenFile} konnte nicht gelöscht werden — {delErr}");
            }
            return 0;
        }

        var handed = explicitToken;
        if (tokenFile.Length > 0)
        {
            var fromFile = Core.EnrollToken.ReadAndDelete(tokenFile, out var fileError, out var deleteError);
            if (deleteError.Length > 0)
                Config.Log($"ACHTUNG: Token-Datei {tokenFile} konnte NICHT gelöscht werden — {deleteError}. Von Hand entfernen.");
            if (fromFile is null)
            {
                Config.Log($"Registrierung abgebrochen: {fileError}");
                Console.Error.WriteLine($"Token-Datei: {fileError}");
                return 2;
            }
            Config.Log("Enrollment-Token aus Datei gelesen, Datei gelöscht.");
            handed = fromFile;
        }

        var token = handed.Length > 0 ? handed : Config.ReadEnrollmentToken();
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
                Config.SaveEnrollState(new Core.RetryState());
            }
            else
            {
                // Vorübergehend (2.7): ein von Hand übergebener Token wird weitergeführt, damit der
                // Dienst die Registrierung nachholen kann. Der Registry-Wert bleibt ohnehin stehen.
                if (handed.Length > 0) Config.SavePendingToken(handed);
                var state = Config.LoadEnrollState();
                var delay = Core.Backoff.Enrollment(state.Failures + 1, result.RetryAfter);
                state.Failure(DateTime.UtcNow, delay, result.Error);
                Config.SaveEnrollState(state);
                Console.Error.WriteLine($"Der Dienst versucht es ab {state.NextAttemptUtc?.ToLocalTime():HH:mm} erneut.");
            }
            return 3;
        }

        Config.SaveCredential(result.Credential);
        // Neue Identität: ein Rückfall auf ein Credential der alten wäre falsch.
        Config.ForgetPreviousCredential();
        // 2.8: Agent-ID für signierte Befehle; die Kundennummer kommt mit dem nächsten Heartbeat.
        AgentIdentityStore.Enrolled(result.AgentId);
        Config.SaveEnrollState(new Core.RetryState());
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

    // Registrierung nachholen (Agent 2.7, Tiefen-Audit A8 Szenario 5 / P1-8).
    //
    // Bis 2.6 legte --setup bei gescheiterter Registrierung gar nichts an, und der Dienst wartete
    // nur auf ein Credential, das nie kam: stille Zombie-Installationen beim Massen-Rollout, wenn
    // die Ratenbremse des Servers um 8 Uhr morgens 429 lieferte. Jetzt versucht es der Dienst (bzw.
    // die geplante Aufgabe) selbst erneut, solange ein Token da ist — mit wachsender Pause
    // (1, 2, 4 … 60 min, Retry-After des Servers gilt), damit ein Rollout den Server nicht
    // zusätzlich flutet. Der Stand steht in der Statusdatei (Taskleistensymbol, --status).
    //
    // Rückgabe: 0 = jetzt registriert, 1 = noch nicht dran (Pause) oder kein Token, sonst der
    // Code von EnrollAsync.
    public static async Task<int> RetryEnrollmentAsync(string serverUrl)
    {
        if (Config.HasCredential()) return 0;
        var token = Config.ReadEnrollmentToken();
        // Kein Token, oder die Rohdatei mit Platzhalter: nichts nachzuholen (und nicht jede Minute
        // dieselbe Meldung ins Protokoll).
        if (token.Length == 0 || token.StartsWith("emha_TOKENPLACEHOLDER", StringComparison.Ordinal)) return 1;
        var state = Config.LoadEnrollState();
        if (!state.Due(DateTime.UtcNow))
        {
            Config.WriteStatus(false, PendingText(state));
            return 1;
        }
        Config.Log($"Registrierung wird nachgeholt (Versuch {state.Failures + 1})");
        var code = await EnrollAsync("", serverUrl);
        if (code != 0) Config.WriteStatus(false, PendingText(Config.LoadEnrollState()));
        return code;
    }

    public static string PendingText(Core.RetryState state)
    {
        if (!Config.HasEnrollmentToken())
            return "Nicht registriert — kein Zugangsschlüssel vorhanden, neu registrieren (--enroll oder --enroll-file)";
        var next = state.NextAttemptUtc is { } n ? $", nächster Versuch {n.ToLocalTime():HH:mm}" : "";
        var why = state.LastError.Length > 0 ? $": {state.LastError}" : "";
        return $"Registrierung ausstehend (Versuch {state.Failures}{next}){why}";
    }

    // --- Messwerte -------------------------------------------------------------------------------
    public static async Task<int> SendMetricsAsync(string serverUrl)
    {
        var credential = Config.LoadCredential();
        if (credential.Length == 0)
        {
            // Rückfallebene "geplante Aufgabe" (kein Dienst): auch hier wird die Registrierung
            // nachgeholt, solange ein Token da ist — mit derselben Pause wie im Dienst.
            if (await RetryEnrollmentAsync(serverUrl) == 0) credential = Config.LoadCredential();
        }
        if (credential.Length == 0)
        {
            Config.Log("Messwerte: kein Credential, überspringe");
            Console.Error.WriteLine("Nicht registriert. Zuerst --enroll ausführen.");
            return 2;
        }

        var payload = JsonSerializer.Serialize(MetricsCollector.Collect(), Json);
        var api = new ApiClient(serverUrl);

        // Zuerst Liegengebliebenes, dann das Aktuelle — sonst kämen die Messwerte in falscher
        // Reihenfolge an, und eine Störung sähe im Verlauf hinterher aus wie ein Sprung. Seit 2.7
        // gilt das streng: bleibt vorne etwas liegen (Retry-After, kein Netz), stellt sich das
        // aktuelle Paket hinten an, statt vorbeizulaufen.
        var flush = await Spool.FlushAsync(api, credential);
        var flushed = flush.Sent;
        if (flush.Remaining > 0)
        {
            Spool.Add("metrics", payload);
            var next = Spool.NextAttemptUtc is { } n ? $", nächster Versuch {n.ToLocalTime():HH:mm}" : "";
            Config.WriteStatus(false, $"Messwerte warten im Postausgang ({Spool.Count()}{next})");
            Console.Error.WriteLine($"Postausgang wartet ({Spool.Count()} Pakete{next}) — Messwerte hinten angestellt.");
            return 4;
        }

        var result = await api.SendMetricsAsync(credential, payload);
        if (!result.Ok)
        {
            // 4xx außer 401/403/410/429 heißt: dieses Paket wird nie angenommen — nicht ablegen.
            if (Core.OutboxPolicy.Classify((int)result.Status) != Core.OutboxDecision.Drop)
            {
                Spool.Add("metrics", payload);
                Spool.NoteFailure(result);
            }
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
            if (Core.OutboxPolicy.Classify((int)result.Status) == Core.OutboxDecision.Drop)
            {
                Config.Log($"Inventar: endgültig abgelehnt ({ApiClient.Describe(result)}) — nicht in die Warteschlange");
                Console.Error.WriteLine($"Abgelehnt: {ApiClient.Describe(result)}");
                return 4;
            }
            Spool.Add("inventory", payload);
            Spool.NoteFailure(result);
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
    //
    // Seit 2.7 wird der Dienst AUCH DANN angelegt, wenn die Registrierung scheitert (Tiefen-Audit
    // A8, Szenario 5): er holt sie selbst nach (RetryEnrollmentAsync). Nur ein Platzhalter-Token
    // (Rohdatei installiert) bricht weiterhin ab — dort gibt es nichts nachzuholen.
    public static async Task<int> SetupAsync(string serverUrl, int metricsMinutes, string token = "", string tokenFile = "")
    {
        Config.Log($"Einrichtung gestartet (Version {Program.Version}, Server {serverUrl}, erhoehte Rechte: {Config.IsElevated()})");
        Console.WriteLine($"{Brand.Name} Collector {Program.Version} — Einrichtung");
        Console.WriteLine($"Server: {serverUrl}");
        Console.WriteLine();

        var enrollCode = 0;
        if (!Config.HasCredential())
        {
            enrollCode = await EnrollAsync(token, serverUrl, tokenFile);
            if (enrollCode != 0)
            {
                if (Config.ReadEnrollmentToken().StartsWith("emha_TOKENPLACEHOLDER", StringComparison.Ordinal)) return enrollCode;
                var pending = PendingText(Config.LoadEnrollState());
                Config.WriteStatus(false, pending);
                Console.WriteLine($"{pending}. Der Dienst wird trotzdem eingerichtet und holt die Registrierung nach.");
                Config.Log($"Registrierung gescheitert (Code {enrollCode}) — Dienst wird trotzdem eingerichtet");
            }
        }
        else
        {
            Console.WriteLine("Bereits registriert.");
            if (tokenFile.Length > 0)
            {
                Core.EnrollToken.ReadAndDelete(tokenFile, out _, out var delErr);
                if (delErr.Length > 0) Config.Log($"ACHTUNG: Token-Datei {tokenFile} konnte nicht gelöscht werden — {delErr}");
            }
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
            return enrollCode;   // 2.7: ungleich 0 = Registrierung steht noch aus, der Dienst holt sie nach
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
        if (Config.HasCredential()) await SendMetricsAsync(serverUrl);
        return enrollCode;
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
        // 2.8: Köderdateien liegen außerhalb des Datenordners (Dokumente) — vorher wegräumen, solange
        // canary.json noch sagt, welche es sind.
        Tools.CanaryTools.RemoveAll(Report);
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
    internal static void StopRunningInstances(Action<string> report)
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
        Console.WriteLine($"  Registriert       {(Config.HasCredential() ? "ja" : Config.HasEnrollmentToken() ? "nein — " + PendingText(Config.LoadEnrollState()) : "nein")}");
        Console.WriteLine($"  Vorh. Credential  {(Config.LoadPreviousCredential() is { } p ? $"abgelöst {p.RetiredAtUtc.ToLocalTime():dd.MM. HH:mm} (Rückfall bis 48 h)" : "—")}");
        Console.WriteLine($"  Dienst {Brand.Name} Agent {(ServiceInstaller.Exists() ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Messwerte {(ScheduledTasks.Exists(ScheduledTasks.MetricsTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Inventar  {(ScheduledTasks.Exists(ScheduledTasks.InventoryTask) ? "eingerichtet" : "fehlt")}");
        Console.WriteLine($"  Aufgabe Symbol    {(ScheduledTasks.Exists(ScheduledTasks.TrayTask) ? "eingerichtet" : "fehlt")}");
        var pause = Spool.NextAttemptUtc is { } n && n > DateTime.UtcNow ? $", angehalten bis {n.ToLocalTime():HH:mm}" : "";
        Console.WriteLine($"  Warteschlange     {Spool.Count()} Paket(e){pause}, {Spool.ResultCount()} Ergebnis(se)");
        Policy.Load();
        Console.WriteLine($"  Signaturen        {Signing.Describe()}");
        Console.WriteLine($"  Köderdateien      {Tools.CanaryTools.Describe()}");
        Console.WriteLine($"  Daten             {Config.DataDir}");
    }
}
