# skills-mcp

dotagents の skill を、MCP の Skills 拡張（`io.modelcontextprotocol/skills`）と Streamable HTTP で配るサーバー。
決定と理由は [ADR 0030](../docs/adr/0030-skills-mcp-server-image-in-dotagents.md)。

イメージは `ghcr.io/akmaru/dotagents-skills-mcp`（amd64 と arm64）。動かしているのは private リポジトリ
akmaru/ai-cluster の k3s クラスタで、`https://skills.akmaru.dev/mcp` で配っている。

## 構成

| ファイル | 役割 |
|---|---|
| `select_skills.py` | ルートの `apm.yml` の `marketplace.packages` のうち `./packages/` のものを選び、`.apm/skills/<name>/` を集める。symlink・`__pycache__`・バイナリを除く。dotagents に固有の知識はここだけにある |
| `server.mjs` | 1 つのディレクトリの skill を `loadSkills(root, { strict: true })` で読み、`/mcp` で配る。`/healthz` は起動の確認用 |
| `verify.mjs` | 起動したサーバーにつなぎ、`skills/list` の一覧と全 `SKILL.md` の digest を確かめる。CI が使う |
| `Dockerfile` | 選び出し（Python）→ 依存（`npm ci --omit=dev`）→ 実行の 3 段。コンテキストはリポジトリのルート |

## 手元で動かす

```bash
uv run python skills-mcp/select_skills.py . /tmp/skills
cd skills-mcp && npm ci
SKILLS_DIR=/tmp/skills PORT=8080 node server.mjs
node verify.mjs http://localhost:8080/mcp /tmp/skills   # 別の端末で
```

イメージで動かす場合:

```bash
docker build -f skills-mcp/Dockerfile -t skills-mcp:local .
docker run --rm -p 8080:8080 skills-mcp:local
```

## タグ

| タグ | 不変か | 用途 |
|---|---|---|
| `1.<main のコミット数>.0` | 不変 | ai-cluster の Argo CD Image Updater が `1.x` で追う |
| `sha-<コミット>` | 不変 | コミットまで辿るとき |
| `latest` | 上書き | 手元で試すとき。**互換性の保証は無く、常に最新のもの** |

ポート・環境変数・ヘルスチェックのパスなど、ai-cluster のマニフェストも直す必要がある変更をしたときは、
メジャー番号（`1`）を上げる。Image Updater の自動更新はそこで止まり、ai-cluster 側を手で直す。
