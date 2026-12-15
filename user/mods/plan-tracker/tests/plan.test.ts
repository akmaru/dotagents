import { expect, test } from 'claude-code/testing'

import {
  applyPlanInput, bandLine1, bandLine2, counts, emptyPlan, merge, parseExtraction, todoId, undo, verifyQuotes,
} from '../hooks/plan'

const AT = '2026-12-03T00:00:00.000Z'
const steps = [
  { id: 's1', title: '調べる', status: 'done' as const },
  { id: 's2', title: 'テスト追加', status: 'doing' as const },
  { id: 's3', title: 'PR作成', status: 'todo' as const },
]

test('plan は工程を丸ごと置き換え、doing が 2 つなら弾く', async () => {
  const r = applyPlanInput(emptyPlan(), { goal: 'g', steps }, AT)
  expect('plan' in r).toBe(true)
  const bad = applyPlanInput(emptyPlan(), { goal: 'g', steps: steps.map(s => ({ ...s, status: 'doing' as const })) }, AT)
  expect('error' in bad).toBe(true)
})

test('帯の 1 行目は現在地・次・残件の内訳を出す', async () => {
  const r = applyPlanInput(emptyPlan(), { goal: 'g', steps, todos: [{ kind: 'dod', text: 'テストが通る', status: 'open' }] }, AT)
  if (!('plan' in r)) throw new Error()
  const p = merge(r.plan, { add: [{ kind: 'judgement', text: 'ブランチ名は？', quote: 'q' }] }, 'extract', AT)
  expect(counts(p)).toEqual({ judgement: 1, steps: 2, dod: 1, total: 4 })
  expect(bandLine1(p)).toBe('▶ 2/3 テスト追加 → 次: PR作成 ｜ 残り 4（判断 1・工程 2・DoD 1）')
})

test('抽出で入った残件は plan の呼び出しで消えない', async () => {
  let p = merge(emptyPlan(), { add: [{ kind: 'judgement', text: 'A を決める', quote: 'x' }] }, 'extract', AT)
  const r = applyPlanInput(p, { goal: 'g', steps }, AT)
  if (!('plan' in r)) throw new Error()
  p = r.plan
  expect(counts(p).judgement).toBe(1)
})

test('同じ残件は重複せず、取り消した残件は再追加されない', async () => {
  const add = { add: [{ kind: 'judgement' as const, text: 'A を決める', quote: 'x' }] }
  let p = merge(emptyPlan(), add, 'extract', AT)
  p = merge(p, add, 'extract', AT)
  expect(p.todos.length).toBe(1)
  expect(p.changes.length).toBe(1)
  p = undo(p, p.changes[0]!.id, AT)
  expect(counts(p).judgement).toBe(0)
  p = merge(p, add, 'extract', AT)
  expect(counts(p).judgement).toBe(0)
  expect(bandLine2(p)).toBe('抽出: +1 判断（取り消し済み）')
})

test('開発者が戻した消し込みは、抽出では再び消し込まない', async () => {
  let p = merge(emptyPlan(), { add: [{ kind: 'dod', text: 'テストが通る', quote: 'x' }] }, 'extract', AT)
  const id = todoId('dod', 'テストが通る')
  p = merge(p, { resolve: [{ id, status: 'done', quote: 'y' }] }, 'extract', AT)
  p = undo(p, p.changes.at(-1)!.id, AT)
  expect(counts(p).dod).toBe(1)
  p = merge(p, { resolve: [{ id, status: 'done', quote: 'y' }] }, 'extract', AT)
  expect(counts(p).dod).toBe(1)
})

test('抽出の応答を読み、原文に無い引用を捨てる', async () => {
  const ext = parseExtraction('```json\n{"add":[{"kind":"judgement","text":"t1","quote":"ブランチ名は どうしますか"},{"kind":"dod","text":"t2","quote":"存在しない文"}],"resolve":[]}\n```')
  expect(ext?.add.length).toBe(2)
  const v = verifyQuotes(ext!, '確認したいこと: ブランチ名は\nどうしますか？')
  expect(v.add.map(a => a.text)).toEqual(['t1'])
  expect(parseExtraction('not json')).toBe(null)
})
