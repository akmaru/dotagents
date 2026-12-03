# plan-tracker の設計（試作版）

作業の現在地と残件を、Claude Code の画面に常に表示する mod の仕組み。何を満たすかは
[仕様書](../internal/specs/0001-plan-tracker.md) に書く。本書の API の記述は Claude Code 2.1.332 の
型定義（`plugin-authoring` skill が書き出す `claude-code.d.ts`）と、同 skill の `reference.md` に基づく
（2026-12-03 時点）。

## 用語

工程・残件・要判断・工程の残り・DoD の残り・抽出・変化の定義は仕様書に従う。

| 語 | 意味 |
|---|---|
| **計画**（plan） | 1 セッションの目的・工程・残件・変化の履歴をまとめたデータ。mod が 1 つだけ持つ |
| **項目**（todo） | 残件のうち、工程以外のもの（要判断と DoD）を mod の中で表すデータ。工程は別の構造で持つ |
| **エンジン** | Claude Code 本体のうち、mod の hook を呼び出し、mod に `$` を渡す部分 |
| **`$`** | エンジンが hook に渡す操作の窓口。`$.tool.register` のように「名詞.動詞」で呼ぶ |
| **hook** | `on(イベント名, 条件, 関数)` で登録する関数。形は `($, e, next)` で、`e` はイベントの入力、`next(e)` は下の層（他の mod とエンジン本来の処理）を実行して結果を返す |

## 全体像

```
                 ┌──────────────── mod: plan-tracker ─────────────────┐
 Claude ─call──▶ │ tool.run (plan)             工程の置き換え・DoD      │──┐
 Claude ─call──▶ │ tool.call (AskUserQuestion)  前: 要判断に追加 / 後: 片付け│──┤
 ターン終了 ────▶ │ turn.complete               抽出 ─▶ 引用の照合        │──┼─▶ $.state ─▶ 帯 / pane / ダイアログの上
 開発者 ─press─▶ │ ボタン（帯の取り消し・pane の状態変更）               │──┘      │
                 │ prompt.compose              固定の規約文を 1 節足す    │         ▼
                 │ session.start               登録・復元                │◀── $.store
                 └────────────────────────────────────────────────────┘
                     options.extractModel（設定メニューで変える）─▶ 抽出のモデル
```

| 部品 | 使う API | 仕様書の基準 |
|---|---|---|
| 1. `plan` ツール | `$.tool.register` + `tool.run` hook | AC3〜AC6 |
| 2. 抽出 | `turn.complete` hook + `$.model.complete` | AC10〜AC14 |
| 3. `AskUserQuestion` からの収集 | `tool.call` hook | AC17 |
| 4. 合流・変化・取り消し | 純粋な関数（`plan.ts`） | AC5, AC13, AC15, AC16 |
| 5. 誘導 | `prompt.compose` hook + ツールの説明文 | AC9 |
| 6. 設定 | `plugin.json` の `userConfig` | AC19 |
| 7. 保存と復元 | `$.state`（`atom`）+ `$.store` | AC20 |
| 8. 表示 | `ui.render`（`AbovePrompt` / `Pane` / `AskUserQuestion`）+ `/plan` | AC7, AC8, AC15, AC16, AC18 |

## データの形

```ts
type Plan = {
  goal: string
  steps: Step[]
  todos: Todo[]
  changes: Change[]              // 古い順。帯は最後の 1 件を出す
  updatedAt: string
}
type Step = {
  id: string; title: string
  status: 'todo' | 'doing' | 'done' | 'skipped' | 'blocked'
  note?: string
  children?: Omit<Step, 'children'>[]          // 子は 1 段まで
}
type Todo = {
  id: string                                    // 正規化した text のハッシュ
  kind: 'judgement' | 'dod'                     // 要判断 / DoD
  text: string
  status: 'open' | 'done' | 'dropped'
  source: 'extract' | 'ask' | 'plan'            // どの経路で入ったか
  resolution?: string                           // 答え・決まった内容・満たした根拠
  setBy?: 'extract' | 'ask' | 'plan' | 'user'   // 最後に状態を変えた経路
  hidden?: boolean                              // 取り消しで「消えた」項目。一覧に出さないが、再追加を防ぐために残す
}
type Change = {
  id: string
  at: string
  origin: 'extract' | 'ask'
  added: { todoId: string; quote: string }[]
  resolved: { todoId: string; from: Todo['status']; to: Todo['status']; resolution?: string; quote: string }[]
  undone?: boolean
}
```

残件の数は次のように数える。

- 要判断: `kind: 'judgement'` かつ `status: 'open'` かつ `hidden` でない項目の数
- 工程: `status` が `todo` / `doing` / `blocked` の工程（子を含む）の数
- DoD: `kind: 'dod'` かつ `status: 'open'` かつ `hidden` でない項目の数

## 1. `plan` ツール

### 登録と呼び出しの流れ

1. `session.start` hook で `$.tool.register({ name: 'plan', description, inputSchema, isDeferred: false })`
   を呼ぶ。Claude には `mcp__plan-tracker__plan` という名前のツールとして見える。
2. Claude がこのツールを呼ぶと、エンジンは許可の確認（permission）の後で `tool.run` イベントを発火する。
3. mod は `on('tool.run', { tool: 'mcp__plan-tracker__plan' }, hook)` でそれを受け、入力を検証し、
   `$.state` の計画を更新し、短い結果（「3/6 工程目: テスト追加。残り 7」など）を返す。
4. `$.state` が変わると、それを描画中に読んだ帯と pane だけが再描画される。

どの hook も答えないツール呼び出しは失敗する（`reference.md` の「Tools and agent types the model can call」）。
つまり、ツールの実体は登録した名前に対応する hook である。

### `isDeferred: false` にする理由

`$.tool.register` で登録したツールは、既定では ToolSearch の後ろに置かれる。ToolSearch とは、ツールの
名前だけをプロンプトに載せ、モデルが必要になったときに定義（説明文とスキーマ）を読み込む仕組みである。
この状態では、Claude は説明文を読む前に、名前だけで「使うか」を判断することになり、呼ばれにくい（推測）。
`isDeferred: false` にすると、定義が最初からプロンプトのツール一覧に載る。

### 入力

```ts
type PlanInput = {
  goal: string
  steps: Step[]                                  // 全体を渡す。保存している工程を丸ごと置き換える
  todos?: { id?: string; kind: 'judgement' | 'dod'; text: string;
            status: 'open' | 'done' | 'dropped'; resolution?: string }[]
}
```

**工程は全体を置き換える。** 差分で更新する方式（`add_step` / `set_status` などの操作を分ける）にしない
理由は 3 つある。

- **取りこぼしが起きない**: 差分方式では、Claude が更新を 1 回忘れると、mod 側の計画と Claude の
  頭の中の計画のずれが残り続ける。全体を置き換える方式なら、次の呼び出しで揃う。
- **ID の参照ミスが起きない**: 差分方式では、Claude が既存の工程の ID を覚えて指定する必要がある。
- **検証が 1 か所で済む**: 「`doing` は 1 つだけ」「ID は重複しない」を、置き換える前に計画全体で確かめれば
  よい。

代わりに、呼び出しのたびに工程の全体を出力するぶんのトークンを使う（仕様書の D2）。

**項目は置き換えない。** `todos` は「4. 合流」の規則で既存の一覧に足すか、状態を反映するだけである。
項目の主な入口は抽出であり、`plan` で全体を置き換えると抽出で入った項目を消してしまうからである（AC5）。
Claude が `todos` を使うのは、自分で立てた DoD を足すときと、既存の項目を片付いた・不要にするときである。
`plan` による項目の変更は変化の履歴に入れない（変化は抽出と `AskUserQuestion` に限る。仕様書の用語）。

検証で弾いたときは `{ deny: 理由 }` を返し、計画は変えない。Claude にはエラーとして理由が届くので、
Claude は直して呼び直せる。

### 説明文

説明文は、Claude が「いつ・何のために呼ぶか」を判断する唯一の材料である。新しいモデルは書き出さなくても
作業を追えるので、「あなたのため」と書くと Claude が不要と判断しうる（推測）。そこで「ユーザーに見せるため」と
目的を明記する。

```
ユーザーの画面に、作業の工程と現在地と、完了までの残件を表示するためのツール。あなた自身の記憶のためではない。
3 工程以上かかる依頼を受けたら、作業を始める前に呼ぶ。工程を始めた・終えた・増えた・減ったときに呼ぶ。
毎回、工程の全体を渡す（差分ではない）。doing は常に 1 つだけにする。
作業の完了の条件（DoD）を自分で立てたら todos に kind: dod で書く。満たしたら status: done にする。
ユーザーへの質問や決めるべき論点は会話から自動で集められるので、書く必要はない。
既にある残件を片付いた・不要にしたいときだけ todos に書く。
```

## 2. 抽出

### 流れ

```
turn.complete
  └▶ hook
       ├ ① next(e) でエンジン本来の処理を先に終わらせる
       ├ ② 入力をまとめる: このターンの開発者のプロンプト、Claude の最後の返答、片付いていない項目（id 付き）
       ├ ③ $.model.complete({ model: options.extractModel, system, prompt, effort: 'low' })
       ├ ④ 応答を JSON として読む。読めなければ諦める（AC14）
       ├ ⑤ 引用の照合: quote が元の文字列に含まれないものを捨てる（AC11）
       └ ⑥ merge で $.state に反映し、残ったものを 1 件の変化として changes に足す
            → 帯・pane が再描画
```

`$.model.complete` は、会話の履歴を持たずに 1 回だけ補完させる mod 向けの API である。セッションと同じ
認証で動き、費用はセッションの費用に計上され、`/usage` で mod の分が区別して表示される。呼び出しは
reject せず、常に `isAnswered` で成否を返す（`reference.md`）。このため、③ の失敗は戻り値で判定できる。

会話の全履歴を前提に問える `$.model.fork` は使わない。fork は毎ターン会話全体をキャッシュから読むので、
会話が長いほど重くなる。抽出に要るのは ② の 3 つだけである。

⑤ の後に追加も消し込みも残らなかったときは、変化を足さない。帯の 2 行目は前の変化のまま残る（AC15）。

### 抽出用のモデルへの指示と応答の形

指示文（system）は固定の文面にし、`cache: true` を付けて送る。毎ターン同じ先頭部分がキャッシュから
読まれるようにするためである。

```
あなたは開発者と AI アシスタントの会話から、作業を完了する前に片付いている必要がある事柄を抜き出す。
2 種類を区別する。
- judgement: 決める必要があるが、まだ決まっていない事柄。アシスタントがユーザーに問うているもの、
  アシスタントやユーザーが「決める必要がある」と挙げた論点を含む。
- dod: 作業の完了の条件のうち、まだ満たされていないもの。ユーザーかアシスタントが述べた完了の条件、
  完了の前に確かめる必要があると述べられた事柄を含む。完了を妨げない「分からないこと」は含めない。
作業の手順（これから行う工程）は抜き出さない。
入力: 今回のユーザーの発言、今回のアシスタントの返答、片付いていない項目（id 付き）。
出力は JSON のみ:
{ "add":     [{ "kind": "judgement" | "dod", "text": "...", "quote": "..." }],
  "resolve": [{ "id": "...", "status": "done" | "dropped", "resolution": "...", "quote": "..." }] }
quote は根拠の文を、今回のユーザーの発言かアシスタントの返答から原文のまま写す。根拠の文を写せないものは
出力しない。片付いていない項目と同じ内容は add に入れない。
```

### 引用の照合

モデルの出力のうち、`quote` が「開発者のプロンプトと Claude の返答をつないだ文字列」に含まれないものは、
コードで捨てる。比較は空白と改行を詰めた文字列の部分一致で行う。

この照合で防げるのは「原文に無い項目のでっち上げ」と「無い発言を根拠にした消し込み」である。
「引用した文が本当に答えになっているか」という判断の誤りは防げない。それは開発者が帯の取り消しか pane の
ボタンで戻す（AC15, AC16）。

### 遅延

抽出はターンの後に走るので、帯への反映は抽出のモデルの応答時間だけ遅れる。hook が `$.model.complete` を
待つ間、次のプロンプトの入力が止まるかは未確認である。止まるなら、① の後に抽出を `await` せずに走らせる
形に変える（その形で最後まで実行されるかも未確認）。

## 3. `AskUserQuestion` からの収集

`AskUserQuestion` はエンジンに組み込みのツールで、mod が定義したものではない。mod は
`on('tool.call', { tool: 'AskUserQuestion' }, hook)` で、その呼び出しの前後に割り込む。抽出より先に、
確実に要判断に入れられる経路として残す。

```ts
on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
  const added = e.input.questions.map(q => toTodo('judgement', q.question, 'ask'))
  await update($, plan, p => merge(p, { add: added }, { origin: 'ask', asking: ids(added) }))  // 1. 前
  const ran = await next(e)                                    // 2. エンジンがダイアログを出し、答えを待つ
  if (!('deny' in ran) && !ran.isError)                        // 3. 答えが返ったら片付ける
    await update($, plan, p => merge(p, { resolve: answersOf(added, ran.result) }, { origin: 'ask' }))
  await update($, plan, p => ({ ...p, asking: [] }))           // 4. ダイアログの質問の印を外す
  return ran                                                   // 5. 結果は変えずに Claude へ返す
})
```

mod は結果を書き換えずに返すので、Claude から見た `AskUserQuestion` の振る舞いは変わらない。開発者が
ダイアログを閉じたときや、権限の確認で拒否されたときは `ran` が `deny` かエラーになり、要判断は片付かずに
残る。答えをもらっていないので、問いはまだ残っているからである。

`asking` は「今ダイアログに出ている質問の項目 ID」で、ダイアログの上の表示（8 節）から除くために使う。

## 4. 合流・変化・取り消し

すべての経路は、項目を `merge(plan, { add, resolve }, { origin })` という 1 つの純粋な関数を通して変える。
規則は次のとおりである。

1. `add` の項目は、同じ ID の項目が無いときだけ足す。`hidden` の項目も「ある」とみなす。取り消した項目を、
   次のターンの抽出がまた足すのを防ぐためである。
2. `resolve` は ID で項目を探し、`status` と `resolution` を反映し、`setBy` を記録する。ID が見つからなければ
   無視する。
3. `setBy: 'user'` の項目は、抽出（`origin: 'extract'`）の `resolve` では変えない。開発者が戻した項目を、
   次のターンの抽出がまた消し込むのを防ぐためである。Claude の `plan` と開発者のボタンは変えられる。
4. 項目は消さない。不要になった項目は `dropped` にする。
5. `origin` が `extract` か `ask` のときは、実際に足した項目と状態を変えた項目を 1 件の変化として `changes` に
   足す。どちらも無ければ足さない。

取り消し `undo(plan, changeId)` は、その変化を逆にたどる。

- 足した項目は `hidden: true`、`status: 'dropped'`、`setBy: 'user'` にする（一覧から消える）。
- 消し込んだ項目は `from` の状態に戻し、`setBy: 'user'` にする。
- 変化に `undone: true` を付ける。帯の 2 行目は「取り消し済み」と出す。

pane のボタンで 1 件の状態を変えたときは、`merge` を `origin: 'user'` で呼ぶ。変化の履歴には入れない。

## 5. 誘導（`prompt.compose`）

`prompt.compose` hook は、システムプロンプトの節（section）の並びを受け取り、節を足したり外したりできる。
mod は固定の規約文を 1 節、`scope: 'session'` で末尾に足す。規約文の内容は `plan` の説明文の要約
（3 工程以上なら最初に呼ぶ、工程が変わったら呼ぶ、DoD を立てたら書く）である。

**計画の現在値は規約文に入れない。** 理由はプロンプトキャッシュである。プロンプトキャッシュとは、
API に送るプロンプトの先頭から一致する部分の処理結果を再利用する仕組みで、一致が途切れた位置より後ろは
すべて再計算になる。システムプロンプトは会話の履歴より前にあるので、そこが毎ターン変わると、会話の履歴全体が
毎ターン再計算になる。計画の現在値は `plan` ツールの結果として会話の中に残るので、Claude はそこから読める。

`scope` には `shared`（全利用者で同じ文面。組織をまたいでキャッシュされうる）と `session`（セッションごとに
変わりうる）がある。この規約文は mod を入れた人にしか無いので `session` にする。

## 6. 設定（抽出のモデル）

`plugin.json` の `userConfig` に `extractModel` を宣言する。

```json
"userConfig": {
  "extractModel": {
    "type": "string",
    "title": "抽出に使うモデル",
    "description": "要判断と DoD を会話から抜き出すモデル。haiku / sonnet / opus の別名か、完全なモデル ID",
    "default": "haiku"
  }
}
```

- 値は `register(on, options)` の `options.extractModel` で受け取り、抽出の `$.model.complete` の `model`
  に渡す。`$.model.complete` の `model` は、別名（`haiku` など）と完全なモデル ID のどちらも受け付ける。
- 値は設定ファイルの `pluginConfigs.plan-tracker` に保存され、設定メニュー（`/config`）に 1 行として出る。
  値を変えるとモジュールが再読み込みされ、`register` が新しい `options` で呼び直される（`reference.md`）。
  再読み込みでも `$.state` は残るので、計画は消えない。
- `options` に候補の一覧（`"options": [...]`）は付けない。付けると設定メニューが候補からの選択になり、
  一覧に無い値（完全なモデル ID）は未設定として扱われるからである。
- 存在しないモデル名を指定した場合、`$.model.complete` は送信前に reject するか `api-error` を返す。
  どちらでもそのターンの抽出を諦め（AC14）、`$.ui.toast` で「抽出モデル <名前> を使えない」と 1 回だけ出す。

## 7. 保存と復元

| 置き場 | 持つもの | 消えるとき |
|---|---|---|
| `$.state`（`atom`） | 計画。描画はここから読む | セッションが終わったとき。mod の再読み込みでは消えない |
| `$.store` | 同じ内容を、セッション ID をキーにして | 明示的に消すまで |

- 書き込みは `update($, atom, fn)` で行う。読んで、関数を適用して、版（version）を指定して書くので、
  抽出・`AskUserQuestion`・`plan`・ボタンの hook がほぼ同時に書いても、片方の更新が失われない。
- `$.state` に書くたびに `$.store` にも書く。`session.start` で `$.store` から読み戻す（J5）。
- `atom` には `shape` の印（`'plan-1'`）を付ける。データの形を変えたときに印を変えると、古い形で保存された
  値は読まれずに初期値に戻る。再読み込みで `$.state` が残るので、新しいコードが古い形の値を読んで壊れるのを
  防ぐためである。
- `changes` は最新の 200 件だけを残す。

## 8. 表示

### 帯（`AbovePrompt`）

```
▶ 3/6 テスト追加 → 次: PR作成 ｜ 残り 7（判断 3・工程 3・DoD 1）
  抽出: +2 判断 ／ ✓ "ブランチ名は…" を片付け済みに   [取り消す]
```

- 1 行目: `doing` の工程名、何番目か、次の `todo` の工程名、残件の合計と種類ごとの数（AC7）。工程が無く
  残件だけがあるときは `残り 3（判断 3）` だけを出す。工程も残件も無ければ `next(e)` を返して帯を出さない。
- 2 行目: `changes` の最後の 1 件（AC15）。足した数を種類ごとに出し、消し込んだ項目は名前を 20 文字で切って
  出す。1 行に収まらないときは数だけを出す（仕様書の D6）。取り消し済みなら `（取り消し済み）` と出し、
  ボタンを出さない。
- `[取り消す]` は `Button` で、`onPress` から `undo` を呼ぶ。帯は、クリックか ctrl+x tab でフォーカスすると
  ボタンを押せる（型定義の `AbovePrompt` の説明）。

### pane（`Pane`、`/plan` で開く）

`$.ui.open({ id: 'plan', title: 'Plan' })` で開く。中身は次の順に並べる。

1. 目的
2. 工程の木（`✓` done / `▶` doing / `·` todo / `⏸` blocked / `–` skipped）
3. 残件のチェックリスト: 要判断、DoD の順に、片付いていない項目を出す。各項目の `Button` を押すと状態を
   `open` → `done` → `dropped` → `open` の順に切り替える（`merge` を `origin: 'user'` で呼ぶ）。
   直近に片付いた項目も、薄く数件出す（押せば戻せる）。
4. 変化の履歴: 新しい順に、変化ごとに足した項目・消し込んだ項目と、その根拠の引用を出す。取り消しボタンも置く。

pane は、fullscreen 表示（Claude Code が端末全体を使う表示）では横に固定され、それ以外ではプロンプトの上に
出る（型定義の `Pane` の説明）。自動では開かず、開発者が `/plan` で開く。

### ダイアログの上（`AskUserQuestion`）

`ui.render` の `{ component: 'AskUserQuestion' }` で、ダイアログの上に、`asking` に含まれない片付いていない
要判断を出す（AC18）。ほかに無ければ `next(e)` だけを返す。terminal では 12 行まで、desktop・vscode・mobile
では 48 行までで、行は 40 桁ごとに 1 行と数えられる（型定義の `AskUserQuestion` の説明）。収まらない分は
「ほか N 件」とまとめる。描くのは、エンジンのダイアログの部品（`next(e)` の結果）を 1 回だけ含む木である。

## ファイル構成

```
~/.claude/dev-mods/<session>/plan-tracker/
├── .claude-plugin/plugin.json   # name / version / description / types / userConfig
├── hooks/
│   ├── hooks.json               # { "modules": ["./register.tsx"] }
│   ├── register.tsx             # 上の部品の hook と描画
│   └── plan.ts                  # $ に触らない純粋な処理: 検証、merge、undo、引用の照合、抽出応答の読み取り、数え方、帯の文字列
├── types/index.d.ts             # PluginState の契約（plan-tracker: { plan: Shaped<Plan> }）
└── tests/plan-tracker.test.tsx  # claude plugin test で走る。$.model.complete は決まった応答の代役に差し替える
```

## 未確認の事項

- `turn.complete` の入力のうち、開発者のプロンプトと Claude の最後の返答が入っているフィールドの名前と形
- `turn.complete` の hook が `$.model.complete` を待つ間、次のプロンプトの入力が止まるか。また、`await`
  せずに走らせた処理が最後まで実行されるか
- ターンを中断（Esc）したときに `turn.complete` が呼ばれるか（中断時には `turn.abort` がある）
- `AskUserQuestion` の結果（`ran.result`）の形
- `ui.render` の `AskUserQuestion` の入力から、今出ているダイアログの質問を読めるか（読めれば `asking` は不要）
- 帯の行数の上限（2 行で収まるか）
- `session.start` の入力からセッション ID を取れるか、`--resume` で同じ ID になるか
- `$.store` のキーの形と容量の上限
- `userConfig` の `string` の宣言に `title` / `description` を書けるか（`reference.md` では `type` / `default` /
  `options` だけを確認した）
- 抽出 1 回あたりの実際のトークン数・費用・遅延
