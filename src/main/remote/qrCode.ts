// Draws a QR code (ISO/IEC 18004) for a short text: byte mode, error correction level M, versions 1 to 15.

// Index 0 stands for version 1.
const CHECK_BYTES = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24]
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10]

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
]

// Returns one text per row, from top to bottom, with "1" for every dark module. The quiet zone is not included.
export function createQrCode(text: string): string[] {
  const data = Buffer.from(text, 'utf8')
  const version = CHECK_BYTES.findIndex((_, i) => data.length <= getCapacity(i + 1)) + 1
  if (version === 0) {
    throw new RangeError('The text is too long for a QR code')
  }

  const codewords = addCheckBytes(toCodewords(data, version), version)
  const drawings = MASKS.map((_, mask) => draw(version, codewords, mask))
  const penalties = drawings.map(getPenalty)
  return drawings[penalties.indexOf(Math.min(...penalties))].map((row) => row.map(Number).join(''))
}

// How many bytes of text fit.
export function getCapacity(version: number): number {
  return getDataLength(version) - (version < 10 ? 2 : 3)
}

function getDataLength(version: number): number {
  return getTotalLength(version) - CHECK_BYTES[version - 1] * BLOCKS[version - 1]
}

// Data and check bytes together.
function getTotalLength(version: number): number {
  const alignments = Math.floor(version / 7) + 2
  const modules = (16 * version + 128) * version + 64
    - (version > 1 ? (25 * alignments - 10) * alignments - 55 : 0) - (version > 6 ? 36 : 0)
  return Math.floor(modules / 8)
}

function toCodewords(data: Buffer, version: number): number[] {
  const length = getDataLength(version)
  const bits = [toBits(4, 4), toBits(data.length, version < 10 ? 8 : 16), ...[...data].map((x) => toBits(x, 8))].join('')
  const filled = bits + '0'.repeat(Math.min(4, length * 8 - bits.length))
  const words = filled.match(/.{1,8}/g)!.map((x) => parseInt(x.padEnd(8, '0'), 2))
  for (let i = 0; words.length < length; i++) {
    words.push(i % 2 === 0 ? 0xec : 0x11)
  }

  return words
}

function toBits(value: number, length: number): string {
  return value.toString(2).padStart(length, '0')
}

// Splits the data into blocks, adds the check bytes to each, and interleaves all of them.
function addCheckBytes(data: number[], version: number): number[] {
  const [count, checkLength, total] = [BLOCKS[version - 1], CHECK_BYTES[version - 1], getTotalLength(version)]
  const shortCount = count - (total % count)
  const shortLength = Math.floor(total / count) - checkLength
  const blocks: number[][] = []
  for (let i = 0, start = 0; i < count; i++) {
    const end = start + shortLength + (i < shortCount ? 0 : 1)
    blocks.push(data.slice(start, end))
    start = end
  }

  const checks = blocks.map((x) => getCheckBytes(x, checkLength))
  return [...interleave(blocks, shortLength + 1), ...interleave(checks, checkLength)]
}

function interleave(blocks: number[][], length: number): number[] {
  return Array.from({ length }, (_, i) => blocks.filter((x) => i < x.length).map((x) => x[i])).flat()
}

// Reed-Solomon over GF(256).
export function getCheckBytes(data: number[], length: number): number[] {
  const divisor = [...Array<number>(length - 1).fill(0), 1]
  for (let i = 0, root = 1; i < length; i++, root = multiply(root, 2)) {
    for (let j = 0; j < length; j++) {
      divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0)
    }
  }

  const rest = Array<number>(length).fill(0)
  for (const byte of data) {
    const factor = byte ^ rest.shift()!
    rest.push(0)
    divisor.forEach((x, i) => {
      rest[i] ^= multiply(x, factor)
    })
  }

  return rest
}

function multiply(a: number, b: number): number {
  let product = 0
  for (let i = 7; i >= 0; i--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d)
    product ^= ((b >>> i) & 1) * a
  }

  return product
}

function draw(version: number, codewords: number[], mask: number): boolean[][] {
  const size = version * 4 + 17
  const rows = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  // Modules that hold no data.
  const fixed = rows.map((x) => [...x])

  function set(x: number, y: number, isDark: boolean): void {
    if (x >= 0 && y >= 0 && x < size && y < size) {
      rows[y][x] = isDark
      fixed[y][x] = true
    }
  }

  // Squares around a center. The given rings are light.
  function drawSquares(centerX: number, centerY: number, radius: number, lightRings: number[]): void {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) {
        set(centerX + x, centerY + y, !lightRings.includes(Math.max(Math.abs(x), Math.abs(y))))
      }
    }
  }

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  const [near, far] = [3, size - 4]
  for (const [x, y] of [[near, near], [far, near], [near, far]]) {
    drawSquares(x, y, 4, [2, 4])
  }

  const positions = getAlignmentPositions(version)
  const last = positions.at(-1)
  for (const x of positions) {
    for (const y of positions) {
      // The other three corners belong to the finder patterns.
      if (!(x === 6 && y === 6) && !(x === 6 && y === last) && !(x === last && y === 6)) {
        drawSquares(x, y, 2, [1])
      }
    }
  }

  const format = getFormatBits(mask)
  const isSet = (bits: number, i: number) => ((bits >>> i) & 1) === 1
  for (let i = 0; i < 15; i++) {
    const bit = isSet(format, i)
    // Around the finder pattern at the top left, without the timing patterns.
    if (i < 8) {
      set(8, i < 6 ? i : i + 1, bit)
      set(size - 1 - i, 8, bit)
    } else {
      set(i === 8 ? 7 : 14 - i, 8, bit)
      set(8, size - 15 + i, bit)
    }
  }

  // This one is always dark.
  set(8, size - 8, true)

  if (version > 6) {
    const bits = getVersionBits(version)
    for (let i = 0; i < 18; i++) {
      const [a, b] = [size - 11 + (i % 3), Math.floor(i / 3)]
      set(a, b, isSet(bits, i))
      set(b, a, isSet(bits, i))
    }
  }

  // Two columns at a time from the right, going up and down in turn. The column of the timing pattern is left out.
  let index = 0
  for (let right = size - 1, isUp = true; right > 0; right -= 2, isUp = !isUp) {
    right -= right === 6 ? 1 : 0
    for (let step = 0; step < size; step++) {
      const y = isUp ? size - 1 - step : step
      for (const x of [right, right - 1]) {
        if (!fixed[y][x]) {
          // The few modules that are left at the end are light.
          const bit = isSet(codewords[index >>> 3] ?? 0, 7 - (index & 7))
          rows[y][x] = bit !== MASKS[mask](x, y)
          index++
        }
      }
    }
  }

  return rows
}

function getAlignmentPositions(version: number): number[] {
  if (version === 1) {
    return []
  }

  const count = Math.floor(version / 7) + 2
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2
  return [6, ...Array.from({ length: count - 1 }, (_, i) => version * 4 + 10 - (count - 2 - i) * step)]
}

// Level M is written as 00, so only the mask is left.
export function getFormatBits(mask: number): number {
  return ((mask << 10) | getRest(mask, 10, 0x537)) ^ 0x5412
}

export function getVersionBits(version: number): number {
  return (version << 12) | getRest(version, 12, 0x1f25)
}

function getRest(value: number, length: number, divisor: number): number {
  let rest = value
  for (let i = 0; i < length; i++) {
    rest = (rest << 1) ^ ((rest >>> (length - 1)) * divisor)
  }

  return rest
}

// Every mask can be read. Few long lines and few blocks of one color only make it easier.
function getPenalty(rows: boolean[][]): number {
  const columns = rows.map((_, x) => rows.map((row) => row[x]))
  const lines = [...rows, ...columns].flatMap((x) => x.map(Number).join('').match(/0{5,}|1{5,}/g) ?? [])
  const blocks = rows.slice(1).flatMap((row, y) => row.slice(1).filter((color, x) => (
    color === row[x] && color === rows[y][x] && color === rows[y][x + 1])))
  return lines.reduce((sum, x) => sum + x.length - 2, 0) + blocks.length * 3
}
