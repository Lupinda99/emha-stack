using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Emha.Collector;

// Ein Windows-Job-Objekt je Befehl (Agent 2.7, CANCEL_COMMAND).
//
// Warum: Process.Kill(entireProcessTree) erreicht nur, was zum Zeitpunkt des Aufrufs noch als Kind
// am Prozess hängt. Ein Skript, das msiexec, einen Installer oder ein "start /b" nachstartet und
// sich selbst beendet, hinterlässt Waisen, die niemand mehr findet. Ein Job-Objekt fasst alles,
// was aus einem zugeordneten Prozess entsteht (Kinder erben die Zugehörigkeit), und
// TerminateJobObject beendet es in einem Schritt.
//
// Zuordnung: Wer einen Prozess startet, ruft danach ProcessJobs.Track(proc). Der Job gilt für den
// logischen Ablauf eines Befehls (AsyncLocal, fließt über Task.Run mit) — gleichzeitig laufende
// Werkzeug-Befehle bekommen jeder ihren eigenen. Zwischen Start und Zuordnung liegen
// Millisekunden; ein Kind, das in dieser Zeit entsteht, entgeht dem Job (dann greift weiterhin
// Kill(entireProcessTree) des Aufrufers).
//
// KEIN JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: beendet sich der Dienst (Update, Neustart), laufen
// Skripte wie bis 2.6 weiter. Getötet wird nur auf ausdrücklichen Abbruch oder Zeitablauf.
[SupportedOSPlatform("windows")]
internal sealed class ProcessJobs : IDisposable
{
    private static readonly AsyncLocal<ProcessJobs?> CurrentJob = new();

    private IntPtr _handle;
    private readonly string _label;
    private int _assigned;

    private ProcessJobs(string label)
    {
        _label = label;
        _handle = CreateJobObjectW(IntPtr.Zero, null);
        if (_handle == IntPtr.Zero) Config.Log($"Job-Objekt für {label} nicht angelegt (Fehler {Marshal.GetLastWin32Error()}) — Abbruch erreicht dann nur den direkten Prozessbaum");
    }

    // Für den laufenden Befehl (und alles, was er über Task.Run anstößt) einen Job anlegen.
    public static ProcessJobs Begin(string label)
    {
        var job = new ProcessJobs(label);
        CurrentJob.Value = job;
        return job;
    }

    public static void Track(Process? proc)
    {
        var job = CurrentJob.Value;
        if (proc is null || job is null || job._handle == IntPtr.Zero) return;
        try
        {
            if (AssignProcessToJobObject(job._handle, proc.Handle)) Interlocked.Increment(ref job._assigned);
        }
        catch
        {
            // Prozess schon beendet oder kein Zugriff — dann ist nichts zu beenden.
        }
    }

    public int Assigned => Volatile.Read(ref _assigned);

    // Alle Prozesse des Befehls beenden. Mehrfach aufrufbar.
    public void Terminate(uint exitCode = 1223)   // 1223 = ERROR_CANCELLED
    {
        var h = _handle;
        if (h == IntPtr.Zero || Assigned == 0) return;
        if (TerminateJobObject(h, exitCode)) Config.Log($"Befehl {_label}: Prozessbaum beendet (Job-Objekt)");
    }

    public void Dispose()
    {
        if (CurrentJob.Value == this) CurrentJob.Value = null;
        var h = Interlocked.Exchange(ref _handle, IntPtr.Zero);
        if (h != IntPtr.Zero) CloseHandle(h);
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string? lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);
}
