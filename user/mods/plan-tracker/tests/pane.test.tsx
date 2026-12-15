import { expect, test } from 'claude-code/testing'

const PANE = { plugin: 'plan-tracker', component: 'Pane', requestId: 'plan',
  props: { title: 'Plan', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as const

test('pane は工程と DoD を描く', async ($, on) => {
  on('session.id', () => ({ value: 'sid' }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  await $.tool.call({ tool: 'mcp__plan-tracker__plan', goal: 'g',
    steps: [{ id: 's1', title: '調べる', status: 'doing' }],
    todos: [{ kind: 'dod', text: 'テストが通る', status: 'open' }] } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as never)
    expect((await ui.find({ type: 'Text', text: /調べる/ }))?.text).toBe('  ▶ 調べる')
    await ui.unmount()
  }
})
