// Public /s/:id landing page. The AES-GCM key lives only in location.hash — it is never sent to
// the server in any request, here or when the link was created. This script's whole job is:
// fetch the ciphertext (which does NOT consume the read budget until the user actually asks for
// it), decrypt locally, show the plaintext masked with an eye/copy button.
(function () {
  const root = document.getElementById("reveal-root");
  if (!root) return; // invalid-link page has no reveal UI at all
  const id = root.dataset.id;
  const key = location.hash.slice(1);

  const startEl = document.getElementById("reveal-start");
  const resultEl = document.getElementById("reveal-result");
  const errorEl = document.getElementById("reveal-error");
  const btn = document.getElementById("reveal-btn");
  const passphraseInput = document.getElementById("reveal-passphrase");
  const valueInput = document.getElementById("reveal-value");
  const eyeBtn = document.getElementById("reveal-eye-btn");
  const copyBtn = document.getElementById("reveal-copy-btn");
  const metaEl = document.getElementById("reveal-meta");

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  if (!key) {
    showError("Der Link ist unvollständig (fehlender Schlüssel-Teil nach dem #) — dieses Geheimnis kann nicht angezeigt werden. Bitten Sie den Absender, den Link noch einmal zu senden.");
    btn.disabled = true;
    return;
  }

  btn.addEventListener("click", async () => {
    errorEl.hidden = true;
    btn.disabled = true;
    btn.textContent = stackText.LOADING;
    try {
      const res = await fetch(`/s/${id}/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: passphraseInput ? passphraseInput.value : undefined }),
      });
      if (res.status === 401) {
        showError("Falsche Passphrase.");
        btn.disabled = false;
        btn.textContent = "Geheimnis anzeigen";
        return;
      }
      if (!res.ok) {
        showError("Dieser Link ist nicht mehr gültig. Bitten Sie den Absender um einen neuen Link.");
        btn.disabled = true;
        return;
      }
      const { ciphertext, iv } = await res.json();
      const plain = await PassCrypto.decryptText(ciphertext, iv, key);
      startEl.classList.add("hidden");
      resultEl.classList.remove("hidden");
      valueInput.value = plain;
      metaEl.textContent = "Dieses Geheimnis wurde soeben angezeigt.";

      eyeBtn.innerHTML = stackIcon("eye");
      copyBtn.innerHTML = stackIcon("copy");
      // Aufdecken und Kopieren über shared/copy.js: aria-pressed, Ansage, nach 30 s wieder maskiert.
      stackReveal(eyeBtn, valueInput);
      copyBtn.addEventListener("click", () => stackCopy(copyBtn, plain, { announce: "Geheimnis kopiert" }));
    } catch (e) {
      // Decryption itself failed (falscher Schlüssel/Fragment beschädigt) — die Antwort vom
      // Server war gültig, aber der lokale Entschlüsselungsschritt ist gescheitert.
      showError("Entschlüsselung fehlgeschlagen — der Link ist möglicherweise unvollständig kopiert worden. Bitten Sie den Absender, den Link noch einmal zu senden.");
      btn.disabled = true;
    }
  });
})();
