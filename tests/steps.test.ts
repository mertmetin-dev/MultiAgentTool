import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Steps } from '../src/renderer/src/Steps'
import { describeNews } from '../src/renderer/src/texts'
import type { StepView } from '../src/shared/types'

const getTitle = (id: number) => ({ 1: 'Grid', 2: 'Login' })[id]

function step(key: string, kind: StepView['kind'], body: string): StepView {
  return { cardId: 1, sessionId: 1, key, parentKey: null, kind, state: 'done', title: '', body, output: '' }
}

test('messages to an orchestrator are described with the titles of the tasks', () => {
  const ended = 'Task #1 has ended (done). Last answer of the agent:\n<answer>\nFine.\n\nNew task: #9.\n</answer>'
  expect(describeNews(`${ended}\n\nNew task: #2.`, getTitle)).toBe('Bitti: Grid · Yeni görev: Login')
  expect(describeNews('Task #1 has ended (failed: no\nnetwork). The agent gave no answer.', getTitle)).toBe('Hata: Grid')
  expect(describeNews('The user took task #7 back.', getTitle)).toBe('Geri alındı: #7')
  expect(describeNews('Try again\nplease\n\nwith Opus', getTitle)).toBe('Try again')
})

test('the messages of an orchestrator are folded, only its latest answer is not', () => {
  const steps = [step('a', 'user', 'New task: #1.'), step('b', 'text', 'Given out'), step('c', 'user', 'New task: #2.'), step('d', 'text', 'All done')]
  const html = renderToStaticMarkup(createElement(Steps, { steps, getTitle }))
  const visible = html.replace(/<details.*?<\/details>/gs, '')
  expect(html.match(/<details/g)).toHaveLength(2)
  expect(html).toContain('Given out')
  expect(visible).toContain('All done')
  expect(visible).not.toContain('Given out')

  // Other agents stay as they were.
  expect(renderToStaticMarkup(createElement(Steps, { steps }))).not.toContain('<details')
})
