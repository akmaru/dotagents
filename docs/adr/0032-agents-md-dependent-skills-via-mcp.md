---
status: accepted
date: 2026-12-15
decision-makers: akmaru
---

# AGENTS.md が参照する skill は MCP の skill サーバーで配り、install.sh は apm install -g しない

## Context and Problem Statement

[ADR 0023](0023-agents-md-dependent-skills-from-checkout.md) は、`user/AGENTS.md` が参照する skill（`clear-writing`）を
`user/install.sh` が checkout から `apm install -g` すると決めた。その後、2 つのことが変わった。

* [ADR 0030](0030-skills-mcp-server-image-in-dotagents.md) の skill サーバーが、`clear-writing` を含む dotagents の
  skill を MCP で配るようになった。サーバーは `mcp/master-mcp.json` に登録済みで、`mcp/install.sh` が各ツールに登録する
* [ADR 0028](0028-claude-profiles-personal-and-work-config-dirs.md) で会社用のプロファイル `~/.claude-work` を分け、
  `CLAUDE_CONFIG_DIR` がそこを指すマシンができた。そのマシンでは `user/install.sh` が途中で止まる

止まる理由は次のとおり。`apm` は `CLAUDE_CONFIG_DIR` の `skills/` に書こうとするが、`~/.claude-work/skills/clear-writing` は
`~/.claude/skills/clear-writing` への symlink である。`apm` は実体が設定ディレクトリの外にあることを理由に失敗し、
`set -e` により、後に続く herdr・MCP・Hindsight の設定も実行されない（2026-12-15 に APM 0.39.1 で再現）。

AGENTS.md が参照する skill を、これからどの経路で配るか。

## Decision Drivers

* `CLAUDE_CONFIG_DIR` の値によらず、`install.sh` が最後まで進んでほしい
* 同じ skill を 2 つの経路で配ると二重に見え、どちらの版が使われたか分かりにくい
* AGENTS.md と skill の版のずれは小さいほうがよい（ADR 0023 の動機）

## Considered Options

1. MCP の skill サーバーだけで配り、`install.sh` から `apm install -g` を外す
2. `env -u CLAUDE_CONFIG_DIR apm install -g` にして、checkout からの導入を続ける

## Decision Outcome

選択: **1. MCP の skill サーバーだけで配る**（ユーザー決定 2026-12-15）。ADR 0023 を置き換える。

- `user/install.sh` から `AGENTS_MD_SKILLS`、`apm install -g`、`apm` の必須チェックを外す
- AGENTS.md が参照する skill は、ルート `apm.yml` の `marketplace.packages` に載せる。載っていればサーバーが配る
- 会社用のプロファイルへのサーバーの登録は、ADR 0028 の分担に従って dotfiles_fixstars が行う
- 以前の `install.sh` が入れたコピーは自動では消さない。マシンごとに一度、次を実行する

  ```bash
  env -u CLAUDE_CONFIG_DIR apm uninstall -g <checkout>/packages/clear-writing
  ```

### Consequences

* Good: `user/install.sh` が `apm` に依存しなくなり、`CLAUDE_CONFIG_DIR` が会社用を指していても止まらない
* Good: skill の更新が、マシンごとに `install.sh` を再実行しなくても届く
* Bad: AGENTS.md は checkout の更新ですぐ変わるが、skill が変わるのは main へのマージとデプロイの後になる。その間は版が
  ずれる。AGENTS.md が参照するのは skill の名前と役割だけで、核の規則は AGENTS.md 自身にあるため、受け入れる
* Bad: サーバーやネットワークが止まっている間と、サーバーを登録していないプロファイルでは、skill を読めない
* Neutral: marketplace には引き続き載るので、`apm install clear-writing@dotagents` でも入れられる

### Confirmation

* `tests/test_install.py` の `test_install_does_not_call_apm`: 呼ばれると失敗する偽の `apm` を PATH に置き、`user/install.sh` が
  それを呼ばずに成功することを確かめる
* `tests/test_mcp_sync.py`: `akmaru-dotagents` のサーバーが同期先の設定に入ることを確かめる
* `tests/test_skills_mcp.py`: 配る skill の集合が `marketplace.packages` のローカルのパッケージと一致することを確かめる
* `tests/test_user_config.py`: AGENTS.md が `clear-writing` を参照し、その `SKILL.md` が実在することを確かめる

セッションの中で MCP 版の skill が AGENTS.md の記述どおりに呼び出されることを、自動で確かめるチェックは無い。

## Pros and Cons of the Options

### 1. MCP の skill サーバーだけで配る（採用）

* Good: 経路が 1 つになり、`install.sh` から外部の CLI への依存が 1 つ減る
* Bad: checkout と skill の版が一致することを保証できない。ネットワークに依存する

### 2. `env -u CLAUDE_CONFIG_DIR apm install -g` にする

* Good: 変更が 1 行で済み、`install.sh` を実行した時点で AGENTS.md と同じ版が入る。オフラインでも skill を読める
* Bad: MCP 版と二重に見える
* Bad: checkout を更新しても `install.sh` を再実行するまで版がずれる点は、ADR 0023 のまま残る

## More Information

* 置き換える: [ADR 0023](0023-agents-md-dependent-skills-from-checkout.md)
* 関連: [ADR 0028](0028-claude-profiles-personal-and-work-config-dirs.md)（プロファイルの分担）、
  [ADR 0030](0030-skills-mcp-server-image-in-dotagents.md)（skill サーバー）
