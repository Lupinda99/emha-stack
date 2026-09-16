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
    showError("Der Link ist unvollständig (fehlender Schlüssel-Teil nach dem #) — dieses Geheimnis kann nicht angezeigt werden.");
    btn.disabled = true;
    return;
  }

  btn.addEventListener("click", async () => {
    errorEl.hidden = true;
    btn.disabled = true;
    btn.textContent = "Wird geladen …";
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
        showError("Dieser Link ist nicht mehr gültig.");
        btn.disabled = true;
        return;
      }
      const { ciphertext, iv } = await res.json();
      const plain = await PassCrypto.decryptText(ciphertext, iv, key);
      startEl.classList.add("hidden");
      resultEl.classList.remove("hidden");
      valueInput.value = plain;
      metaEl.textContent = "Dieses Geheimnis wurde soeben angezeigt.";

      eyeBtn.addEventListener("click", () => {
        const showing = valueInput.type === "text";
        valueInput.type = showing ? "password" : "text";
        eyeBtn.title = showing ? "Anzeigen" : "Verbergen";
      });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(plain);
          const original = copyBtn.innerHTML;
          copyBtn.innerHTML =
            '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
          setTimeout(() => (copyBtn.innerHTML = original), 1200);
        } catch (e) {
          copyBtn.title = "Kopieren fehlgeschlagen";
        }
      });
    } catch (e) {
      // Decryption itself failed (falscher Schlüssel/Fragment beschädigt) — die Antwort vom
      // Server war gültig, aber der lokale Entschlüsselungsschritt ist gescheitert.
      showError("Entschlüsselung fehlgeschlagen — der Link ist möglicherweise unvollständig kopiert worden.");
      btn.disabled = true;
    }
  });
})();
