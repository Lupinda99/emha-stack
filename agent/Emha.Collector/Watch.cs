using System.Text.Json;

namespace Emha.Collector;

// Welche Dienste und Prozesse der Server beobachtet haben will (Heartbeat-Antwort "watch").
// Die Liste kommt aus den Checks des Kunden (service_running, process_running); der Agent meldet
// ihren Zustand mit den Messwerten. Nur im Speicher: nach einem Neustart kommt sie mit dem ersten
// Heartbeat wieder, und bis dahin fehlt in einem Messwertpaket eben die Beobachtung.
internal static class Watch
{
    private static readonly object Gate = new();
    private static List<string> _services = new();
    private static List<string> _processes = new();

    public static void Apply(JsonElement watch)
    {
        var services = Read(watch, "services");
        var processes = Read(watch, "processes");
        lock (Gate)
        {
            _services = services;
            _processes = processes;
        }
    }

    public static (List<string> Services, List<string> Processes) Current()
    {
        lock (Gate) return (_services.ToList(), _processes.ToList());
    }

    private static List<string> Read(JsonElement obj, string name)
    {
        var list = new List<string>();
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(name, out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        foreach (var e in arr.EnumerateArray())
        {
            var s = e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
            // Dieselbe Namensregel wie für Dienste im Befehlskatalog; Prozessnamen dürfen zusätzlich
            // Leerzeichen enthalten. Mehr als 50 je Art braucht kein Check.
            if (s.Length is > 0 and <= 100 && s.IndexOfAny(new[] { '\\', '/', '"', '\0' }) < 0) list.Add(s);
            if (list.Count >= 50) break;
        }
        return list;
    }
}
