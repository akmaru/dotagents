# hindsight

[Hindsight](https://github.com/vectorize-io/hindsight) をエージェントの長期記憶として使うためのセットアップ資産。

サーバー側とクライアント側を分けている。このディレクトリが持つのはクライアント側だけで、サーバーは
[akmaru/ai-cluster](https://github.com/akmaru/ai-cluster)（private） の k3s クラスタの上で動く。
以前の構成（ローカル常駐の [ADR 0007](../docs/adr/0007-hindsight-setup-assets.md)、EC2 の Docker Compose の
[ADR 0011](../docs/adr/0011-hindsight-on-aws.md)）は、移行にともない削除した。

```
サーバー側 (akmaru/ai-cluster)                          クライアント側
hindsight.akmaru.dev (EC2 1 台の k3s)        ←────  Claude Code / VS Code / GitLab Duo
  ├─ traefik + cert-manager  TLS 終端 (Let's Encrypt)    MCP: https://hindsight.akmaru.dev/mcp/personal/
  ├─ hindsight-api ApiKeyTenantExtension で認証            Authorization: Bearer <key>
  ├─ postgres      pgvector、データ用 EBS 上、日次スナップショット
  └─ scanner       識別子の破損を定期検出 (下記の既知の罠への対症療法)
```

## サーバー

構成・デプロイ・運用の手順は [akmaru/ai-cluster](https://github.com/akmaru/ai-cluster)（private） にある。マニフェストは `apps/hindsight/`、設計は
`docs/internal/design/cluster.md`。Argo CD が git から反映するので、サーバーの上で手を動かすことは基本的に無い。
API キーなどの秘密は、以前と同じ SSM Parameter Store の `/hindsight/*` に置いてある。

疎通確認:

```bash
curl -s https://hindsight.akmaru.dev/health
```

### 他インスタンスからの移行

```bash
hindsight-admin export-bank -b <bank_id> -o <archive>   # 移行元で。埋め込みを含まないポータブルな ZIP
# クラスタに対して kubectl が使える環境で
kubectl -n hindsight exec -i deploy/hindsight-api -- sh -c 'cat > /tmp/bank.zip' < <archive>
kubectl -n hindsight exec deploy/hindsight-api -- hindsight-admin import-bank -a /tmp/bank.zip
```

## クライアント側のセットアップ

ルートの `install.sh` から呼ばれる。単独でも実行できる。

```bash
./install-client.sh
```

`${XDG_CONFIG_HOME}/mcp/master-mcp.d/hindsight.json` を生成し、`mcp/sync-mcp.sh` を実行する。これで Claude Code / Claude Desktop / VS Code / GitLab Duo すべてに配布される。
接続先は既定で `https://hindsight.akmaru.dev/mcp/personal/`（`HINDSIGHT_MCP_URL` で上書き可）。
バンクは URL パスで固定する。`/mcp` だと multi-bank モードになり、既定バンクが空の `default` になるため、
エージェントが `bank_id` を渡し忘れた retain / recall が `personal` に届かない。バンクの解決順は
URL パス → `X-Bank-Id` ヘッダ → `HINDSIGHT_MCP_BANK_ID`（[MCP server docs](https://hindsight.vectorize.io/developer/mcp-server)）。

### API キーの登録

値は SSM Parameter Store にある。

```bash
aws ssm get-parameter --profile maru --name /hindsight/tenant_api_key --with-decryption --query Parameter.Value --output text
```

`api-key.sh` が次の順で探す。macOS と Linux のどちらでも使える。

| 順 | 場所 | 登録方法 | 向き |
|---|---|---|---|
| 1 | 環境変数 `HINDSIGHT_MCP_API_KEY` | `export` | CI・コンテナ |
| 2 | macOS Keychain | `security add-generic-password -a "${USER}" -s hindsight-mcp-api-key -w` | Mac |
| 2 | libsecret（`secret-tool`） | `secret-tool store --label='Hindsight MCP API key' service hindsight-mcp-api-key` | Linux デスクトップ |
| 3 | `~/.config/hindsight/mcp-api-key`（600） | `mkdir -p ~/.config/hindsight && (umask 077 && printf '%s\n' '<key>' > ~/.config/hindsight/mcp-api-key)` | ヘッドレス Linux |

キーが無い場合、既定 URL 向けにはフラグメントを書かず、上の登録方法を案内して正常終了する（キー無しの設定を配ると
全クライアントが 401 になるだけなので）。`install.sh` 全体は止まらない。`HINDSIGHT_MCP_URL` を明示した場合は
認証を無効にした開発用インスタンスとみなし、ヘッダなしで書く。

確認:

```bash
claude mcp list | grep hindsight
```

以前 `claude mcp add --scope local` で個別に登録していた場合は、user スコープと二重になるので削除する。

```bash
claude mcp remove --scope local hindsight
```

## Control Plane (Web UI)

サーバーには置かず、見たいときにローカルで起動して AWS の API に繋ぐ。

```bash
./control-plane.sh        # http://localhost:19999
```

`npx -y @vectorize-io/hindsight-control-plane` を、Keychain `hindsight-mcp-api-key` のキーを
`HINDSIGHT_CP_DATAPLANE_API_KEY` に載せて起動する。バンクとメモリの一覧、エンティティのグラフ、取り込み履歴、
recall の試験実行ができる。UI 自体に認証はないので `--hostname localhost`（ループバック限定）を外してはいけない。

Control Plane の既定ポートは 9999 だが、ありふれた番号で他のローカルサービスと衝突しやすいため 19999 にずらしている。

**`--hostname 127.0.0.1` にしてはいけない。** 全ページが 307 で自己リダイレクトし `ERR_TOO_MANY_REDIRECTS` になる。next-intl のミドルウェアが生成する rewrite 先が常に `localhost` という綴りで組み立てられ、サーバー自身の HOSTNAME 文字列が一致しないと rewrite が内部処理されずリダイレクトとして漏れるため（[issue #1926](https://github.com/vectorize-io/hindsight/issues/1926)、CLOSED だが 0.9.2 でも未修正）。どちらの指定でもループバック限定でバインドするので、露出の差はない。

macOS では `localhost` 指定時に IPv6 ループバック `[::1]` のみに bind されるため、`127.0.0.1:19999` ではなく `localhost:19999` でアクセスする。

## 既知の罠

- **`HINDSIGHT_API_LLM_PROVIDER` を設定し忘れると 401 になる。** 未設定だと `config.py` の `DEFAULT_LLM_PROVIDER="openai"` にフォールバックし、Anthropic のキーを OpenAI のエンドポイントへ送る。ai-cluster の `apps/hindsight/hindsight-api.yaml` で設定済み。
- **出力言語を固定すると識別子保護が巻き添えで外れる。** `HINDSIGHT_API_LLM_OUTPUT_LANGUAGE` を設定すると、`engine/consolidation/prompts.py` は言語ルールを二者択一で組み立てているため、未設定のときだけ入る `_DEFAULT_LANGUAGE_RULE`（"Proper nouns, identifiers, and units stay verbatim." を含む）がブロックごと落ち、代わりに `prompt_utils.output_language_directive` の「エンティティ名を含め全て翻訳しろ」だけが残る。結果 identifier が日本語化されて潰れる (`hindsight-mcp-api-key` → `hindsightmcpapikey`、`t4g.medium` → `t4gmedium`)。retain 側 (`engine/retain/fact_extraction.py`) はさらに悪く、テンプレート本体の「翻訳は STRICTLY FORBIDDEN」(`:822`) と末尾の翻訳ディレクティブ (`:1278`) が**同時に載る** — consolidation にある排他制御が無い。このため 2026-09-23 にこの設定をやめた ([ADR 0019](../docs/adr/0019-output-language-via-retain-mission.md))。
- **未設定だと retain が投入テキストを別言語に翻訳することがある。** 地の文の日本語が少なく、コード片や識別子が濃い入力では、英語や中国語の fact が保存される (`dry-run-extract` で実測: 8 回中 2 回しか日本語を保たなかった)。バンクの `retain_mission` に「出力は地の文の言語で書く。コード片・ファイルパス・識別子・英語の引用が多く含まれていても、それらは言語判定の材料にしない。」を置くと 5/5 で日本語になった。consolidation 側は同じ検証ができない (`dry-run-extract` は retain しか通らない) ので、ai-cluster の `apps/hindsight/scanner/` の `finding_count` で事後に見る。
- **`reflect` は記憶にない情報を捏造する。** 既定の `claude-haiku-4-5` では顕著で、directive も無視する。ai-cluster の `apps/hindsight/hindsight-api.yaml` で reflect を `claude-sonnet-5` に上げている。事実確認には `recall`（保存された fact をそのまま返す）を使い、`reflect` の出力は検証する。
- **`reflect` の wall timeout は既定 300 秒しかなく、正常系を切る。** mental model / ナレッジページの本文生成は `reflect_async` を通るため、この制限がそのまま効く（公式ドキュメント configuration の 「Internal recall (used by mental model refresh)」節）。タグで絞れないページの生成は実測 276 秒かかり、記憶が増えれば確実に超える。ai-cluster の `apps/hindsight/hindsight-api.yaml` で `HINDSIGHT_API_REFLECT_WALL_TIMEOUT=900` に上げている。retain 側の `HINDSIGHT_API_RETAIN_WALL_TIMEOUT` は既定 3600 秒で、`worker/poller.py` のコメントも「本当に詰まったときだけ発火させる」と書いている。reflect だけ 5 分という非対称に注意。なお探索は `HINDSIGHT_API_REFLECT_MAX_ITERATIONS=10` で打ち切られるので、時間を与えても無限には走らない。

## hindsight-admin

`export-bank` / `import-bank`（埋め込みを含まないポータブルな ZIP）のほか
`backup` / `restore` / `run-db-migration` / `worker-status` などがある。
