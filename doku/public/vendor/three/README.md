# three.js (Fremdcode, unverändert aus dem npm-Paket gebaut)

- Paket: `three@0.187.0` (npm), Lizenz MIT, siehe `LICENSE` (Copyright three.js Authors).
- `three.module.min.js`: ES-Modul, mit esbuild aus `build/three.module.js` (+ `three.core.js`) und
  `examples/jsm/controls/OrbitControls.js` des Pakets gebündelt, verkleinert und auf die von
  `three-entry.src.js` genannten Klassen zugeschnitten (Tree-Shaking; das Paket liefert seit r16x
  keine `.min.js`-Dateien mehr). Kein Quelltext wurde verändert. Der Lizenzkopf von three.js steht
  am Dateiende (`--legal-comments=eof`). Nachgebaut im Review 2026-12-19: Paket-Prüfsumme = npm-Registry,
  Ergebnis byte-gleich. Kein `eval`, kein `new Function`,
  keine Worker, kein Netzwerkzugriff (geprüft in `racks-3d.test.js`).
- Geladen wird die Datei nur von `../../racks-3d.js` (dynamischer Import beim Öffnen der 3D-Ansicht).
  Nicht in `package.json`, kein CDN (CSP `script-src 'self'`).

Neu bauen (außerhalb des Repos, in einem leeren Ordner):

    npm pack three@0.187.0 && tar -xzf three-0.187.0.tgz        # -> ./package
    npm i esbuild@0.28.2                                            # dieselbe Version = byte-gleiche Datei
    npx esbuild three-entry.src.js --bundle --minify --format=esm --legal-comments=eof \
      --alias:three=./package/build/three.module.js \
      --alias:three-orbit=./package/examples/jsm/controls/OrbitControls.js \
      --outfile=three.module.min.js

Version wechseln: Version hier und im Aufruf oben ändern, neu bauen, die Version in
`racks-3d.js` (Konstante `THREE_VERSION`, Cache-Parameter der Importadresse) nachziehen.
