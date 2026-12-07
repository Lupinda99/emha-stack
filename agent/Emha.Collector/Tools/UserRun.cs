using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Emha.Collector.Tools;

// Programme in der Sitzung des angemeldeten Benutzers starten (Agent 2.9, Paket B — Abgleich Nr. 28/37).
//
// Weg wie beim Tray (UserSession.EnsureTray): WTSQueryUserToken + CreateProcessAsUser — der Prozess
// läuft mit dem Token des Benutzers, nie als SYSTEM. Zwei Formen:
//   Start         Programm sichtbar auf dem Desktop des Benutzers starten, nicht warten (PROCESS_START asUser).
//   RunCaptured   ohne Fenster laufen lassen, Ausgabe über eine anonyme Pipe einsammeln, auf das Ende
//                 warten (RUN_SCRIPT/RUN_POWERSHELL/RUN_CMD mit runAs "user").
//
// Sicherheit:
//   - Vererbt werden NUR die Pipe-Enden (PROC_THREAD_ATTRIBUTE_HANDLE_LIST). Ohne diese Liste erbte der
//     Benutzerprozess jedes vererbbare Handle des SYSTEM-Dienstes.
//   - Der Prozess startet angehalten, kommt in das Job-Objekt des Befehls (Abbruch erreicht auch ihn)
//     und läuft erst danach los.
//   - Geheime Parameter gehen nie hierher (ScriptTools lehnt vorher ab): der Benutzer kann die Umgebung
//     seiner eigenen Prozesse lesen.
//   - Das Skript liegt in einem eigenen Ordner, den außer SYSTEM/Administratoren nur dieser Benutzer
//     lesen darf (UserReadableDir) — der Datenordner des Agenten bleibt für Benutzer zu.
[SupportedOSPlatform("windows")]
internal static class UserRun
{
    public sealed record Session(int Id, string User);

    // Die Sitzung, in der „der angemeldete Benutzer" arbeitet (Core/ToolRules.PickSession): die
    // Konsolensitzung, sonst die einzige aktive. null mit Grund in why, wenn keine oder keine eindeutige.
    public static Session? ActiveSession(out string? why)
    {
        why = null;
        var active = UserSession.ActiveSessions();
        var i = Core.ToolRules.PickSession(active.Select(s => s.Id).ToList(), (int)WTSGetActiveConsoleSessionId());
        if (i == -2)
        {
            why = $"Mehrere Benutzer angemeldet ({string.Join(", ", active.Select(s => s.User))}), keiner an der Konsole — nicht ausgeführt";
            return null;
        }
        if (i < 0) { why = "Kein angemeldeter Benutzer — nicht ausgeführt"; return null; }
        return new Session(active[i].Id, active[i].User);
    }

    // Prozessstarts mit vererbbaren Handles nacheinander (Review Nr. 9): solange die Pipe-Enden vererbbar
    // sind, darf kein anderer Start dieses Programms sie erben.
    private static readonly object StartLock = new();

    // Programm sichtbar starten, nicht warten. Liefert die PID.
    public static int Start(Session session, string exe, string args, string workDir)
    {
        using var token = UserToken(session.Id);
        var env = IntPtr.Zero;
        try
        {
            // Ohne eigene Umgebung erbte der Benutzerprozess die des SYSTEM-Dienstes (Review Nr. 8).
            if (!CreateEnvironmentBlock(out env, token.DangerousGetHandle(), false))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateEnvironmentBlock");
            var si = new STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf<STARTUPINFO>();   // ohne Attributliste: die einfache Form
            si.StartupInfo.lpDesktop = @"winsta0\default";
            var cmd = new StringBuilder(args.Length > 0 ? $"{Core.ToolRules.QuoteArgument(exe)} {args}" : Core.ToolRules.QuoteArgument(exe));
            if (!CreateProcessAsUserW(token.DangerousGetHandle(), exe, cmd, IntPtr.Zero, IntPtr.Zero, false,
                    CREATE_UNICODE_ENVIRONMENT, env, workDir, ref si, out var pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser");
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return pi.dwProcessId;
        }
        finally
        {
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
        }
    }

    public sealed record Captured(int ExitCode, string Output, bool TimedOut, bool Cancelled);

    // Ohne Fenster laufen lassen, stdout+stderr einsammeln (die letzten keepChars), auf das Ende warten.
    public static async Task<Captured> RunCapturedAsync(Session session, string exe, IReadOnlyList<string> args,
        IReadOnlyDictionary<string, string> extraEnv, string workDir, TimeSpan timeout, int keepChars, CancellationToken ct)
    {
        using var token = UserToken(session.Id);
        // Zunächst nichts vererbbar; die Kind-Enden werden es erst unter StartLock direkt um
        // CreateProcessAsUser herum (Review Nr. 9).
        var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = false };
        if (!CreatePipe(out var outRead, out var outWrite, ref sa, 0)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreatePipe");
        if (!CreatePipe(out var inRead, out var inWrite, ref sa, 0))
        {
            var err = Marshal.GetLastWin32Error();
            outRead.Dispose();
            outWrite.Dispose();
            throw new Win32Exception(err, "CreatePipe");
        }

        var attrList = IntPtr.Zero;
        var handles = IntPtr.Zero;
        var envBlock = IntPtr.Zero;
        Process? proc = null;
        try
        {
            // Nur die beiden Kind-Enden vererben.
            var size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            attrList = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref size)) throw new Win32Exception(Marshal.GetLastWin32Error(), "InitializeProcThreadAttributeList");
            handles = Marshal.AllocHGlobal(IntPtr.Size * 2);
            Marshal.WriteIntPtr(handles, 0, outWrite.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, IntPtr.Size, inRead.DangerousGetHandle());
            if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, (IntPtr)(IntPtr.Size * 2), IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "UpdateProcThreadAttribute");

            envBlock = BuildEnvironment(token, extraEnv);
            var si = new STARTUPINFOEX { lpAttributeList = attrList };
            si.StartupInfo.cb = Marshal.SizeOf<STARTUPINFOEX>();
            si.StartupInfo.lpDesktop = @"winsta0\default";
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = inRead.DangerousGetHandle();
            si.StartupInfo.hStdOutput = outWrite.DangerousGetHandle();
            si.StartupInfo.hStdError = outWrite.DangerousGetHandle();
            var cmd = new StringBuilder(Core.ToolRules.CommandLine(exe, args));
            PROCESS_INFORMATION pi;
            lock (StartLock)
            {
                SetHandleInformation(outWrite, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
                SetHandleInformation(inRead, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
                var ok = CreateProcessAsUserW(token.DangerousGetHandle(), exe, cmd, IntPtr.Zero, IntPtr.Zero, true,
                    CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
                    envBlock, workDir, ref si, out pi);
                var err = Marshal.GetLastWin32Error();
                SetHandleInformation(outWrite, HANDLE_FLAG_INHERIT, 0);
                SetHandleInformation(inRead, HANDLE_FLAG_INHERIT, 0);
                if (!ok) throw new Win32Exception(err, "CreateProcessAsUser");
            }
            try
            {
                proc = Process.GetProcessById(pi.dwProcessId);
                ProcessJobs.Track(proc);   // Abbruch (CANCEL_COMMAND, Frist) erreicht auch den Benutzerprozess
            }
            finally
            {
                ResumeThread(pi.hThread);
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
            }
            // Unsere Kopien der Kind-Enden schließen — sonst kommt das Ende der Ausgabe nie.
            outWrite.Dispose();
            inRead.Dispose();
            inWrite.Dispose();   // Eingabe sofort zu: nichts wartet auf etwas, das nie kommt

            var output = new StringBuilder();
            var gate = new object();
            var reader = Task.Run(() =>
            {
                using var stream = new FileStream(outRead, FileAccess.Read, 4096, false);
                using var sr = new StreamReader(stream, Encoding.UTF8);
                string? line;
                while ((line = sr.ReadLine()) is not null)
                {
                    lock (gate)
                    {
                        output.AppendLine(line);
                        if (output.Length > keepChars * 2) output.Remove(0, output.Length - keepChars);
                    }
                }
            });

            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
            limit.CancelAfter(timeout);
            var timedOut = false;
            try
            {
                await proc.WaitForExitAsync(limit.Token);
            }
            catch (OperationCanceledException)
            {
                timedOut = true;
                try { proc.Kill(entireProcessTree: true); } catch { }
                try { proc.WaitForExit(5000); } catch { }
            }
            // Nachlaufende Ausgabe (Enkelprozesse halten die Pipe evtl. noch kurz offen).
            await Task.WhenAny(reader, Task.Delay(TimeSpan.FromSeconds(5), CancellationToken.None));
            string text;
            lock (gate) text = output.ToString().TrimEnd();
            var code = timedOut ? 4 : SafeExitCode(proc);
            return new Captured(code, text, timedOut, timedOut && ct.IsCancellationRequested);
        }
        finally
        {
            proc?.Dispose();
            outWrite.Dispose();
            inRead.Dispose();
            inWrite.Dispose();
            if (envBlock != IntPtr.Zero) Marshal.FreeHGlobal(envBlock);
            if (attrList != IntPtr.Zero) { DeleteProcThreadAttributeList(attrList); Marshal.FreeHGlobal(attrList); }
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
        }
    }

    private static int SafeExitCode(Process p)
    {
        try { return p.ExitCode; } catch { return 1; }
    }

    // Ein Ordner im geschützten Datenordner des Agenten (DataDirGuard: nur SYSTEM/Administratoren
    // schreiben), den außer SYSTEM und den Administratoren nur der Benutzer dieser Sitzung lesen (nicht
    // schreiben) darf. Vererbung abgeschnitten. Nicht mehr unter Windows\Temp (Review Nr. 5): dort kann
    // ein Benutzer den Ordner vorab anlegen, Create(security) übernähme ihn dann still — und das Löschen
    // danach liefe über eine Verknüpfung des Benutzers. Benutzer erreichen die Datei über den direkten
    // Pfad (Durchsuchen-Recht „Bypass traverse checking" hat jeder), auflisten können sie den Datenordner nicht.
    public static string UserReadableDir(Session session, string runId)
    {
        if (runId.Length == 0 || !runId.All(char.IsLetterOrDigit)) throw new ArgumentException("Lauf-ID ungültig");
        using var token = UserToken(session.Id);
        using var identity = new WindowsIdentity(token.DangerousGetHandle());
        var userSid = identity.User ?? throw new InvalidOperationException("Benutzer-SID nicht lesbar");
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(userSid, FileSystemRights.ReadAndExecute, inherit, PropagationFlags.None, AccessControlType.Allow));
        Config.EnsureDataDir();
        var parent = Directory.CreateDirectory(Path.Combine(Config.DataDir, "userrun"));
        if (parent.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("userrun ist eine Verknüpfung — nicht ausgeführt");
        var dir = new DirectoryInfo(Path.Combine(parent.FullName, runId));
        if (dir.Exists) dir.Delete(recursive: true);   // Reste eines abgebrochenen Laufs (nur Administratoren können hier anlegen)
        dir.Create(security);
        dir.Refresh();
        // Nur übernehmen, was wir eben selbst angelegt haben: kein Reparse-Point, Besitzer SYSTEM oder Administratoren.
        var owner = dir.GetAccessControl().GetOwner(typeof(SecurityIdentifier))?.Value;
        if (dir.Attributes.HasFlag(FileAttributes.ReparsePoint) || owner is not ("S-1-5-18" or "S-1-5-32-544"))
            throw new IOException("Arbeitsordner nicht vertrauenswürdig — nicht ausgeführt");
        return dir.FullName;
    }

    private static SafeAccessTokenHandle UserToken(int sessionId)
    {
        if (!WTSQueryUserToken(sessionId, out var token)) throw new Win32Exception(Marshal.GetLastWin32Error(), "WTSQueryUserToken");
        return new SafeAccessTokenHandle(token);
    }

    // Umgebung des Benutzers plus die EMHA_-Werte des Laufs (nur nicht-geheime Skriptparameter).
    private static IntPtr BuildEnvironment(SafeAccessTokenHandle token, IReadOnlyDictionary<string, string> extra)
    {
        var vars = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (!CreateEnvironmentBlock(out var block, token.DangerousGetHandle(), false))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateEnvironmentBlock");
        {
            try
            {
                var p = block;
                while (true)
                {
                    var entry = Marshal.PtrToStringUni(p) ?? "";
                    if (entry.Length == 0) break;
                    var eq = entry.IndexOf('=', 1);
                    if (eq > 0) vars[entry[..eq]] = entry[(eq + 1)..];
                    p += (entry.Length + 1) * 2;
                }
            }
            finally
            {
                DestroyEnvironmentBlock(block);
            }
        }
        foreach (var (k, v) in extra) vars[k] = v;
        var sb = new StringBuilder();
        foreach (var (k, v) in vars) sb.Append(k).Append('=').Append(v).Append('\0');
        sb.Append('\0');
        return Marshal.StringToHGlobalUni(sb.ToString());
    }

    // --- Win32 ------------------------------------------------------------------------------------

    private const int CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000, CREATE_SUSPENDED = 0x4, EXTENDED_STARTUPINFO_PRESENT = 0x80000;
    private const int STARTF_USESTDHANDLES = 0x100;
    private const int HANDLE_FLAG_INHERIT = 1;
    private const int PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x20002;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string? lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }

    [DllImport("kernel32.dll")] private static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)] private static extern bool WTSQueryUserToken(int sessionId, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUserW(IntPtr token, string? app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
        int flags, IntPtr env, string? dir, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("userenv.dll", SetLastError = true)] private static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll")] private static extern bool DestroyEnvironmentBlock(IntPtr env);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] private static extern uint ResumeThread(IntPtr hThread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, ref SECURITY_ATTRIBUTES sa, int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetHandleInformation(SafeHandle h, int mask, int flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
}
