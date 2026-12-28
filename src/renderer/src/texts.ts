import type { BoardErrorCode, Result, SessionView, StepView } from '../../shared/types'

const ERRORS: Record<BoardErrorCode, string> = {
  invalidCard: 'Başlık ya da mesaj boş olamaz.',
  folderNotFound: 'Kod kartı için geçerli bir proje klasörü seç.',
  invalidList: 'Liste adı boş olamaz.',
  unknownList: 'Bu liste artık yok.',
  listNotEmpty: 'Listede kart var. Önce kartları taşı ya da sil.',
  unknownAgent: 'Bu ajan artık ayarlarda yok.',
  contextTooLarge: 'Projenin notları çok büyük (en fazla 400 bin karakter).',
  noProject: 'Projenin klasörü bulunamadı, karar kaydedilmedi.',
  cardRunning: 'Ajan bu kartta çalışıyor. Önce durdur ya da bitmesini bekle.',
  cardNotRunning: 'Bu kartta çalışan bir ajan yok.',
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

// One line that says what the agent is doing.
export function describeStep({ kind, title, body }: StepView): string {
  const firstLine = body.trimStart().split('\n', 1)[0]
  switch (kind) {
    case 'thinking':
      return 'Düşünüyor'
    case 'agent':
      return `Alt agent: ${title}`
    case 'tool':
      if (title.endsWith('add_card')) {
        // The order of the arguments differs per agent.
        return `Panoya kart ekliyor · ${body.match(/^title: (.*)/m)?.[1] ?? firstLine}`
      }

      if (title.endsWith('propose_decision')) {
        return `Karar öneriyor · ${firstLine.replace(/^decision: /, '')}`
      }

      return firstLine ? `${title} · ${firstLine}` : title
    default:
      return firstLine
  }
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
  const date = new Date(session.startedAt)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}. ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function folderName(folder: string | null): string {
  return folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
}
