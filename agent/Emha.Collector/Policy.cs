using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace Emha.Collector;

// Die effektive Geräterichtlinie (Masterplan Kap. 61), so wie der Server sie in der
// Heartbeat-Antwort schickt. Der Agent kennt keine Vererbung — er bekommt fertige Werte.
//
// Wozu der Agent sie selbst noch einmal prüft (Kap. 109, "zwei unabhängige Ebenen"): der Server
// prüft beim Anlegen eines Befehls, ob die Richtlinie ihn erlaubt. Der Agent prüft es beim
// Ausführen ein zweites Mal gegen den Stand, den er zuletzt bekommen hat. Ein Befehl, der an der
// Serverprüfung vorbei in die Warteschlange gelangt (direkter Datenbankzugriff, Fehler in einer
// künftigen Route), scheitert damit trotzdem auf dem Gerät.
//
// Die Standardwerte sind die vorsichtigen und MÜSSEN mit doku/policies.js übereinstimmen: ein
// frisch installierter Agent, der noch keinen Heartbeat hatte, führt nichts aus, was die
// Richtlinie erst freischalten muss.
[SupportedOSPlatform("windows")]
internal static class Policy
{
    private static readonly object Gate = new();
    private static Dictionary<string, JsonElement> _values = new();
    private static string _raw = "";

    public static string PolicyFile => Path.Combine(Config.DataDir, "policy.json");

    private static readonly Dictionary<string, object> Defaults = new()
    {
        ["toolsEnabled"] = true,
        ["scriptsEnabled"] = false,
        ["terminalEnabled"] = false,
        ["filesAccess"] = "none",
        ["registryAccess"] = "none",
        ["softwareEnabled"] = false,
        ["remoteConsent"] = "user-consent-if-logged-in",
        ["patchMode"] = "scan",
        ["patchDay"] = "sat",
        ["patchHour"] = 22,
        ["patchHours"] = 4,
        ["rebootPolicy"] = "window",
        ["rebootDeadlineHours"] = 72,
        ["inventoryHour"] = 3,
        ["driverUpdates"] = "approve",
        ["featureUpdates"] = "allow",
        ["featureTarget"] = "25H2",
        ["lapsEnabled"] = false,
        ["lapsAccount"] = "emha-admin",
        ["lapsRotateDays"] = 30,
        ["bitlockerBackup"] = true,
        ["trayEnabled"] = true,
        ["userHelpEnabled"] = true,
        ["updateChannel"] = "stable",
        ["updateRing"] = 3,
        // 2.8, Signaturformat v1 §5: off | warn | enforce. Fehlt das Feld (Server vor H2), gilt off —
        // das Verhalten bis 2.7. Der Block "canary" (Köderdateien) hat keine Vorgabe hier: fehlt er,
        // ist die Funktion aus (Core/CanaryLogic.cs, CanaryConfig.Off).
        ["signedCommands"] = "off",
    };

    // Beim Dienststart: den zuletzt bekannten Stand laden, damit ein Neustart ohne Netz nicht
    // plötzlich mit Standardwerten weiterarbeitet (die für Skripte zwar sicher, für das
    // Wartungsfenster aber falsch wären).
    public static void Load()
    {
        try
        {
            if (File.Exists(PolicyFile)) Apply(File.ReadAllText(PolicyFile), persist: false);
        }
        catch (Exception ex)
        {
            Config.Log($"Richtlinie: gespeicherter Stand nicht lesbar — {ex.Message}");
        }
    }

    // Aus der Heartbeat-Antwort. Gespeichert wird nur bei einer Änderung.
    public static void Apply(string json, bool persist = true)
    {
        using var doc = JsonDocument.Parse(json);
        if (doc.RootElement.ValueKind != JsonValueKind.Object) return;
        var next = new Dictionary<string, JsonElement>();
        foreach (var p in doc.RootElement.EnumerateObject()) next[p.Name] = p.Value.Clone();
        var normalized = doc.RootElement.GetRawText();
        lock (Gate)
        {
            if (normalized == _raw) return;
            _values = next;
            _raw = normalized;
        }
        if (!persist) return;
        try
        {
            Config.EnsureDataDir();
            File.WriteAllText(PolicyFile, normalized, new UTF8Encoding(false));
            Config.Log("Richtlinie aktualisiert");
        }
        catch (Exception ex)
        {
            Config.Log($"Richtlinie: konnte nicht gespeichert werden — {ex.Message}");
        }
    }

    public static bool Bool(string key)
    {
        lock (Gate)
        {
            if (_values.TryGetValue(key, out var el) && el.ValueKind is JsonValueKind.True or JsonValueKind.False)
                return el.GetBoolean();
        }
        return Defaults.TryGetValue(key, out var d) && d is bool b && b;
    }

    public static string Text(string key)
    {
        lock (Gate)
        {
            if (_values.TryGetValue(key, out var el) && el.ValueKind == JsonValueKind.String) return el.GetString() ?? "";
        }
        return Defaults.TryGetValue(key, out var d) ? d as string ?? "" : "";
    }

    // Ein verschachtelter Block (z. B. "canary") als Kopie; default, wenn er fehlt.
    public static JsonElement Element(string key)
    {
        lock (Gate) return _values.TryGetValue(key, out var el) ? el.Clone() : default;
    }

    public static int Int(string key)
    {
        lock (Gate)
        {
            if (_values.TryGetValue(key, out var el) && el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var v)) return v;
        }
        return Defaults.TryGetValue(key, out var d) && d is int i ? i : 0;
    }

    // Erlaubt die Richtlinie diese Fähigkeit? level "full" verlangt bei Zugriffs-Einstellungen
    // (filesAccess, registryAccess) Vollzugriff, sonst reicht "read".
    public static bool Allows(string capability, string level = "")
    {
        if (string.IsNullOrEmpty(capability)) return true;
        // Windows Update: "off" heißt nicht verwalten; installieren automatisch nur mit approve/auto
        // (dieselbe Regel wie policies.js allows()).
        if (capability == "patchMode")
        {
            var mode = Text("patchMode");
            return level == "install" ? mode is "approve" or "auto" : mode.Length > 0 && mode != "off";
        }
        if (Defaults.TryGetValue(capability, out var d) && d is bool) return Bool(capability);
        var v = Text(capability);
        if (v.Length == 0 || v == "none") return false;
        return level != "full" || v == "full";
    }

    // Kap. 90/94: liegt "jetzt" (Ortszeit des Geräts) im Wartungsfenster?
    public static bool InMaintenanceWindow(DateTime localNow)
    {
        var day = Text("patchDay");
        var start = Int("patchHour");
        var hours = Math.Max(1, Int("patchHours"));
        for (var back = 0; back <= 1; back++)
        {
            var d = localNow.Date.AddDays(-back);
            var dayOk = day == "daily" || DayName(d.DayOfWeek) == day;
            if (!dayOk) continue;
            var begin = d.AddHours(start);
            if (localNow >= begin && localNow < begin.AddHours(hours)) return true;
        }
        return false;
    }

    private static string DayName(DayOfWeek d) => d switch
    {
        DayOfWeek.Monday => "mon", DayOfWeek.Tuesday => "tue", DayOfWeek.Wednesday => "wed",
        DayOfWeek.Thursday => "thu", DayOfWeek.Friday => "fri", DayOfWeek.Saturday => "sat", _ => "sun",
    };
}
