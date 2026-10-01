namespace Emha.Collector.Core;

// Kleine, plattformneutrale Regeln rund um Befehle (Agent 2.7).
internal static class AgentCommands
{
    // Was auch bei Notaus (agent_commands AUS) noch ausgeführt wird: die Gegenmittel. Ein Notaus
    // hält Skripte an, die gerade auf allen Geräten Schaden anrichten — dann muss man sie
    // abbrechen, die PID finden und den Prozess beenden können (Tiefen-Audit A8, Szenario 15).
    // Seit 2.7.4 dazu REMOTE_RESET: offene Fernsteuerungs-Sitzungen trennen — beim Notaus genau das,
    // was gewollt ist. Dieselbe Liste steht serverseitig in lib/command-guard.js (ALWAYS_DELIVER).
    public static bool KillSwitchExempt(string type) => type is "CANCEL_COMMAND" or "PROCESS_KILL" or "PROCESS_LIST" or "REMOTE_RESET";

    // UNINSTALL_AGENT trägt den Rechnernamen, den der Techniker bestätigt hat. Passt er nicht zu
    // diesem Rechner, wird nichts entfernt — ein falsch zugeordneter Agent (geklonte VM, gleicher
    // Name nach Neuinstallation) soll sich nicht versehentlich abbauen.
    public static bool HostnameMatches(string expected, string machineName)
    {
        static string Norm(string s) => (s ?? "").Trim().Split('.')[0].ToUpperInvariant();
        var e = Norm(expected);
        return e.Length > 0 && e == Norm(machineName);
    }

    // Ergebnisstatus, die ein Agent ab 2.7 meldet (zusätzlich zu running/success/failed/warning).
    public const string Cancelled = "cancelled";
    public const string Expired = "expired";
}
