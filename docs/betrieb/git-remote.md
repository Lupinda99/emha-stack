# Git-Remote

Der Stack liegt in einem **privaten** GitHub-Repository (`Lupinda99/emha-stack`), nicht öffentlich.

## Deploy-Key statt persönlichem Zugang

Der VPS pusht/pullt nicht mit einem persönlichen GitHub-Konto, sondern mit einem eigenen
**Deploy-Key** (SSH-Schlüsselpaar), der dem Repository als „Deploy key" mit Schreibrecht
hinterlegt ist:

- Schlüssel: `/root/.ssh/emha_stack_deploy` (privat) / `emha_stack_deploy.pub` (öffentlich, in
  GitHub hinterlegt), nur auf dem VPS, nirgends im Repo selbst.
- Host-Alias in `/root/.ssh/config`, damit `git@github-emha:...` genau diesen Schlüssel nimmt
  (`IdentitiesOnly yes` — kein Ausprobieren anderer Schlüssel):

  ```
  Host github-emha
    HostName github.com
    User git
    IdentityFile /root/.ssh/emha_stack_deploy
    IdentitiesOnly yes
  ```

- Remote-URL entsprechend über den Alias, nicht über `github.com` direkt:

  ```
  origin  git@github-emha:Lupinda99/emha-stack.git
  ```

  Jeder Checkout (`/opt/stack`, `/opt/stack-staging`, jeder `/opt/work/<paket>`-Worktree) nutzt
  denselben Alias und denselben Deploy-Key.

## Pre-Push-Hook = volle CI

`.git/hooks/pre-push` ist ein Symlink auf die versionierte Vorlage `scripts/hooks/pre-push` und
führt bei jedem `git push` `scripts/ci.sh` gegen den Arbeitsbaum aus, aus dem gepusht wird — nicht
fest gegen `/opt/stack`.
Vergleichsbasis ist standardmäßig `origin/main`, damit alle noch ungepushten Commits geprüft
werden. Ein Push geht erst raus, wenn CI grün ist; `--no-verify` ist nur im echten Notfall erlaubt
und wird nie stillschweigend benutzt (CLAUDE.md).

## Nie force-pushen

Nach einem Push, der wegen eines zwischenzeitlich weiter gewanderten `origin/main` abgelehnt wird:
`git merge origin/main` (nie `git rebase` + `push --force` auf `main`). Mehrere Sessions/Agents
arbeiten parallel in eigenen Worktrees (`/opt/work/<paket>`, Branch `feat/<paket>`) gegen denselben
Remote — ein Force-Push würde ihnen die Historie unter den Füßen wegziehen.

## Worktrees

`/opt/stack` und `/opt/stack-staging` sind geteilte Arbeitsbäume paralleler Sessions: dort nie
`git pull`/`checkout <branch>`, nur pfadbezogen `git checkout <ref> -- <app>/`. Für neue Arbeit
`/opt/work/<paket>` als eigener Worktree auf `feat/<paket>`, von `origin/main` abgezweigt.
