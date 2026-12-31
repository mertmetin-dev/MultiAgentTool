import type {
  AccentColor, BoardErrorCode, CardView, DelegatedTaskView, DelegationState, ListColor, McpServer, Orchestration, PairedDevice, QuotaWindow,
  RemoteProblem, Result, SessionView, SkillInfo, StepView, TaskView, ThemeMode, UpdateFailure, UpdatePhase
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

export const HIDDEN_LIST_TEXTS = {
  hide: 'Listeyi gizle',
  show: 'Listeyi göster',
  title: 'Gizli listeler'
}

export function describeWaitingCards(count: number): string {
  return `${count} cevap bekliyor`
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

export const SAVED_PERMISSION_TEXTS = {
  title: 'Kalıcı izinler',
  empty: 'Henüz kayıtlı izin yok.',
  emptySummary: 'Kayıtlı yok',
  prefix: 'önek',
  prefixHint: 'Bu kural, komutun sonuna başka seçenekler eklenmiş hallerini de kapsar.',
  details: 'Detay',
  hideDetails: 'Gizle',
  remove: 'Kaldır'
}

export const NEW_SESSION_ACCESS_TEXTS = {
  legend: 'Klasör seçilmediğinde oturum yetkisi',
  readOnly: {
    label: 'Salt okunur (varsayılan)',
    description: 'Boş bir klasörde çalışır. Notlarını ve projelerini okuyabilir, değiştiremez.'
  },
  agentsFiles: {
    label: 'Agents klasöründe yalnızca dosyalar',
    description: 'Agents klasöründe dosya oluşturabilir, değiştirebilir ve silebilir. Komutlar kısıtlı kalır.'
  },
  agentsFull: {
    label: 'Agents klasöründe dosyalar ve tüm komutlar',
    description: 'Agents klasöründe çalışır; silme, commit ve push dahil her komut izinsiz çalışır.',
    warning: "Komutlar Mac'teki her dosyaya erişebilir ve geri alınamayabilir."
  }
} as const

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
  sessionWithOrchestrator: "Bu kartın orchestrator işi sürüyor. Son oturum, iş kapanınca silinebilir.",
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
  updating: 'Güncelleme sürüyor.',
  remoteOff: 'Telefon bağlantısı kapalı. Önce aç.',
  remotePaired: 'Zaten eşleşmiş bir telefon var. Önce eşleşmeyi kaldır.',
  noTrustedNetwork: "Bilgisayar güvenilen bir ağda değil. Telefonla aynı Wi-Fi'a bağla ve o ağa güven.",
  networkGone: 'Bilgisayar artık bu ağa bağlı değil.',
  attachmentTooLarge: 'Dosya çok büyük (en fazla 25 MB).',
  attachmentTypeNotAllowed: 'Bu dosya türü desteklenmiyor. Görsel (PNG, JPEG, WebP, GIF) ya da belge (PDF, DOC, DOCX, TXT, MD, RTF) ekleyebilirsin.',
  attachmentNotFound: 'Dosya bulunamadı.',
  attachmentFailed: 'Dosya işlenemedi.',
  approvalClosed: 'Bu istek artık cevap beklemiyor.'
}

export const ATTACHMENT_TEXTS = {
  title: 'Ekler',
  add: 'Dosya ekle',
  dropHint: 'Dosya eklemek için buraya sürükleyip bırakabilirsin',
  dropActive: 'Eklemek için dosyaları bırak',
  open: 'Dosyayı aç',
  remove: 'Eki kaldır'
}

export const DETAILS_RESIZE_TEXTS = {
  handle: 'Panel genişliğini ayarla'
}

export const HANDOFF_TEXTS = {
  button: 'Başka ajana devret',
  stopAndButton: 'Durdur ve devret',
  title: 'Başka ajana devret',
  stopTitle: 'Çalışan ajanı durdur ve devret',
  hint: 'Önceki oturumun özeti ve mevcut çalışma klasörü yeni ajana aktarılır.',
  orchestratorHint: 'Projenin orchestrator modeli seçtiğin modele geçer. Önceki oturumun özeti aktarılır ve çalışan alt ajanlar korunur.',
  notePlaceholder: 'Devir notu (isteğe bağlı)',
  noteLabel: 'Devir notu',
  submit: 'Devret',
  stopSubmit: 'Durdur ve devret',
  cancel: 'Vazgeç',
  quotaLeft: (percent: number) => `%${percent} kaldı`
}

export function describeAttachments(count: number): string {
  return `${count} ek`
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} KB`
  }

  return `${(bytes / (1024 * 1024)).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} MB`
}

export const REMOTE_TEXTS = {
  title: 'Android uygulaması',
  description: 'Eşleştirdiğin tek bir telefon, aynı yerel ağdayken panoyu görüp kart ekleyebilir ve ajan başlatabilir. '
    + 'İzinler, onaylar ve ayarlar yalnızca bu bilgisayardan değişir.',
  enabledTitle: 'Telefon bağlantısı',
  enabledDescription: 'Kapalıyken hiçbir cihaz bağlanamaz. Eşleşme korunur.',
  buildsTitle: 'Telefondan derleme ve test',
  buildsDescription: 'Kapalıyken telefondan mesaj alan ajanlar derleme ve test çalıştıramaz. '
    + 'Açıkken telefon, proje dosyaları üzerinden bu bilgisayarda kod çalıştırabilir.',
  addresses: 'Bu bilgisayarın adresi',
  networksTitle: 'Ağlar',
  networksDescription: "Telefon bağlantısı yalnızca güvendiğin ağlarda açılır. Bir ağ, router'ının MAC adresiyle tanınır.",
  noNetwork: "Şu an tanınan bir ağ yok, bu yüzden bağlantı kapalı. Router'ın MAC adresi okunabildiğinde kendiliğinden yeniden denenir.",
  currentNetwork: 'Şu anki ağ',
  trusted: 'Güveniliyor',
  notTrusted: 'Güvenilmiyor',
  trust: 'Bu ağa güven',
  decline: 'Güvenme',
  forget: 'Güveni kaldır',
  confirmTitle: 'Bu ağa güvenilsin mi?',
  confirmDescription: 'Güvenirsen telefon bağlantısı bu ağda açılır. Kafe, otel ya da havaalanı gibi herkese açık ağlara güvenme.',
  pair: 'Telefon eşleştir',
  newCode: 'Yeni kod',
  cancel: 'Vazgeç',
  scan: 'Kodu telefondaki uygulamayla okut. Kod tek kullanımlık, kimseyle paylaşma.',
  qrLabel: 'Eşleştirme QR kodu',
  device: 'Eşleşmiş cihaz',
  connected: 'Bağlı',
  disconnected: 'Bağlı değil',
  unpair: 'Eşleşmeyi kaldır'
}

export function describeNetwork({ id, router }: { id: string; router: string }): string {
  return `Router ${router} · MAC ${id}`
}

export const REMOTE_PROBLEM_TEXTS: Record<RemoteProblem, string> = {
  portInUse: 'Bağlantı noktasını başka bir program kullanıyor. O programı kapat, sonra bağlantıyı kapatıp aç.',
  failed: 'Telefon bağlantısı açılamadı. Kapatıp yeniden aç.'
}

export const DEVICE_LABELS: Record<keyof PairedDevice, string> = {
  name: 'Cihaz adı',
  brand: 'Marka',
  model: 'Model',
  androidVersion: 'Android sürümü',
  appVersion: 'Uygulama sürümü',
  pairedAt: 'Eşleşme tarihi',
  lastConnectedAt: 'Son bağlantı',
  address: 'IP adresi'
}

export function describeTimeLeft(seconds: number): string {
  return `${seconds} sn geçerli`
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
const QUOTA_SHORT_NAMES: Record<string, string> = { five_hour: '5 sa', seven_day: '7 gün' }
const QUOTA_GROUPS: Record<string, string> = { claude: 'Claude 5.5 (Gemini)' }

export function describeError(result: Extract<Result<unknown>, { ok: false }>): string {
  return result.code ? ERRORS[result.code] : `Beklenmeyen hata: ${result.message}`
}

export function describeMissingFolder(folder: string): string {
  return `Kod klasörüne ulaşılamıyor: ${folder}. Harici disk bağlı mı?`
}

export function quotaName(window: string): string {
  return QUOTA_NAMES[window] ?? window
}

export function quotaShortName(window: string): string {
  return QUOTA_SHORT_NAMES[window] ?? window
}

export function quotaGroupName(group: string): string {
  return QUOTA_GROUPS[group] ?? group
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
    if (own.tasks.some((x) => x.state === 'running')) {
      return { label: 'Alt ajanlar çalışıyor', look: 'running', isRunning: false }
    }

    if (own.delegations.some((x) => x.state === 'running')) {
      return { label: 'Başka projeyi bekliyor', look: 'running', isRunning: false }
    }

    if (session?.state === 'failed') {
      return { label: describeStatus(session), look: session.state, isRunning: false }
    }

    return waiting
  }

  const isDelegated = task !== undefined && isOnlyDelegated(orchestrations, task)
  if (isDelegated && task.state === 'done') {
    return { label: 'Devredilen iş bitti', look: 'finished', isRunning: false }
  }

  if (task?.state === 'new' || task?.state === 'waiting') {
    return { label: isDelegated ? 'Devredildi' : task.state === 'new' ? "Orchestrator'de" : 'Sırada', look: 'queued', isRunning: false }
  }

  return decisions.length > 0 ? waiting : session && { label: describeStatus(session), look: session.state, isRunning: false }
}

export function findTask(orchestrations: Orchestration[], cardId: number): TaskView | undefined {
  return orchestrations.flatMap((x) => x.tasks).find((x) => x.cardId === cardId)
}

// No agent of its own project got the task, only another project works on it.
export function isOnlyDelegated(orchestrations: Orchestration[], { cardId, agentId }: TaskView): boolean {
  return agentId === null && findDelegationsFrom(orchestrations, cardId).length > 0
}

export function findDelegationsFrom(orchestrations: Orchestration[], cardId: number): DelegatedTaskView[] {
  return orchestrations.flatMap((x) => x.delegations).filter((x) => x.fromCardId === cardId)
}

const DELEGATION_STATES: Record<DelegationState, string> = {
  running: 'Çalışıyor',
  waiting: 'Cevap bekliyor',
  done: 'Bitti',
  failed: 'Hata',
  stopped: 'Durduruldu'
}

export function describeDelegatedFrom(projectName: string, cardTitle: string): string {
  return `Şuradan geldi: ${projectName} · ${cardTitle}`
}

export function describeDelegatedTo(projectName: string, cardTitle: string, state: DelegationState): string {
  return `Şuraya verildi: ${projectName} · ${cardTitle} (${DELEGATION_STATES[state]})`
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

      if (title.endsWith('delegate_task')) {
        return `Başka projeye görev veriyor · ${body.match(/^project: (.*)/m)?.[1] ?? ''} · ${body.match(/^title: (.*)/m)?.[1] ?? firstLine}`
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
  [/^The user did not allow what the agent of task #(\d+) asked for\.$/, 'İzin verilmedi'],
  [/^Delegated task #(\d+) in ".*" has finished/, 'Delege görev bitti'],
  [/^Delegated task #(\d+) in ".*" failed/, 'Delege görev hata'],
  [/^Delegated task #(\d+) in ".*" is waiting for the user/, 'Delege görev cevap bekliyor'],
  [/^Delegated task #(\d+) in ".*" was /, 'Delege görev durduruldu'],
  [/^Delegated task #(\d+) was cancelled/, 'Delege görev iptal edildi']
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

export function describeSkillSource({ scope, source }: Pick<SkillInfo, 'scope' | 'source'>): string {
  switch (scope) {
    case 'global':
      return 'Genel'
    case 'notes':
      return source ? `Notlar · ${source}` : 'Notlar'
    case 'project':
      return source ? `Proje · ${source}` : 'Proje'
  }
}
