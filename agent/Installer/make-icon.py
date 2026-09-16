# Erzeugt emha.ico aus der Wortmarke — dieselbe, die auch das Favicon benutzt:
# schwarzes, leicht abgerundetes Quadrat mit weißem Schriftzug "emha".
#
# Die Schrift kommt aus shared/fonts, also aus genau derselben Datei, die der Browser lädt.
# Dort liegen nur woff2-Ausschnitte (Google-Fonts-Subsets), die keine Bildbibliothek direkt
# lesen kann — fontTools wandelt sie nach TTF um. Ein Paket wie fonts-ibm-plex gibt es in Debian
# nicht, und irgendeine ähnliche Schrift zu nehmen wäre bei einem Markenzeichen der falsche
# Kompromiss.
#
# Eine ICO-Datei enthält mehrere Größen, und Windows sucht sich die passende. Das nutzen wir
# bewusst: der volle Schriftzug ist unter 48 px nur noch ein Fleck, deshalb steht in den kleinen
# Größen nur das "e". Genau dafür gibt es Mehrgrößen-Icons.

import glob
import io
import sys

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

BLACK = (0, 0, 0, 255)
WHITE = (255, 255, 255, 255)
WORDMARK_FROM = 48  # darunter nur noch das "e"
NEEDED = set("emha")


def find_bold_sans() -> bytes:
    """Die fetteste IBM-Plex-Sans-Variante, die alle Buchstaben des Schriftzugs enthält."""
    best = None
    for path in sorted(glob.glob("/fonts/*.woff2")):
        try:
            font = TTFont(path)
        except Exception:
            continue

        name = " ".join(
            str(r) for r in font["name"].names if r.nameID in (1, 2, 16, 17)
        )
        if "Plex Sans" not in name or "Mono" in name or "Condensed" in name:
            continue

        # Nur Subsets, die wirklich alle vier Buchstaben mitbringen — die Google-Ausschnitte
        # sind nach Unicode-Bereich geteilt, manche enthalten nur Zeichen, die wir nicht brauchen.
        cmap = font.getBestCmap()
        if not NEEDED.issubset({chr(c) for c in cmap}):
            continue

        weight = font["OS/2"].usWeightClass
        if best is None or weight > best[0]:
            buf = io.BytesIO()
            font.flavor = None  # als reines TTF ausgeben, nicht wieder als woff2
            font.save(buf)
            best = (weight, buf.getvalue(), name)

    if best is None:
        sys.exit("Keine passende IBM-Plex-Sans-Datei in shared/fonts gefunden")
    print(f"Schrift: Gewicht {best[0]} — {best[2][:60]}")
    return best[1]


# In shared/fonts liegt nur Gewicht 400 — einen fetten Schnitt hostet die Seite gar nicht selbst,
# der Browser faelscht ihn beim Favicon (font-weight:700) ebenfalls. Damit das Icon aussieht wie
# das Favicon, wird der Fettdruck hier auf dieselbe Art nachgebildet: die Kontur mitzeichnen.
def fake_bold(size: int) -> int:
    # Ganzzahlig (Pillow nimmt fuer stroke_width nur int) und sehr zurueckhaltend. Der erste
    # Versuch lag bei 2,2 % der Kantenlaenge — das sind bei 256 px gut 5 px je Seite, wodurch die
    # Punzen von "e" und "a" zuliefen und der Schriftzug zum Klecks wurde. Der Browser faelscht
    # den Fettdruck ebenfalls nur leicht.
    # Unter 32 px gar keine Kontur: dort frisst schon ein einzelnes Pixel den Buchstaben zu.
    return 0 if size < 32 else max(1, round(size * 0.006))


def render(size: int, font_bytes: bytes) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Abgerundetes Quadrat statt scharfer Ecken: in der Taskleiste steht das Icon neben
    # abgerundeten Systemsymbolen, ein hartes Rechteck wirkt dort wie ein Fremdkörper.
    radius = max(2, round(size * 0.18))
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=BLACK)

    text = "emha" if size >= WORDMARK_FROM else "e"
    target = size * (0.74 if text == "emha" else 0.46)

    # Schrittweise anpassen statt zu rechnen: die Breite hängt von Laufweite und Schriftschnitt
    # ab, und einmal messen ist zuverlässiger als eine Formel, die bei der nächsten
    # Schriftversion wieder danebenliegt.
    pt = size
    while pt > 4:
        font = ImageFont.truetype(io.BytesIO(font_bytes), pt)
        box = d.textbbox((0, 0), text, font=font)
        if (box[2] - box[0]) <= target:
            break
        pt -= 1

    font = ImageFont.truetype(io.BytesIO(font_bytes), pt)
    box = d.textbbox((0, 0), text, font=font)
    x = (size - (box[2] - box[0])) / 2 - box[0]
    y = (size - (box[3] - box[1])) / 2 - box[1]
    d.text((x, y), text, font=font, fill=WHITE,
           stroke_width=fake_bold(size), stroke_fill=WHITE)
    return img


# --- Symbole fuer die Taskleiste -------------------------------------------------------------
#
# Zur Bauzeit erzeugt statt zur Laufzeit gezeichnet: das spart im Programm die gesamte
# Zeichenbibliothek. Und die kostet bei einem self-contained Build nicht ein paar hundert
# Kilobyte, sondern das komplette Windows-Desktop-Laufzeitpaket inklusive WPF — rund 47 MB fuer
# vier winzige Symbole.
#
# Der Zustand steckt in Farbe UND Position: ein Punkt unten rechts, dessen Fehlen man auch ohne
# Farbwahrnehmung bemerkt. Heller Rand um das schwarze Quadrat, damit es auf einer dunklen
# Taskleiste nicht verschwindet.
TRAY_STATES = {
    "ok":      (63, 160, 80),
    "late":    (200, 150, 20),
    "failed":  (200, 60, 60),
    "unknown": (130, 130, 130),
}


def render_tray(size: int, font_bytes: bytes, dot: tuple) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    inset = max(1, round(size * 0.03))
    body = [inset, inset, size - 1 - inset, size - 1 - inset]
    d.rounded_rectangle(body, radius=max(2, round(size * 0.2)), fill=(17, 17, 17, 255),
                        outline=(255, 255, 255, 160), width=max(1, round(size * 0.05)))

    # Das "e" leicht nach links oben, damit der Statuspunkt unten rechts Platz hat.
    target = size * 0.42
    pt = size
    while pt > 4:
        font = ImageFont.truetype(io.BytesIO(font_bytes), pt)
        box = d.textbbox((0, 0), "e", font=font)
        if (box[2] - box[0]) <= target:
            break
        pt -= 1
    font = ImageFont.truetype(io.BytesIO(font_bytes), pt)
    box = d.textbbox((0, 0), "e", font=font)
    d.text(((size - (box[2] - box[0])) / 2 - box[0] - size * 0.08,
            (size - (box[3] - box[1])) / 2 - box[1] - size * 0.06),
           "e", font=font, fill=WHITE)

    r = max(3, round(size * 0.36))
    x0, y0 = size - r - inset, size - r - inset
    # Dunkler Ring, damit der Punkt sich auch vom hellen Rand des Quadrats absetzt.
    d.ellipse([x0 - 1, y0 - 1, x0 + r + 1, y0 + r + 1], fill=(17, 17, 17, 255))
    d.ellipse([x0, y0, x0 + r, y0 + r], fill=dot + (255,))
    return img


font_bytes = find_bold_sans()

tray_sizes = [16, 20, 24, 32]
for state, dot in TRAY_STATES.items():
    imgs = {s: render_tray(s, font_bytes, dot) for s in tray_sizes}
    largest = imgs[max(tray_sizes)]
    largest.save(
        f"/out/tray-{state}.ico",
        format="ICO",
        sizes=[(s, s) for s in tray_sizes],
        append_images=[imgs[s] for s in tray_sizes if s != max(tray_sizes)],
    )
print("Taskleistensymbole:", ", ".join(f"tray-{s}.ico" for s in TRAY_STATES))

sizes = [16, 24, 32, 48, 64, 128, 256]
by_size = {s: render(s, font_bytes) for s in sizes}
largest = by_size[max(sizes)]
largest.save(
    "/out/emha.ico",
    format="ICO",
    sizes=[(s, s) for s in sizes],
    # Ohne append_images wuerden alle Groessen aus der 256er-Fassung heruntergerechnet — dann
    # stuende auch im 16px-Symbol der ganze Schriftzug, als grauer Fleck. So bekommt jede Groesse
    # ihre eigene, dafuer gezeichnete Fassung.
    append_images=[by_size[s] for s in sizes if s != max(sizes)],
)
print("emha.ico geschrieben:", ", ".join(f"{s}x{s}" for s in sizes))
