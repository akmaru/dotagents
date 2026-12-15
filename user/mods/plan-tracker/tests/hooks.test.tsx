import { expect, test } from 'claude-code/testing'

const BAND = { plugin: 'plan-tracker', component: 'AbovePrompt', props: { hasSurvey: false } } as const

test('ターン終了の抽出が要判断を足し、帯に出る', async ($, on) => {
  on('session.id', () => ({ value: 'sid' }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('model.complete', () => ({
    value: { isAnswered: true, text: '{"add":[{"kind":"judgement","text":"ブランチ名を決める","quote":"ブランチ名はどうしますか"}],"resolve":[]}',
             usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
  }))

  await $.prompt.submit({ text: '実装して' } as never)
  await $.turn.complete({ answer: '確認: ブランチ名はどうしますか？', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  expect((await ui.find({ type: 'Text', text: /残り/ }))?.text).toBe('残り 1（判断 1）')
  await ui.unmount()
})
