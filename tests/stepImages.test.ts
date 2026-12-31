import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { extractStepImages, isStepImageId } from '../src/main/board/stepImages'
import { toRemoteHistory } from '../src/main/remote/remoteView'
import type { SessionHistory } from '../src/shared/types'

const tempFolders: string[] = []

afterEach(() => {
  while (tempFolders.length > 0) {
    rmSync(tempFolders.pop()!, { recursive: true, force: true })
  }
})

function createTempFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'step-images-test-'))
  tempFolders.push(dir)
  return dir
}

test('extracts local images from markdown, file urls, inline code and plain paths in order', () => {
  const dir = createTempFolder()
  const sub = join(dir, 'shots')
  mkdirSync(sub)
  const first = join(dir, 'render.png')
  const second = join(sub, 'preview image.jpg')
  const third = join(dir, 'chart.webp')
  const fourth = join(sub, 'anim.gif')
  writeFileSync(first, 'png-bytes')
  writeFileSync(second, 'jpg-bytes')
  writeFileSync(third, 'webp-bytes')
  writeFileSync(fourth, 'gif-bytes')

  const body = [
    `![Render](${first})`,
    `See [preview](${pathToFileURL(second).href}) for details.`,
    'Also saved `chart.webp` and shots/anim.gif in the project.',
    `Duplicate reference to ${first} should appear only once.`,
    'Ignore web images ![web](https://example.com/photo.png) and missing `does-not-exist.png`.'
  ].join('\n')

  const images = extractStepImages(body, dir)
  expect(images.map((x) => x.name)).toEqual(['render.png', 'preview image.jpg', 'chart.webp', 'anim.gif'])
  expect(images.map((x) => x.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  expect(images.every((x) => isStepImageId(x.id))).toBe(true)
})

test('ignores non-image files, directories, and empty files', () => {
  const dir = createTempFolder()
  const notes = join(dir, 'notes.txt')
  const emptyPng = join(dir, 'empty.png')
  const fakeDir = join(dir, 'folder.png')
  writeFileSync(notes, 'hello')
  writeFileSync(emptyPng, '')
  mkdirSync(fakeDir)

  const body = `Files: \`${notes}\`, \`${emptyPng}\`, \`${fakeDir}\``
  expect(extractStepImages(body, dir)).toEqual([])
})

test('toRemoteHistory preserves step image ids and names without local paths', () => {
  const history: SessionHistory[] = [{
    session: {
      id: 1, cardId: 2, agentId: 'opus', agentName: 'Opus', state: 'finished', error: null,
      startedAt: '2026-12-30T10:00:00Z', endedAt: '2026-12-30T10:01:00Z',
      inputTokens: 10, outputTokens: 20, canContinue: true
    },
    steps: [{
      cardId: 2, sessionId: 1, key: 's1', parentKey: null, kind: 'text', state: 'done',
      title: '', body: 'Done', output: '',
      images: [{ id: '0123456789abcdef', name: 'render.png' }]
    }]
  }]

  const remote = toRemoteHistory(history)
  expect(remote[0].steps[0].images).toEqual([{ id: '0123456789abcdef', name: 'render.png' }])
})
