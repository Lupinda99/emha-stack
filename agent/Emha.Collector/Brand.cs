using System.Reflection;

namespace Emha.Collector;

// Sichtbarer Markenname für alles, was der Anwender am PC sieht (Tray, Meldungen, Dienst-
// Anzeigename, Kommentar des verwalteten Administratorkontos). Kommt zur Bauzeit aus der
// csproj-Eigenschaft BrandName (build.sh: AGENT_BRAND), Standard „EMHA". Technische Namen —
// Programmordner, Registry, Dienstname, Aufgabenordner, Token-Präfix — bleiben absichtlich fest.
internal static class Brand
{
    public static readonly string Name =
        Assembly.GetExecutingAssembly()
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == "BrandName")?.Value is { Length: > 0 } name
            ? name
            : "EMHA";
}
