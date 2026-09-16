using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Windows.Forms;

namespace Emha.Collector;

// Das Symbol unten rechts in der Taskleiste. Sagt, ob die Verbindung klappt — mehr nicht.
//
// Warum es NICHT selbst beim Server nachfragt: der Collector läuft als geplante Aufgabe unter
// SYSTEM, und dort liegt auch das Credential — DPAPI-geschützt in einem Ordner, auf den ein
// normaler Benutzer keinen Zugriff hat. Das Tray läuft dagegen in der Sitzung des angemeldeten
// Benutzers. Ihm das Credential zugänglich zu machen, nur damit ein Symbol grün werden kann,
// wäre die Sicherheitsgrenze für eine Farbe aufzugeben.
//
// Stattdessen: der SYSTEM-Lauf schreibt nach jedem Versuch eine winzige Statusdatei ohne jedes
// Geheimnis, und das Tray liest nur die. Ein Benutzer sieht damit den Zustand, kommt aber an
// nichts heran.
[SupportedOSPlatform("windows")]
internal static class Tray
{
    // Kein Sekundentakt: die Datei ändert sich nur alle fünf Minuten. Alles Schnellere wäre
    // Leerlauf auf Kosten der Akkulaufzeit.
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(30);

    // Ab wann die Verbindung als abgerissen gilt. Großzügig gegenüber dem Fünf-Minuten-Takt,
    // damit ein einzelner ausgelassener Lauf noch keinen roten Punkt erzeugt.
    private static readonly TimeSpan Stale = TimeSpan.FromMinutes(20);

    private enum State { Ok, Late, Failed, Unknown }

    public static int Run()
    {
        // Nur einmal pro Sitzung. Ohne das sammeln sich bei jeder Anmeldung weitere Symbole an.
        using var mutex = new Mutex(true, @"Local\EmhaCollectorTray", out var isFirst);
        if (!isFirst) return 0;

        ApplicationConfiguration.Initialize();

        using var icon = new NotifyIcon
        {
            Visible = true,
            Text = "EMHA Collector",
        };

        var menu = new ContextMenuStrip();
        var statusItem = new ToolStripMenuItem("Wird geprüft …") { Enabled = false };
        menu.Items.Add(statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Protokoll öffnen", null, (_, _) => OpenLog());
        menu.Items.Add("Symbol ausblenden", null, (_, _) => Application.Exit());
        icon.ContextMenuStrip = menu;

        var icons = new Dictionary<State, Icon>();
        void Refresh()
        {
            var (state, text) = ReadState();
            if (!icons.TryGetValue(state, out var ico))
            {
                ico = BuildIcon(state);
                icons[state] = ico;
            }
            icon.Icon = ico;
            // Der Text in der Sprechblase ist auf 63 Zeichen begrenzt; alles darüber wird
            // stillschweigend abgeschnitten.
            icon.Text = text.Length <= 63 ? text : text[..62] + "…";
            statusItem.Text = text;
        }

        Refresh();
        var timer = new System.Windows.Forms.Timer { Interval = (int)PollInterval.TotalMilliseconds };
        timer.Tick += (_, _) => Refresh();
        timer.Start();

        Application.Run();

        icon.Visible = false;
        foreach (var i in icons.Values) i.Dispose();
        return 0;
    }

    private static (State, string) ReadState()
    {
        var status = Config.ReadStatus();
        if (status is null) return (State.Unknown, "Noch kein Lauf — Collector eingerichtet?");

        if (!status.Ok)
        {
            return (State.Failed, $"Keine Verbindung: {Shorten(status.Message)}");
        }

        var age = DateTime.UtcNow - status.At;
        var when = age < TimeSpan.FromMinutes(1) ? "gerade eben" : $"vor {(int)age.TotalMinutes} Min.";
        return age > Stale
            ? (State.Late, $"Letzte Meldung {when} — länger als erwartet")
            : (State.Ok, $"Verbunden, zuletzt {when}");
    }

    private static string Shorten(string s) => s.Length <= 40 ? s : s[..39] + "…";

    // Zur Laufzeit gezeichnet statt als Bilddatei mitgeliefert. Zwei Gründe: das Symbol muss auf
    // heller UND dunkler Taskleiste erkennbar bleiben (deshalb der helle Rand um den Punkt), und
    // der Zustand steckt in der Farbe UND in der Position — bei 16 Pixeln ist ein zusätzliches
    // Zeichen nicht mehr lesbar, aber ein fehlender Punkt sehr wohl.
    private static Icon BuildIcon(State state)
    {
        const int size = 32;
        using var bmp = new Bitmap(size, size);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);

            // Die Marke: abgerundetes Quadrat in Schwarz mit hellem Rand, damit es auch auf einer
            // dunklen Taskleiste nicht verschwindet.
            var body = new Rectangle(1, 1, size - 3, size - 3);
            using (var path = RoundedRect(body, 6))
            {
                using var fill = new SolidBrush(Color.FromArgb(17, 17, 17));
                g.FillPath(fill, path);
                using var pen = new Pen(Color.FromArgb(150, 255, 255, 255), 1.5f);
                g.DrawPath(pen, path);
            }

            using var font = new Font("Segoe UI", 15, FontStyle.Bold, GraphicsUnit.Pixel);
            using var white = new SolidBrush(Color.White);
            var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString("e", font, white, new RectangleF(0, -1, size, size), fmt);

            var color = state switch
            {
                State.Ok => Color.FromArgb(63, 160, 80),
                State.Late => Color.FromArgb(200, 150, 20),
                State.Failed => Color.FromArgb(200, 60, 60),
                _ => Color.FromArgb(130, 130, 130),
            };
            var dot = new Rectangle(size - 13, size - 13, 11, 11);
            using (var ring = new SolidBrush(Color.FromArgb(17, 17, 17)))
                g.FillEllipse(ring, dot.X - 1, dot.Y - 1, dot.Width + 2, dot.Height + 2);
            using (var b = new SolidBrush(color))
                g.FillEllipse(b, dot);
        }

        return Icon.FromHandle(bmp.GetHicon());
    }

    private static GraphicsPath RoundedRect(Rectangle r, int radius)
    {
        var path = new GraphicsPath();
        var d = radius * 2;
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static void OpenLog()
    {
        try
        {
            if (File.Exists(Config.LogFile))
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(Config.LogFile) { UseShellExecute = true });
        }
        catch
        {
            // Kein Editor verknüpft oder keine Leserechte — dann passiert eben nichts.
        }
    }
}

// Was zwischen dem SYSTEM-Lauf und dem Tray ausgetauscht wird. Bewusst genau drei Felder und
// nichts, was geheim wäre: die Datei ist für jeden lesbar.
internal sealed class CollectorStatus
{
    public bool Ok { get; set; }
    public DateTime At { get; set; }
    public string Message { get; set; } = "";
}

[SupportedOSPlatform("windows")]
internal static partial class ConfigStatusExtensions
{
    public static readonly JsonSerializerOptions Json = new() { WriteIndented = false };
}
