import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, extname, isAbsolute, join } from 'node:path'

const MARKER = '__PATH__'
const SHELL_TIMEOUT = 4000
const isWindows = process.platform === 'win32'

const INSTALL_FOLDERS = isWindows
  ? [join(homedir(), '.local', 'bin')]
  : [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/local/share/dotnet']

let searchPath: Promise<string> | undefined

// Apps opened from the Finder or the Start menu do not get the PATH of the user's terminal,
// so the PATH of the login shell and the usual install folders are searched as well.
// Slow the first time, because it starts the user's shell.
export function getSearchPath(): Promise<string> {
  return (searchPath ??= buildSearchPath())
}

export async function findCommand(command: string): Promise<string | undefined> {
  // Script wrappers such as .cmd are left out: they would pass the prompt through the Windows shell.
  const fileName = isWindows && !extname(command) ? `${command}.exe` : command
  const candidates = isAbsolute(fileName)
    ? [fileName]
    : (await getSearchPath()).split(delimiter).map((x) => join(x, fileName))
  return candidates.find((x) => statSync(x, { throwIfNoEntry: false })?.isFile())
}

async function buildSearchPath(): Promise<string> {
  const folders = [process.env.PATH ?? '', await readShellPath()].flatMap((x) => x.split(delimiter)).filter(Boolean)
  return [...new Set([...folders, ...INSTALL_FOLDERS])].join(delimiter)
}

// Tools such as nvm add themselves to the PATH in the settings of the interactive shell.
function readShellPath(): Promise<string> {
  const shell = process.env.SHELL
  if (isWindows || !shell) {
    return Promise.resolve('')
  }

  return new Promise((done) => {
    const child = execFile(
      shell, ['-l', '-i', '-c', `printf '${MARKER}%s${MARKER}' "$PATH"`],
      { timeout: SHELL_TIMEOUT, killSignal: 'SIGKILL' },
      (_, output) => {
        // The shell settings may print text of their own around the value.
        const parts = output.split(MARKER)
        done(parts.length === 3 ? parts[1] : '')
      }
    )
    child.stdin?.end()
  })
}
