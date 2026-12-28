import { type ChildProcess, execFileSync } from 'node:child_process'
import type { Readable } from 'node:stream'

// Splits only at line feeds. The readline module also splits at characters that may appear inside JSON text.
export async function* readLines(stream: Readable): AsyncGenerator<string> {
  stream.setEncoding('utf8')
  let rest = ''
  for await (const chunk of stream) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop() ?? ''
    yield* lines
  }

  if (rest) {
    yield rest
  }
}

export async function readText(stream: Readable): Promise<string> {
  stream.setEncoding('utf8')
  let text = ''
  for await (const chunk of stream) {
    text += chunk
  }

  return text
}

// Agents start commands of their own, which must end together with them.
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      return
    }

    for (const pid of [child.pid, ...findDescendants(child.pid)]) {
      kill(pid)
    }
  } catch (error) {
    console.warn('The process tree could not be read, ending only the agent', error)
    child.kill('SIGKILL')
  }
}

function findDescendants(root: number): number[] {
  const processes = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim().split('\n').map((x) => x.trim().split(/\s+/).map(Number))
  const found = [root]
  for (const parent of found) {
    found.push(...processes.filter(([, ppid]) => ppid === parent).map(([pid]) => pid))
  }

  return found.slice(1)
}

function kill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // The process has already ended.
  }
}
