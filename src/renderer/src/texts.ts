import type {
  AccentColor, BoardErrorCode, CardView, ListColor, McpServer, Orchestration, QuotaWindow, Result, SessionView, StepView, TaskView, ThemeMode,
  UpdateFailure, UpdatePhase
} from '../../shared/types'

export const THEME_LABELS: Record<ThemeMode, string> = {
  system: 'Sistem',
  light: 'Açık',
  dark: 'Koyu'
}

export const LIST_COLOR_LABELS: Record<ListColor, string> = {
  blue: 'Mavi',
  teal: 'Turkuaz',
  green: 'Yeşil',
  amber: 'Kehribar',
  rose: 'Gül',
  purple: 'Mor'
}

export const ACCENT_COLOR_LABELS: Record<AccentColor, string> = {
  indigo: 'Çivit (varsayılan)',
  blue: 'Mavi',
  teal: 'Turkuaz',
  green: 'Yeşil',
  amber: 'Kehribar',
  rose: 'Gül',
  purple: 'Mor'
}

export const LIST_COLOR_TEXTS = {
  button: 'Liste rengini değiştir',
  none: 'Renksiz'
}

export const APPEARANCE_TEXTS = {
  title: 'Görünüm',
  description: 'Uygulamanın temasını ve vurgu rengini belirler. Değişiklik hemen uygulanır.',
  themeTitle: 'Tema',
  themeDescription: 'Sistem seçiliyken işletim sisteminin açık veya koyu görünümüne uyar.',
  accentTitle: 'Vurgu rengi',
  accentDescription: 'Seçili menü, düğme ve odak vurgularında kullanılır.',
  reset: 'Varsayılana dön'
}

const ERRORS: Record<BoardErrorCode, string> = {
  invalidCard: 'Başlık ya da mesaj boş olamaz.',
  folderNotFound: 'Çalışma klasörü kullanılamıyor. Harici disk bağlı mı? Ev klasörü seçilemez.',
  invalidList: 'Liste adı boş olamaz.',
  invalidFolderName: 'Bu adla klasör oluşturulamaz. Ad nokta ile başlayıp bitemez, \\ / : * ? " < > | karakterlerini içeremez.',
  folderNotCreated: 'Proje klasörü oluşturulamadı, liste eklenmedi. Yazma iznini ve aynı adda bir dosya olup olmadığını kontrol et.',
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
  noProjectFolder: "Orchestrator için listenin adında bir proje klasörü olmalı.",
  projectFolderMissing: 'Kod klasörüne ulaşılamıyor. Harici disk bağlı mı?',
  tooManyRunning:'Aynı anda çalışabilecek ajan sayısına ulaşıldı. Birinin bitmesini bekle.',
  folderBusy: 'Bu klasörde başka bir ajan çalışıyor.',
  noConversation: 'Devam edilecek bir oturum yok. Kartı sürükleyip bir ajana bırak.',
  commandNotFound: 'Ajanın komutu bu bilgisayarda bulunamadı.',
  updateUnavailable: 'Güncelleme yalnızca paketlenmiş macOS uygulamasında çalışır.',
  updateSourceMissing: 'Uygulamanın kaynak klasörü bulunamadı. Harici disk bağlı mı, klasör taşındı mı?',
  updateFromBuild: "Uygulama kaynak klasörünün dist çıktısından çalışıyor. Uygulamalar klasöründeki kopyayı aç.",
  updateWhileBusy: "Çalışan ya da bekleyen ajanlar var. Bitmelerini bekle ya da durdur (orchestrator dahil), sonra güncelle.",
  updating: 'Güncelleme sürüyor.'
}

export const UPDATE_TEXTS = {
  title: 'Güncelleme',
  description: 'Uygulamayı kaynak kodundan yeniden derler, Uygulamalar klasörüne kurar ve yeniden başlatır. '
    + 'Yazıp göndermediğin mesajlar kaybolur.',
  button: 'Güncelle ve yeniden başlat',
  output: 'Derleme çıktısı'
}

export const UPDATE_PHASE_TEXTS: Partial<Record<UpdatePhase, string>> = {
  unavailable: ERRORS.updateUnavailable,
  building: 'Derleniyor. Bu birkaç dakika sürebilir.',
  installing: 'Uygulamalar klasörüne kopyalanıyor.',
  restarting: 'Yeniden başlatılıyor.'
}

export const UPDATE_FAILURE_TEXTS: Record<UpdateFailure, string> = {
  build: 'Derleme başarısız oldu. Kurulu uygulamaya dokunulmadı.',
  noApp: 'Derleme bitti ama yeni uygulama bulunamadı. Kurulu uygulamaya dokunulmadı.',
  busy: 'Derleme sırasında bir ajan başladı, kurulum yapılmadı. Ajan bitince tekrar dene.',
  install: 'Yeni sürüm kurulamadı.'
}

const QUOTA_NAMES: Record<string, string> = { five_hour: '5 saatlik', seven_day: 'Haftalık' }

export function describeError(result: Extract<Result<unknown>, { ok: false }>): string {
  return result.code ? ERRORS[result.code] : `Beklenmeyen hata: ${result.message}`
}

export function describeMissingFolder(folder: string): string {
  return `Kod klasörüne ulaşılamıyor: ${folder}. Harici disk bağlı mı?`
}

export function quotaName(window: string): string {
  return QUOTA_NAMES[window] ?? window
}

// The shortest window first, then the ones without a known name.
export function sortWindows(windows: QuotaWindow[]): QuotaWindow[] {
  const names = Object.keys(QUOTA_NAMES)
  const rank = ({ name }: QuotaWindow) => (names.includes(name) ? names.indexOf(name) : names.length)
  return windows.toSorted((a, b) => rank(a) - rank(b))
}

// An ISO time in local time with the time left. Other words of a tool stay as they are.
export function describeReset(resets: string, now: number): string {
  const time = /^\d{4}-\d\d-\d\dT/.test(resets) ? Date.parse(resets) : NaN
  if (Number.isNaN(time)) {
    return resets
  }

  const minutes = Math.ceil((time - now) / 60_000)
  if (minutes <= 0) {
    return `${formatTime(resets)} (geçti, değer eski olabilir)`
  }

  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const left = days > 0 ? `${days} gün ${hours} sa` : hours > 0 ? `${hours} sa ${minutes % 60} dk` : `${minutes} dk`
  return `${formatTime(resets)} (${left} sonra)`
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

      if (title.endsWith('request_permission')) {
        return `İzin istiyor · ${body.match(/^target: (.*)/m)?.[1] ?? firstLine}`
      }

      if (title.endsWith('assign_task')) {
        return `Görev veriyor · #${body.match(/^task: (.*)/m)?.[1] ?? ''} · ${body.match(/^agent: (.*)/m)?.[1] ?? ''}`
      }

      return firstLine ? `${title} · ${firstLine}` : title
    default:
      return firstLine
  }
}

// How often each tool was used, in the order of first use.
export function describeStepGroup(steps: StepView[]): string {
  const counts = new Map<string, number>()
  for (const { kind, title } of steps) {
    // Tools of MCP servers carry the name of the server, which is too long for one line.
    const name = kind === 'thinking' ? 'Düşünme' : (title.split(/__|\//).at(-1) ?? title)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  return [...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(' · ')
}

// What the app tells an orchestrator, see orchestrator.ts. "ended" also has the reason in brackets.
const NEWS: [RegExp, string][] = [
  [/^New task: #(\d+)\.$/, 'Yeni görev'],
  [/^Task #(\d+) has ended \(done\)/, 'Bitti'],
  [/^Task #(\d+) has ended \(failed/, 'Hata'],
  [/^Task #(\d+) has ended \(stopped/, 'Durduruldu'],
  [/^Task #(\d+) has ended \(waits for a permission/, 'İzin bekliyor'],
  [/^Task #(\d+) (?:was not started|could not start)/, 'Başlatılamadı'],
  [/^The user took task #(\d+) back\.$/, 'Geri alındı'],
  [/^The user did not allow what the agent of task #(\d+) asked for\.$/, 'İzin verilmedi']
]

// One line for a message to an orchestrator. What the user wrote is shown with its first line.
export function describeNews(text: string, getTitle: (cardId: number) => string | undefined): string {
  const parts: string[] = []
  let hasOther = false
  // Answers of agents can contain anything, also lines that look like news.
  for (const paragraph of text.replace(/<answer>[^]*?<\/answer>/g, '').split(/\n{2,}/)) {
    const line = paragraph.trim().split('\n', 1)[0]
    const [pattern, label] = NEWS.find(([x]) => x.test(line)) ?? []
    if (pattern) {
      const id = Number(line.match(pattern)![1])
      parts.push(`${label}: ${getTitle(id) ?? `#${id}`}`)
    } else if (line && !hasOther) {
      hasOther = true
      parts.push(line)
    }
  }

  return parts.join(' · ')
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
