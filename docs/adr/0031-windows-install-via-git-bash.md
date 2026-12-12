---
status: accepted
date: 2026-12-12
decision-makers: akmaru
---

# Windows では install.sh を Git Bash で動かし、開発者モードの native symlink で配る

## Context and Problem Statement

`install.sh`（ルート・`user/`・`mcp/`）は Linux / macOS の bash を前提にしていた。
Windows のマシンにも同じ設定を入れたい。Windows で実行すると、次の 4 点で壊れる。

1. Git Bash の `ln -s` は、既定では symlink ではなくコピーを作る。NTFS の symlink を作るには
   管理者権限か開発者モードが要る。
2. `core.autocrlf=true` の checkout では `.sh` が CRLF になり、bash が読めない。
3. ネイティブの `jq.exe` は出力の改行を CRLF にする。`$(jq -r ...)` で受けた値の末尾に `\r` が残り、
   hook やスクリプトの比較が壊れる。
4. `mcp/sync-mcp.sh` は stdio サーバーの command を Git Bash の絶対パス（`/c/...`）に解決し、
   `:` 区切りの PATH を env に入れる。どちらもネイティブの Windows プロセスには通じない。

Windows 用に別のスクリプトを書くか、既存のスクリプトを Windows でも動かすか。

## Decision Drivers

* 配り方（symlink で編集を即時反映、settings.json はマージ）を Linux と同じに保ちたい
  （[ADR 0004](0004-user-config-distribution-symlink-import.md)、[ADR 0009](0009-settings-json-merge.md)）
* スクリプトを 2 系統に分けて保守したくない
* Claude Code for Windows は Git Bash があれば hook と statusLine をその上で動かし、無ければ PowerShell で動かす
  （[hooks](https://code.claude.com/docs/en/hooks.md) の Command hook fields、
  [statusline](https://code.claude.com/docs/en/statusline.md) の Windows configuration）。
  Git Bash は Claude Code の必須要件ではない（[setup](https://code.claude.com/docs/en/setup.md)）。
  dotagents の hook と statusLine は bash スクリプトなので、dotagents が Git Bash を前提にする

## Considered Options

* 既存の bash スクリプトを Git Bash で動かし、開発者モードの native symlink で配る
* 既存の bash スクリプトを Git Bash で動かし、symlink の代わりにコピーとジャンクションで配る
* PowerShell で `install.ps1` を別に書く

## Decision Outcome

選択: **「Git Bash + 開発者モードの native symlink」**。スクリプトは 1 系統のまま、
Windows でだけ次の差分を持つ。

* `user/install.sh` と `mcp/install.sh` は Windows（`uname -s` が `MINGW*` / `MSYS*` / `CYGWIN*`）で
  `MSYS=winsymlinks:nativestrict` を設定し、`ln -s` に NTFS の symlink を作らせる。
  `user/install.sh` は最初に symlink を 1 本試し、作れなければ開発者モードを有効にするよう案内して止める
  （コピーで黙って続けると、編集が反映されない状態に気づけない）。
* `.gitattributes` に `* text=auto eol=lf` を置き、`core.autocrlf` に関係なく LF で checkout させる。
* `user/bin/windows/jq` を `~/.local/bin/jq` へ symlink する。中身は `jq.exe --binary` を呼ぶ shim。
  `~/.local/bin` は PATH で `jq.exe` の置き場より前にあるので、hook を含むすべての `jq` が LF で出力する。
* `mcp/sync-mcp.sh` は Windows では command の解決と PATH の注入をせず、stdio サーバーを
  `cmd /c <command>` で包む。VS Code の設定は `%APPDATA%\Code\User\mcp.json` に書く。
* ルートの `install.sh` は Claude Code CLI を PowerShell 版のインストーラ（`install.ps1`）で入れる。
* herdr には Windows 版がある。Windows の herdr は `XDG_CONFIG_HOME` が未設定なら `%APPDATA%\herdr\config.toml` を読み、
  `~/.config/herdr` は読まない（一時ディレクトリの config を `herdr config check` に読ませて確かめた）。
  そこで `user/install.sh` は Windows では config を symlink せず、`user/herdr/config.toml` の末尾に
  `[terminal] default_shell`（実行中の Git Bash の `bash.exe`）を足したものを `%APPDATA%\herdr\config.toml` に書く。
  `default_shell` は Windows のパスなので、Linux / macOS と共有する `user/herdr/config.toml` には置けない。
  herdr のオンボーディングが書いた既存の config は、Linux と同じく `config.toml.pre-dotagents` へ退避する。
  `scripts/` は Linux と同じ `~/.config/herdr/scripts` へ symlink する。config.toml のカスタムコマンドが
  `$HOME/.config/herdr/scripts` を指すため。読まれない `~/.config/herdr/config.toml` のリンクは消す。

### Consequences

* Good: 配り方と台帳（settings.json のマージ・hook の登録）が Linux と同じコードを通る。
* Good: repo の編集が symlink 経由ですぐ反映される。`/workflows` の保存ダイアログが symlink を拒否する前提も保たれる。
* Bad: Windows では開発者モードの有効化（管理者権限が 1 回要る）が前提になる。
* Bad: Windows の herdr の config.toml だけはコピーなので、`user/herdr/config.toml` を編集・pull したら
  `user/install.sh` の再実行が要る。
* Bad: Windows にしか無い分岐（symlink の確認・`jq` の shim・`cmd /c`・herdr の config の生成）は Linux のジョブでは通らない。
  `test.yml` の `test-windows` ジョブ（windows-latest）が `tests/test_install.py` と `tests/test_mcp_sync.py` を
  Git Bash で走らせて検証する。テストは Windows でも実行した開発機の設定に触れないよう、`HOME` に加えて
  `USERPROFILE`（apm がホームを決める）と `APPDATA`（VS Code の設定の置き場）も一時ディレクトリに向ける。

## Pros and Cons of the Options

### Git Bash + 開発者モードの native symlink（採用）

* Good: スクリプトの差分が小さく、Linux と同じ挙動になる。
* Bad: 開発者モードが要る。

### Git Bash + コピー / ジャンクション

* Good: 管理者権限が要らない。
* Bad: ファイルはコピーになるので、repo を編集・pull するたびに再実行が要る。
* Bad: `/workflows` の保存ダイアログや agents の配り方が前提にする「ファイル単位の symlink」が崩れる。

### PowerShell の install.ps1

* Good: Git Bash に依存しない。
* Bad: hook と statusLine は bash スクリプトなので、結局 Git Bash は要る。
* Bad: 配布ロジックが 2 系統になり、片方だけ更新される。
