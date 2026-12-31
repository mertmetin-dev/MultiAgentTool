import { expect, test } from 'vitest'
import { createQrCode, getCapacity, getCheckBytes, getFormatBits, getVersionBits } from '../src/main/remote/qrCode'

// Values of the standard, so that the encoder and the reader below can not share a mistake in them.
test('the parts match known values', () => {
  expect(getCheckBytes([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10))
    .toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
  expect(getFormatBits(0).toString(2)).toBe('101010000010010')
  expect(getVersionBits(7).toString(2).padStart(18, '0')).toBe('000111110010010100')
  expect(Array.from({ length: 15 }, (_, i) => getCapacity(i + 1)))
    .toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412])
})

test('every size can be read back', () => {
  for (let version = 1; version <= 15; version++) {
    const text = 'multiagenttool://pair?ğ=1&'.repeat(20)
    const bytes = Buffer.from(text).subarray(0, getCapacity(version)).toString('latin1').replace(/[^\x20-\x7e]/g, 'x')
    const code = createQrCode(bytes)
    expect(code).toHaveLength(version * 4 + 17)
    expect(readQrCode(code)).toBe(bytes)
  }

  expect(readQrCode(createQrCode('kısa'))).toBe('kısa')
  expect(() => createQrCode('x'.repeat(413))).toThrow(RangeError)
})

// Alignment centers and blocks (data length, count) per version, written out from the tables of the standard.
const ALIGNMENT = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58],
  [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]
]
const BLOCKS: { check: number; data: number[] }[] = [
  { check: 10, data: [16] }, { check: 16, data: [28] }, { check: 26, data: [44] }, { check: 18, data: [32, 32] },
  { check: 24, data: [43, 43] }, { check: 16, data: Array(4).fill(27) }, { check: 18, data: Array(4).fill(31) },
  { check: 22, data: [38, 38, 39, 39] }, { check: 22, data: [36, 36, 36, 37, 37] }, { check: 26, data: [43, 43, 43, 43, 44] },
  { check: 30, data: [50, 51, 51, 51, 51] }, { check: 22, data: [...Array(6).fill(36), 37, 37] },
  { check: 22, data: [...Array(8).fill(37), 38] }, { check: 24, data: [...Array(4).fill(40), ...Array(5).fill(41)] },
  { check: 24, data: [...Array(5).fill(41), ...Array(5).fill(42)] }
]

function readQrCode(code: string[]): string {
  const size = code.length
  const version = (size - 17) / 4
  const at = (x: number, y: number) => code[y][x] === '1'

  // The finder patterns at three corners.
  const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    expect(finder.map((_, i) => code[y + i].slice(x, x + 7))).toEqual(finder)
  }

  // Both copies of the format, highest bit first.
  const first = [0, 1, 2, 3, 4, 5, 7, 8].map((x) => at(x, 8)).concat([7, 5, 4, 3, 2, 1, 0].map((y) => at(8, y)))
  const second = [1, 2, 3, 4, 5, 6, 7].map((i) => at(8, size - i)).concat([8, 7, 6, 5, 4, 3, 2, 1].map((i) => at(size - i, 8)))
  expect(second).toEqual(first)
  expect(at(8, size - 8)).toBe(true)
  const format = parseInt(first.map(Number).join(''), 2) ^ 0b101010000010010
  // Level M.
  expect(format >> 13).toBe(0)
  const mask = (format >> 10) & 7
  expect(getFormatBits(mask)).toBe(parseInt(first.map(Number).join(''), 2))

  const centers = ALIGNMENT[version - 1]
  const last = centers.at(-1)
  function isFixed(x: number, y: number): boolean {
    const isAlignment = centers.some((cx) => centers.some((cy) => (
      !(cx === 6 && cy === 6) && !(cx === 6 && cy === last) && !(cx === last && cy === 6)
      && Math.abs(cx - x) <= 2 && Math.abs(cy - y) <= 2)))
    return x === 6 || y === 6 || (x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8) || isAlignment
      || (version >= 7 && ((x < 6 && y >= size - 11) || (y < 6 && x >= size - 11)))
  }

  const isMasked = [
    (i: number, j: number) => (i + j) % 2 === 0, (i: number) => i % 2 === 0, (_: number, j: number) => j % 3 === 0,
    (i: number, j: number) => (i + j) % 3 === 0, (i: number, j: number) => ((i >> 1) + Math.trunc(j / 3)) % 2 === 0,
    (i: number, j: number) => (i * j) % 6 === 0, (i: number, j: number) => (i * j) % 6 < 3,
    (i: number, j: number) => ((i + j + ((i * j) % 3)) % 2) === 0
  ][mask]

  let bits = ''
  let isUp = true
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) {
      right = 5
    }

    for (let i = 0; i < size; i++) {
      const y = isUp ? size - 1 - i : i
      for (const x of [right, right - 1]) {
        if (!isFixed(x, y)) {
          bits += Number(at(x, y) !== isMasked(y, x))
        }
      }
    }

    isUp = !isUp
  }

  const words = bits.match(/.{8}/g)!.map((x) => parseInt(x, 2))
  const { check, data } = BLOCKS[version - 1]
  const blocks: number[][] = data.map(() => [])
  for (let i = 0; i < Math.max(...data); i++) {
    blocks.forEach((x, n) => i < data[n] && x.push(words.shift()!))
  }

  const checks: number[][] = data.map(() => [])
  for (let i = 0; i < check; i++) {
    checks.forEach((x) => x.push(words.shift()!))
  }

  expect(words).toEqual([])
  expect(blocks.map((x) => getCheckBytes(x, check))).toEqual(checks)

  const content = blocks.flat().map((x) => x.toString(2).padStart(8, '0')).join('')
  // Byte mode.
  expect(content.slice(0, 4)).toBe('0100')
  const start = version < 10 ? 12 : 20
  const length = parseInt(content.slice(4, start), 2)
  return Buffer.from(content.slice(start, start + length * 8).match(/.{8}/g)!.map((x) => parseInt(x, 2))).toString('utf8')
}
