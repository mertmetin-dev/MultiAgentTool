import type { BoardErrorCode, CardView, McpServer, Orchestration, Result, SessionView, StepView, TaskView } from '../../shared/types'

const ERRORS: Record<BoardErrorCode, string> = {
  invalidCard: 'Başlık ya da mesaj boş olamaz.',
  folderNotFound: 'Kod kartı için geçerli bir proje klasörü seç.',
  invalidList: 'Liste adı boş olamaz.',
  unknownList: 'Bu liste artık yok.',
  listNotEmpty: 'Listede ya da arşivinde kart var. Önce kartları taşı ya da sil.',
  unknownAgent: 'Bu ajan artık ayarlarda yok.',
  contextTooLarge: 'Projenin notları çok büyük (en fazla 400 bin karakter).',
  noProject: 'Projenin klasörü bulunamadı, karar kaydedilmedi.',
  invalidConnections: 'MCP ayarları okunamadı. Veri klasöründeki mcp.json dosyasını kontrol et.',
  cardRunning: 'Ajan bu kartta çalışıyor. Önce durdur ya da bitmesini bekle.',
  cardNotRunning: 'Bu kartta çalışan bir ajan yok.',
  cardWithOrchestrator: "Bu kart orchestrator'de. Önce kartı açıp geri al.",
  cardArchived: 'Kart arşivde. Önce arşivden çıkar.',
  noProjectFolder: "Orchestrator için listenin adı bir proje olmalı ve notlarında kod klasörü yazmalı.",
  tooManyRunning: 'Aynı anda çalışabilecek ajan sayısına ulaşıldı. Birinin bitmesini bekle.',
  folderBusy: 'Bu klasörde başka bir ajan çalışıyor.',
  noConversation: 'Devam edilecek bir oturum yok. Kartı sürükleyip bir ajana bırak.',
  commandNotFound: 'Ajanın komutu bu bilgisayarda bulunamadı.'
}

const QUOTA_NAMES: Record<string, string> = { five_hour: '5 saat', seven_day: 'hafta' }

export function describeError(result: Extract<Result<unknown>, { ok: false }>): string {
  return result.code ? ERRORS[result.code] : `Beklenmeyen hata: ${result.message}`
}

export function quotaLabel(provider: string, window: string): string {
  return `${provider} · ${QUOTA_NAMES[window] ?? window}`
}

export function describeStatus({ state }: SessionView): string {
  switch (state) {
    case 'running':
      return 'Çalışıyor'
    case 'finished':
      return 'Cevap hazır'
    case 'failed':
      return 'Hata'
    case 'stopped':
      return 'Durduruldu'
  }
}

export interface Status {
  label: string
  // Name of the style.
  look: string
  isRunning: boolean
}

// What the card shows. A card without a session or a task has nothing to show.
export function getStatus({ id, session, decisions }: CardView, orchestrations: Orchestration[]): Status | null {
  const waiting: Status = { label: 'Cevap bekliyor', look: 'waiting', isRunning: false }
  const own = orchestrations.find((x) => x.cardId === id)
  const task = findTask(orchestrations, id)
  if (session?.state === 'running' || own?.isBusy) {
    return { label: 'Çalışıyor', look: 'running', isRunning: true }
  }

  if (own) {
    return own.tasks.some((x) => x.state === 'running') ? { label: 'Alt ajanlar çalışıyor', look: 'running', isRunning: false } : waiting
  }

  if (task?.state === 'new' || task?.state === 'waiting') {
    return { label: task.state === 'new' ? "Orchestrator'de" : 'Sırada', look: 'queued', isRunning: false }
  }

  return decisions.length > 0 ? waiting : session && { label: describeStatus(session), look: session.state, isRunning: false }
}

export function findTask(orchestrations: Orchestration[], cardId: number): TaskView | undefined {
  return orchestrations.flatMap((x) => x.tasks).find((x) => x.cardId === cardId)
}

// One line that says what the agent is doing.
export function describeStep({ kind, title, body }: StepView): string {
  const firstLine = body.trimStart().split('\n', 1)[0]
  switch (kind) {
    case 'thinking':
      return 'Düşünüyor'
    case 'agent':
      return `Alt agent: ${title}`
    case 'connection':
      return `MCP sunucusuna bağlanılamadı: ${title}`
    case 'tool':
      if (title.endsWith('add_card')) {
        // The order of the arguments differs per agent.
        return `Panoya kart ekliyor · ${body.match(/^title: (.*)/m)?.[1] ?? firstLine}`
      }

      if (title.endsWith('propose_decision')) {
        return `Karar öneriyor · ${firstLine.replace(/^decision: /, '')}`
      }

      if (title.endsWith('propose_connection')) {
        return `MCP bağlantısı öneriyor · ${body.match(/^name: (.*)/m)?.[1] ?? firstLine}`
      }

      if (title.endsWith('assign_task')) {
        return `Görev veriyor · #${body.match(/^task: (.*)/m)?.[1] ?? ''} · ${body.match(/^agent: (.*)/m)?.[1] ?? ''}`
      }

      return firstLine ? `${title} · ${firstLine}` : title
    default:
      return firstLine
  }
}

// The command as it will run, or the address.
export function describeServer({ command, args = [], url }: McpServer): string {
  return url ?? [command ?? '', ...args].map((x) => (/^[^\s"]+$/.test(x) ? x : JSON.stringify(x))).join(' ')
}

// Every environment variable the settings read.
export function getVariables({ command, args = [], env = {}, url, headers = {} }: McpServer): string[] {
  const texts = [command ?? '', url ?? '', ...args, ...Object.values(env), ...Object.values(headers)]
  return [...new Set(texts.flatMap((x) => [...x.matchAll(/\$\{([^}]+)\}/g)].map((y) => y[1])))]
}

export function formatTokens({ inputTokens, outputTokens }: SessionView): string {
  const tokens = inputTokens + outputTokens
  return tokens < 1000
    ? `${tokens} token`
    : `${(tokens / 1000).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k token`
}

// Claude reports its tokens only at the end, so they are left out until then.
export function formatDetails(session: SessionView, now: number): string {
  const end = session.endedAt ? Date.parse(session.endedAt) : now
  const seconds = Math.max(0, Math.floor((end - Date.parse(session.startedAt)) / 1000))
  const duration = seconds < 60 ? `${seconds} sn` : `${Math.floor(seconds / 60)} dk ${seconds % 60} sn`
  return session.inputTokens + session.outputTokens === 0 ? duration : `${duration} · ${formatTokens(session)}`
}

export function formatStart(session: SessionView): string {
  return formatTime(session.startedAt)
}

export function formatTime(time: string): string {
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}. ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function folderName(folder: string | null): string {
  return folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
}
