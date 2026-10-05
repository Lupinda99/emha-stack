using System.Management;

namespace Emha.Collector;

// Dünne Hülle um WMI. Zwei Gründe, warum das nicht direkt in den Collectors steht:
//
// 1. Zeitlimit. Eine WMI-Abfrage kann auf einem belasteten oder kaputten System praktisch ewig
//    hängen (Win32_Product ist berüchtigt, aber auch andere Provider blockieren gelegentlich).
//    Ein Werkzeug, das der Techniker beim Kunden startet und das dann einfach steht, ist
//    schlimmer als eines, das eine Teilmenge liefert und sagt, was gefehlt hat.
//
// 2. Namespace-Verfügbarkeit. root\MicrosoftDNS, root\Microsoft\Windows\DHCP und
//    root\virtualization\v2 existieren nur, wenn die jeweilige Rolle installiert ist. Das ist der
//    Normalfall und kein Fehler — deshalb wird sauber zwischen "gibt es hier nicht" und "ging
//    schief" unterschieden.
internal static class Wmi
{
    private static readonly TimeSpan QueryTimeout = TimeSpan.FromSeconds(45);

    public static bool NamespaceExists(string ns)
    {
        try
        {
            var scope = new ManagementScope(ns);
            scope.Connect();
            return scope.IsConnected;
        }
        catch
        {
            return false;
        }
    }

    public static IEnumerable<ManagementObject> Query(string query, string ns = @"root\cimv2") => Query(query, ns, QueryTimeout);

    // Mit eigener Zeitgrenze (Inventar-Tiefe 2.9: je Abfrage wenige Sekunden statt 45).
    public static IEnumerable<ManagementObject> Query(string query, string ns, TimeSpan timeout)
    {
        var scope = new ManagementScope(ns);
        scope.Connect();

        // Voll qualifiziert: System.IO.EnumerationOptions heißt genauso und ist über die impliziten
        // Usings ebenfalls im Sichtbereich.
        var options = new System.Management.EnumerationOptions
        {
            Timeout = timeout,
            ReturnImmediately = true,
            Rewindable = false,
            // Ohne das wirft die Aufzählung bei einem einzelnen fehlerhaften Objekt die gesamte
            // Abfrage weg — auf echten Systemen kommt genau das vor (ein defekter Druckertreiber,
            // eine halb entfernte VM).
            EnsureLocatable = false,
        };

        using var searcher = new ManagementObjectSearcher(scope, new ObjectQuery(query), options);
        using var collection = searcher.Get();

        foreach (var o in collection)
        {
            if (o is ManagementObject mo) yield return mo;
        }
    }

    public static string Str(ManagementBaseObject o, string property)
    {
        try
        {
            return o[property]?.ToString()?.Trim() ?? "";
        }
        catch
        {
            return "";
        }
    }

    public static string[] StrArray(ManagementBaseObject o, string property)
    {
        try
        {
            return o[property] is string[] arr
                ? arr.Where(v => !string.IsNullOrWhiteSpace(v)).Select(v => v.Trim()).ToArray()
                : Array.Empty<string>();
        }
        catch
        {
            return Array.Empty<string>();
        }
    }

    public static long? Num(ManagementBaseObject o, string property)
    {
        try
        {
            var v = o[property];
            return v is null ? null : Convert.ToInt64(v);
        }
        catch
        {
            return null;
        }
    }

    public static bool Bool(ManagementBaseObject o, string property)
    {
        try
        {
            return o[property] is bool b && b;
        }
        catch
        {
            return false;
        }
    }
}
