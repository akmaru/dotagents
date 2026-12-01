---
status: accepted
date: 2026-11-26
decision-makers: akmaru
---

# skill を MCP で配るサーバーのコードとイメージを dotagents に置き、skill を焼き込んだ public なイメージとして公開する

## Context and Problem Statement

dotagents の skill を、APM でインストールしたマシンの Claude Code 以外からも使いたい。動機は 3 つある。
(1) claude.ai のチャットからも使う。(2) Claude を起動しうるマシンが複数あり、マシンごとに skill を入れたくない。
(3) 会社で配るスキル集を作る前に、自分の用途で配り方を試す。

MCP の Skills 拡張（`io.modelcontextprotocol/skills`）を使うと、MCP サーバーが skill を配れる。手元の PoC では、
`@modelcontextprotocol/server@2.4.0` の `loadSkills` で dotagents の `SKILL.md` をそのまま配れることを確かめた。
このサーバーは、AI 用のクラスタ（private リポジトリ `akmaru/ai-cluster`、k3s と Argo CD）の pod として動かす。

決めることは 4 つある。(1) サーバーのコードとコンテナイメージをどのリポジトリに置くか。(2) skill をイメージに
入れるか、実行時に取得するか。(3) イメージのバージョンをどう付け、どれだけ残すか。(4) CI で何を、どのジョブで
確かめるか。

## Decision Drivers

* サーバーは `packages/<name>/.apm/skills/<name>/` という dotagents 独自の構成から skill を集める。構成とサーバーが
  別々に変わると、サーバーが黙って skill を読めなくなる
* CI で検証したものと、クラスタで動くものを一致させたい
* skill の更新は、人手を介さずクラスタまで届けたい（動機 2）
* コードにも配る skill にも秘密は無い。イメージを private にすると、pull 用のトークンを管理する必要が生じる
* EC2 は t4g（arm64）。Argo CD Image Updater の `semver` 方式はイメージのアーキテクチャで絞り込めない
* PR の CI には、レジストリへの書き込みを要らなくしたい

## Considered Options

コードとイメージの置き場:

1. dotagents に置き、dotagents の CI でビルドして public なイメージとして ghcr に公開する
2. ai-cluster（private）に置き、private なイメージとしてビルドする
3. 汎用のサーバーとして、独立した public リポジトリに置く
4. イメージを作らず、Node.js の公式イメージの起動時に dotagents から取ったコードで `npm ci` する

skill の取り込み方:

* X. イメージのビルド時に、同じコミットの skill を焼き込む
* Y. イメージにはサーバーだけを入れ、git-sync のサイドカーが実行時に dotagents の main から skill を取る

バージョニング:

* V1. `1.<main のコミット数>.0` と `sha-<コミット>`。メジャー番号は手で上げる
* V2. 可変タグ `main` を digest で追う
* V3. CalVer（`2026.11.26` など）
* V4. `sha-<コミット>` だけにし、ビルド日時で新旧を決める

## Decision Outcome

選択: **1（dotagents に置き、public なイメージとして公開する）、X（焼き込む）、V1 に `latest` を足す**。
サーバーが起動し、MCP 経由で skill を読み込めることまでの検証を dotagents の責務にする。

### イメージ

* イメージ名は `ghcr.io/akmaru/dotagents-skills-mcp`。amd64 と arm64 を束ねたマルチアーキテクチャのイメージにする
* 中身は、Node.js のベースイメージ（digest で固定）、サーバーのコード、本番の依存パッケージ、配る skill の
  `.apm/skills/<name>/` の中身だけにする。`user/`、`hindsight/`、`docs/`、`tests/`、各パッケージの `apm.yml`・
  `README.md`・`docs/internal/specs/` は入れない
* 配る skill は、ルート `apm.yml` の `marketplace.packages` のうち、`source` が `./packages/` で始まるものにする。
  外部を参照するパッケージ（`skill-creator` など）は配らない。APM で配る集合と MCP で配る集合をずらさないためと、
  イメージの中身を dotagents の 1 コミットだけで決めるため
* skill を選び出して `/skills/<name>/` に集める処理は、Python のスクリプトにし、Dockerfile のマルチステージ
  ビルドの Python の段階で実行する。このとき `__pycache__/` などのバイナリと symlink を除く
  （SDK の `nodeSkillFiles` は symlink を含む skill を丸ごと読み飛ばし、Claude Code はバイナリを読まない）
* サーバーは「1 つのディレクトリの skill を `loadSkills(root, { strict: true })` で読み、Streamable HTTP で配る」
  だけの汎用のコードにする。dotagents 固有の知識は選び出しの段階に集める

### タグ

1 回のビルドで次の 3 つのタグを付ける。

| タグ | 不変か | 使う人 |
|---|---|---|
| `1.<main のコミット数>.0` | 不変 | ai-cluster の Image Updater（`semver` 方式、制約 `1.x`） |
| `sha-<コミット>` | 不変 | 人がコミットまで辿るとき |
| `latest` | 上書き | 手元で試すときなど。互換性の保証は無い |

* メジャー番号は、ai-cluster のマニフェストも直す必要がある変更（ポート、環境変数、ヘルスチェックのパスなど）を
  したときだけ手で上げる。Image Updater の制約が `1.x` なので、メジャー番号を上げると自動更新が止まる
* `latest` は、ビルドしたコミットが今も main の先頭であるときだけ付ける。ワークフローの `concurrency` でも
  ビルドを 1 本ずつ実行する。続けてマージしたとき、古いビルドが `latest` を上書きしないようにするため
* ai-cluster のマニフェストには `latest` を書かない

### 保持

* 当面は、すべての版を削除せずに残す。自動の削除も入れない
* ghcr は public のパッケージを無料としており、課金は版の数ではなく容量と転送量で計算される
  （[GitHub Packages の課金](https://docs.github.com/en/billing/concepts/product-billing/github-packages)）
* 古いイメージを消すと、ai-cluster の過去のコミットに戻しても pull するイメージが無くなる
* GitHub が Container registry の課金を始めると通知したときか、版が増えて探しにくくなったときに見直す。
  その際は、アーキテクチャごとのイメージを束ねている目次（index）を区別できる削除ツールを使う

### CI

ワークフローは `.github/workflows/skills-mcp-image.yml` の 1 ファイルにする。起動するのは、main への push と
main への PR のうち、サーバーのコード、Dockerfile、選び出しのスクリプト、`packages/**`、`apm.yml` が変わったとき。

| ジョブ | ランナー | 中身 |
|---|---|---|
| `build-and-verify`（アーキテクチャごとの matrix） | amd64 は `ubuntu-24.04`、arm64 は `ubuntu-24.04-arm` | `docker buildx build --load` でビルドし、イメージを起動する。MCP のクライアントで `skills/list` の一覧が `/skills/` の一覧と一致すること、全 skill の `SKILL.md` が読めて digest の検証が通ることを確かめる。main のときだけ、検証が通ったイメージをアーキテクチャごとのタグで push する |
| `publish`（main のときだけ） | `ubuntu-24.04` | 2 つのアーキテクチャのイメージを `docker buildx imagetools create` で束ね、上の 3 つのタグを付ける |

* PR ではイメージを push しない。PR のイメージを使う人がおらず、保持の方針で溜まり続けるため
* 選び出しの処理と、Claude Code の上限（テキストファイル 1 つにつき 100 KB、skill 1 本につき 400 KB、
  バイナリを含まない）の検査は、`tests/` の pytest に置き、既存の `test.yml` の `test` ジョブで実行する。
  「何を配るか」は `test`、「配れるか」は `build-and-verify` が確かめる

### Consequences

* Good: コードと skill が必ず同じコミットになり、CI で検証したイメージがそのままクラスタで動く
* Good: dotagents の構成を変える PR で、サーバーが読めなくなることを同じ PR の CI で検出できる
* Good: public なイメージなので、ai-cluster は pull 用の認証情報を持たずに済む
* Good: サーバー本体は汎用なので、社内のスキル集でも選び出しの段階を差し替えれば使い回せる見込み（推論）
* Bad: skill を変えるたびにイメージを作り直す。クラスタへの反映は Image Updater の検知の間隔だけ遅れる
* Bad: dotagents に「常駐するサーバー」と「イメージを公開する CI」が加わり、APM のマーケットプレイスより責務が広がる
* Bad: コミット数での採番は、main が強制 push で書き換えられないことを前提にする
* Bad: public な版は、ダウンロードが 5,000 回を超えると削除できない
  （[Deleting and restoring a package](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)）。
  `latest` が広く pull されると、将来消せない版が出うる
* Neutral: `latest` にはメジャー番号の門が効かない。README に「互換性の保証が無い、常に最新のもの」と書く
* Neutral: main では、束ねる前のアーキテクチャごとのイメージも ghcr に残る

### Confirmation

* `tests/test_skills_mcp.py`（`test.yml` の `test` ジョブ）: 選び出しの結果が、`marketplace.packages` のローカルの
  パッケージの集合と一致すること。バイナリ・symlink・`__pycache__` が含まれないこと。Claude Code の上限を超えないこと。
  skill のディレクトリが見つからないときに、黙って減らさずに失敗すること
* `.github/workflows/skills-mcp-image.yml` の `build-and-verify`: 起動したイメージに `skills-mcp/verify.mjs` で
  つなぎ、`skills/list` の一覧が焼き込んだ skill のディレクトリと一致すること、すべての `SKILL.md` が読めて
  サイズと digest の検証が通ることを、アーキテクチャごとに確かめる

既存の `tests/test_apm.py` は、マーケットプレイスのローカルのパッケージと `packages/` のディレクトリ、
マーケットプレイスでの名前とパッケージの名前が一致することを検証している。選び出しが前提にする
「マーケットプレイスとパッケージが揃っている」状態は、この既存のテストが守る。

## Pros and Cons of the Options

### 1. dotagents に置き、public なイメージとして公開する（採用）

* Good: 構成の変更とサーバーの修正を 1 つの PR にまとめられる。`.claude-plugin/marketplace.json` を dotagents で
  生成しているのと同じく、配布経路の 1 つとして扱える
* Good: CI がイメージそのものを起動して検証できる
* Good: 隠すものが無く、pull 用の認証情報が要らない
* Bad: dotagents の責務が、skill と設定の配布元からサーバーの実装と公開まで広がる

### 2. ai-cluster に置き、private なイメージにする

* Good: 社内と同じ「private なコードとイメージ」の運用を練習できる
* Bad: dotagents が検証できるのはコードまでで、Node.js のバージョンやイメージに入るファイルの違いで
  「dotagents では通るが本番では動かない」が起こりうる
* Bad: pull 用のトークンを SSM に置き、ESO で同期する秘密が 1 つ増える

### 3. 独立した public リポジトリに置く

* Good: dotagents の責務が混ざらない。社内でも同じイメージを設定だけ変えて使える
* Bad: dotagents の構成を変えた PR が通った後に、サーバーが黙って skill を読めなくなりうる

### 4. イメージを作らない

* Good: ビルドと公開の CI が要らない
* Bad: 起動のたびに npm から取るので、npm 側の障害で起動できなくなる。動く中身も起動のたびに変わりうる

### X. skill を焼き込む（採用）

* Good: 検証の対象が、実際に配る skill そのものになる。サイドカーが要らない
* Bad: skill の更新のたびにイメージのビルドとタグの更新が要る。自動化は Image Updater に頼る

### Y. git-sync で実行時に取る

* Good: skill の更新が、イメージのビルドなしで届く
* Bad: タグを固定した古いサーバーが、新しい構成の skill を読めないことが起こりうる。CI で検証した skill と
  配る skill がずれる

### V1. `1.<コミット数>.0` と `sha-<コミット>`（採用）

* Good: タグが不変で、番号だけで新旧が分かり、`sha-` のタグでコミットまで辿れる
* Good: メジャー番号を、自動更新を止める門として使える
* Bad: 強制 push で main の履歴が変わると、番号が重複・逆転しうる

### V2. 可変タグを digest で追う

* Good: 最も簡単
* Bad: マニフェストに書かれるのが digest なので、どのコミットか人には読めない

### V3. CalVer

* Bad: 1 日に 2 回マージすると同じタグになる。日付の後ろに通し番号を付けられるかは確かめられなかった

### V4. ビルド日時で新旧を決める

* Bad: Image Updater が毎回レジストリからメタデータを取るので判定のコストが高い。ビルド日時を固定する
  再現可能なビルドと両立しない

## More Information

* クラスタの構成は ai-cluster の ADR 0002（single-node k3s with Argo CD and ESO）。Hindsight の置き場を決めた
  [ADR 0011](0011-hindsight-on-aws.md) は、ai-cluster の ADR 0002 が置き換える
* [MCP Skills 拡張: Skills overview](https://modelcontextprotocol.io/extensions/skills/overview)、
  [Argo CD Image Updater の更新方式](https://argocd-image-updater.readthedocs.io/en/stable/basics/update-strategies/)、
  [Docker: 複数のランナーでマルチプラットフォームのイメージをビルドする](https://docs.docker.com/build/ci/github-actions/multi-platform/#distribute-build-across-multiple-runners)
* Image Updater の書き戻しの方法は ai-cluster 側で決めた。`argocd` 方式で、ai-cluster にタグのコミットを作らない
  （ai-cluster の設計書。条件付きで、満たさなければ `git` 方式）
* 未確認: `strict: true` の `loadSkills` が、frontmatter の不備で本当に失敗するか。`ubuntu-24.04-arm` のランナーを
  public リポジトリで無料で使えるか。検証したアーキテクチャごとのイメージを、同じ digest のまま束ねられるか
