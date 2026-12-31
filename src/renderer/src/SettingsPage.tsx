import { ChevronRight } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import {
  ACCENT_COLORS, DEFAULT_APPEARANCE, THEME_MODES, type AgentInfo, type BoardList, type Effort, type GitPermission,
  type PermissionChoice, type PermissionRequest, type Permissions, type RemoteState, type ServerSettings, type Settings, type ThemeMode, type UpdateState
} from '../../shared/types'
import { RemoteSection } from './RemoteSection'
import {
  ACCENT_COLOR_LABELS, APPEARANCE_TEXTS, describeMissingFolder, REMOTE_TEXTS, SAVED_PERMISSION_TEXTS, THEME_LABELS, UPDATE_FAILURE_TEXTS,
  UPDATE_PHASE_TEXTS, UPDATE_TEXTS
} from './texts'
import type { BoardActions } from './useBoard'

const MAX_AGENTS = [1, 2, 3, 4, 5, 6]
const LONG_TARGET_LENGTH = 48

const EFFORT_LABELS: Record<Effort, string> = {
  low: 'Düşük',
  medium: 'Orta',
  high: 'Yüksek',
  xhigh: 'Çok yüksek',
  max: 'Maksimum'
}

const PERMISSION_ACTIONS: Record<PermissionRequest['action'], string> = {
  command: 'Komut',
  read: 'Okuma',
  write: 'Değiştirme'
}

const ACTION_ORDER: Record<PermissionRequest['action'], number> = {
  command: 0,
  read: 1,
  write: 2
}

const PERMISSIONS: { name: keyof Permissions; title: string; description: string }[] = [
  { name: 'deleteFiles', title: 'Dosya silme', description: 'Ajan proje klasöründe dosya silebilir (rm, rmdir).' },
  { name: 'commit', title: 'Commit', description: 'Ajan değişiklikleri commit edebilir.' },
  { name: 'push', title: 'Push', description: "Ajan commit'leri uzak depoya gönderebilir." },
  {
    name: 'publishArtifacts',
    title: 'Artifact yayınlama',
    description: 'Claude ajanı sayfaları claude.ai artifact olarak yayınlayıp güncelleyebilir; içerik dışarı gönderilir. Gemini\'de yok.'
  }
]

const GIT_PERMISSIONS: { name: GitPermission; label: string }[] = [
  { name: 'commit', label: 'Commit' },
  { name: 'push', label: 'Push' }
]

const PERMISSION_CHOICES: { value: PermissionChoice; label: string }[] = [
  { value: 'inherit', label: 'Genel ayara uy' },
  { value: 'open', label: 'Açık' },
  { value: 'blocked', label: 'Kapalı' }
]

interface SettingsPageProps {
  settings: Settings | null
  lists: BoardList[]
  agents: AgentInfo[]
  update: UpdateState
  remote: RemoteState
  actions: BoardActions
}

interface SectionStatus {
  label: string
  look: string
}

interface SettingsSectionProps {
  title: string
  summary?: string
  status?: SectionStatus
  needsAttention?: boolean
  hasError?: boolean
  children: ReactNode
}

// Consistent collapsible wrapper for every settings section.
// Auto-opens when a section needs user attention (error, active update, or pending pairing).
function SettingsSection({ title, summary, status, needsAttention = false, hasError = false, children }: SettingsSectionProps) {
  const [isOpen, setIsOpen] = useState(needsAttention)

  useEffect(() => {
    if (needsAttention) {
      setIsOpen(true)
    }
  }, [needsAttention])

  return (
    <details
      className={`settingsSection${hasError ? ' attention' : ''}`}
      open={isOpen}
      onToggle={(x) => setIsOpen(x.currentTarget.open)}
    >
      <summary className="settingsSectionHeader">
        <ChevronRight size={16} className="settingsChevron" aria-hidden="true" />
        <h3 className="settingsSectionTitle">{title}</h3>
        {summary && <span className="muted ellipsis settingsSectionSummary">{summary}</span>}
        {status && <span className={`status ${status.look}`}>{status.label}</span>}
      </summary>
      <div className="settingsSectionBody">{children}</div>
    </details>
  )
}

function getRemoteHeader(remote: RemoteState): { summary?: string; status?: SectionStatus; needsAttention: boolean; hasError: boolean } {
  if (remote.problem) {
    return { status: { label: 'Hata', look: 'failed' }, needsAttention: true, hasError: true }
  }

  if (remote.pairingEndsAt) {
    return { status: { label: 'Eşleştirme açık', look: 'waiting' }, needsAttention: true, hasError: false }
  }

  if (remote.isEnabled && remote.isConnected) {
    return { status: { label: REMOTE_TEXTS.connected, look: 'finished' }, needsAttention: false, hasError: false }
  }

  if (remote.isEnabled && remote.addresses.length === 0) {
    return { status: { label: 'Güvenilen ağ yok', look: 'waiting' }, needsAttention: false, hasError: false }
  }

  if (remote.isEnabled) {
    return { status: { label: 'Açık', look: 'running' }, needsAttention: false, hasError: false }
  }

  return { summary: 'Kapalı', needsAttention: false, hasError: false }
}

// What agents may do. Everything here only counts from the next message to an agent on.
// Every connected MCP server gets its own section, so nothing here knows a certain server.
export function SettingsPage({ settings, lists, agents, update, remote, actions }: SettingsPageProps) {
  const models = agents.filter((x) => x.efforts && x.efforts.length > 0)
  const appearance = settings?.appearance ?? DEFAULT_APPEARANCE
  const isDefaultAppearance = appearance.theme === DEFAULT_APPEARANCE.theme && appearance.accent === DEFAULT_APPEARANCE.accent
  const openPermissions = settings ? PERMISSIONS.filter((x) => settings.permissions[x.name]).length : 0
  const customGitCount = settings
    ? lists.filter((list) => {
      const project = settings.projectPermissions[list.id]
      return project && (project.commit !== 'inherit' || project.push !== 'inherit')
    }).length
    : 0
  const remoteHeader = getRemoteHeader(remote)

  return (
    <main className="settings">
      {settings && (
        <>
          <SettingsSection
            title={APPEARANCE_TEXTS.title}
            summary={`${THEME_LABELS[appearance.theme]} · ${ACCENT_COLOR_LABELS[appearance.accent]}`}
          >
            <p className="muted">{APPEARANCE_TEXTS.description}</p>
            <label className="switchRow">
              <span>
                <strong>{APPEARANCE_TEXTS.themeTitle}</strong>
                <span className="muted">{APPEARANCE_TEXTS.themeDescription}</span>
              </span>
              <select
                value={appearance.theme}
                onChange={(x) => void actions.setAppearance({ theme: x.target.value as ThemeMode })}
              >
                {THEME_MODES.map((mode) => <option key={mode} value={mode}>{THEME_LABELS[mode]}</option>)}
              </select>
            </label>
            <div className="switchRow">
              <span>
                <strong>{APPEARANCE_TEXTS.accentTitle}</strong>
                <span className="muted">{APPEARANCE_TEXTS.accentDescription}</span>
              </span>
              <div className="colorSwatches" role="group" aria-label={APPEARANCE_TEXTS.accentTitle}>
                {ACCENT_COLORS.map((accent) => (
                  <button
                    key={accent}
                    className="colorSwatch"
                    data-accent-swatch={accent}
                    aria-pressed={appearance.accent === accent}
                    aria-label={ACCENT_COLOR_LABELS[accent]}
                    title={ACCENT_COLOR_LABELS[accent]}
                    onClick={() => void actions.setAppearance({ accent })}
                  />
                ))}
              </div>
            </div>
            <div className="appearanceActions">
              <button
                className="soft"
                disabled={isDefaultAppearance}
                onClick={() => void actions.setAppearance(DEFAULT_APPEARANCE)}
              >
                {APPEARANCE_TEXTS.reset}
              </button>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Ajanların izinleri"
            summary={`${openPermissions}/${PERMISSIONS.length} açık`}
          >
            <p className="muted">
              Kapalı olan her şey ajan için engellidir. Değişiklik, ajana göndereceğin bir sonraki mesajdan itibaren geçerli olur.
            </p>
            {PERMISSIONS.map(({ name, title, description }) => (
              <label key={name} className="switchRow">
                <span>
                  <strong>{title}</strong>
                  <span className="muted">{description}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={settings.permissions[name]}
                  onChange={(x) => void actions.setPermission(name, x.target.checked)}
                />
              </label>
            ))}
          </SettingsSection>

          {lists.length > 0 && (
            <SettingsSection
              title="Proje bazlı git izinleri"
              summary={customGitCount > 0 ? `${customGitCount} özel ayar` : 'Genel ayara uyuyor'}
            >
              <p className="muted">
                Bir proje için seçim yaparsan yukarıdaki genel commit ve push ayarının yerine geçer.
                Projesi olmayan oturumlar genel ayarı kullanır.
              </p>
              <div className="projectPermissions">
                <div className="projectPermissionHeader muted">
                  <span>Proje</span>
                  {GIT_PERMISSIONS.map(({ name, label }) => <span key={name}>{label}</span>)}
                </div>
                {lists.map((list) => {
                  const project = settings.projectPermissions[list.id] ?? { commit: 'inherit', push: 'inherit' }
                  return (
                    <div key={list.id} className="projectPermissionRow">
                      <strong className="ellipsis" title={list.name}>{list.name}</strong>
                      {GIT_PERMISSIONS.map(({ name, label }) => (
                        <select
                          key={name}
                          aria-label={`${list.name} ${label}`}
                          value={project[name]}
                          onChange={(x) => void actions.setProjectPermission(list.id, name, x.target.value as PermissionChoice)}
                        >
                          {PERMISSION_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                        </select>
                      ))}
                    </div>
                  )
                })}
              </div>
            </SettingsSection>
          )}

          <SavedPermissions
            lists={lists}
            saved={settings.savedPermissions}
            onRemove={(listId, permission) => void actions.removeAlways(listId, permission)}
          />

          {models.length > 0 && (
            <SettingsSection title="Modellerin effort düzeyi" summary={`${models.length} model`}>
              <p className="muted">
                Modelin her adımda ne kadar derin düşüneceğini belirler. Yüksek düzeyler kotayı daha hızlı kullanır.
                Değişiklik, bir sonraki mesajdan itibaren geçerli olur. Orchestrator göreve göre daha düşüğünü seçebilir,
                daha yükseğini seçemez.
              </p>
              {models.map((agent) => (
                <label key={agent.id} className="switchRow">
                  <span>
                    <strong>{agent.name}</strong>
                    <span className="muted">{agent.provider}</span>
                  </span>
                  <select
                    value={settings.efforts[agent.id]}
                    onChange={(x) => void actions.setEffort(agent.id, x.target.value as Effort)}
                  >
                    {agent.efforts!.map((effort) => <option key={effort} value={effort}>{EFFORT_LABELS[effort]}</option>)}
                  </select>
                </label>
              ))}
            </SettingsSection>
          )}

          <SettingsSection
            title="Orchestrator"
            summary={`En fazla ${settings.orchestrator.maxAgents} alt ajan`}
          >
            <p className="muted">
              Kendisine bıraktığın kartları alt ajanlara dağıtır, modeli bütün modeller arasından işe ve kalan limite göre seçer.
              Kendisi dosya değiştirmez. Alt ajanlar yukarıdaki izinlere uyar. Modeli değiştirirsen hata yüzünden bekleyen
              orchestrator yeni modelle kaldığı yerden devam eder.
            </p>
            <label className="switchRow">
              <span>
                <strong>Aynı anda çalışan alt ajan</strong>
                <span className="muted">Bütün projeler için toplam. Aynı dosyalara dokunan görevler yine sırayla çalışır.</span>
              </span>
              <select value={settings.orchestrator.maxAgents} onChange={(x) => void actions.setMaxAgents(Number(x.target.value))}>
                {MAX_AGENTS.map((x) => <option key={x}>{x}</option>)}
              </select>
            </label>
            {lists.filter((x) => x.context.folder).map((list) => (
              <label key={list.id} className="switchRow">
                <span>
                  <strong>{list.name}</strong>
                  <span className="muted">
                    {list.context.missingFolder ? describeMissingFolder(list.context.missingFolder) : 'Orchestrator modeli'}
                  </span>
                </span>
                <select
                  value={settings.orchestrator.agents[list.id]}
                  disabled={list.context.missingFolder !== null}
                  onChange={(x) => void actions.setOrchestrator(list.id, x.target.value)}
                >
                  {agents.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            ))}
          </SettingsSection>

          {settings.servers === null && (
            <p className="error" role="alert">MCP ayarları okunamadı. Veri klasöründeki mcp.json dosyasını kontrol et.</p>
          )}
          {settings.servers?.map((server) => (
            <Server
              key={server.name}
              server={server}
              onChange={(tool, isOpen) => void actions.setTool(server.name, tool, isOpen)}
            />
          ))}

          <SettingsSection
            title={REMOTE_TEXTS.title}
            summary={remoteHeader.summary}
            status={remoteHeader.status}
            needsAttention={remoteHeader.needsAttention}
            hasError={remoteHeader.hasError}
          >
            <RemoteSection remote={remote} actions={actions} />
          </SettingsSection>

          <Update update={update} onInstall={() => void actions.installUpdate()} />
        </>
      )}
    </main>
  )
}

interface SavedPermissionsProps {
  lists: BoardList[]
  saved: Settings['savedPermissions']
  onRemove(listId: number, permission: PermissionRequest): void
}

// Produces a concise single-line label and reports whether full raw detail should be expandable.
function formatPermissionTarget({ action, target }: PermissionRequest): { label: string; isShortened: boolean } {
  const firstLine = target.split('\n', 1)[0]
  if (action !== 'command') {
    const parts = target.split(/[\\/]/).filter(Boolean)
    if (parts.length > 2 && target.length > LONG_TARGET_LENGTH) {
      return { label: `…/${parts.slice(-2).join('/')}`, isShortened: true }
    }
  }

  return {
    label: firstLine,
    isShortened: target.length > LONG_TARGET_LENGTH || target.includes('\n')
  }
}

function SavedPermissions({ lists, saved, onRemove }: SavedPermissionsProps) {
  const groups = lists.filter((x) => (saved[x.id]?.length ?? 0) > 0)
  const totalCount = groups.reduce((sum, list) => sum + saved[list.id].length, 0)

  return (
    <SettingsSection
      title={SAVED_PERMISSION_TEXTS.title}
      summary={totalCount > 0 ? `${totalCount} izin` : SAVED_PERMISSION_TEXTS.emptySummary}
    >
      <p className="muted">
        “Bu listede hep izin ver” dediklerin. Yalnızca tam olarak yazdığı gibi geçerli; yukarıda kapalı olan bir şeyi açmaz.
        Orchestrator'ün projeyi paylaşan alt ajanları yalnızca okuma izinlerini alır. Kaldırdığın izin, onu verdiğin oturum
        devam ettirilirse o oturumda geçerli kalır.
      </p>
      {groups.length === 0 && <p className="muted">{SAVED_PERMISSION_TEXTS.empty}</p>}
      {groups.length > 0 && (
        <div className="permissionGroups">
          {groups.map((list) => (
            <SavedPermissionGroup
              key={list.id}
              list={list}
              permissions={saved[list.id]}
              defaultOpen={groups.length === 1 && saved[list.id].length <= 8}
              onRemove={(permission) => onRemove(list.id, permission)}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  )
}

function SavedPermissionGroup({
  list,
  permissions,
  defaultOpen,
  onRemove
}: {
  list: BoardList
  permissions: PermissionRequest[]
  defaultOpen: boolean
  onRemove(permission: PermissionRequest): void
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const sorted = permissions.toSorted(
    (a, b) => ACTION_ORDER[a.action] - ACTION_ORDER[b.action] || a.target.localeCompare(b.target)
  )
  const counts = (['command', 'read', 'write'] as const)
    .map((action) => {
      const count = sorted.filter((x) => x.action === action).length
      return count > 0 ? `${count} ${PERMISSION_ACTIONS[action].toLowerCase()}` : null
    })
    .filter((x): x is string => x !== null)
    .join(' · ')

  return (
    <details
      className="permissionGroup"
      open={isOpen}
      onToggle={(x) => setIsOpen(x.currentTarget.open)}
    >
      <summary className="permissionGroupHeader">
        <ChevronRight size={14} className="settingsChevron" aria-hidden="true" />
        <strong className="ellipsis">{list.name}</strong>
        <span className="muted permissionGroupMeta">{counts}</span>
      </summary>
      <div className="permissionList">
        {sorted.map((permission) => (
          <SavedPermissionRow
            key={`${permission.action}:${permission.target}:${permission.isPrefix ? '1' : '0'}`}
            listName={list.name}
            permission={permission}
            onRemove={() => onRemove(permission)}
          />
        ))}
      </div>
    </details>
  )
}

function SavedPermissionRow({
  listName,
  permission,
  onRemove
}: {
  listName: string
  permission: PermissionRequest
  onRemove(): void
}) {
  const [showRaw, setShowRaw] = useState(false)
  const { label, isShortened } = formatPermissionTarget(permission)
  const hasDetails = isShortened || Boolean(permission.isPrefix)

  return (
    <div className="savedPermissionItem">
      <div className="savedPermission">
        <span className={`permissionKind ${permission.action}`}>{PERMISSION_ACTIONS[permission.action]}</span>
        <code className="ellipsis savedPermissionTarget" title={permission.target}>{label}</code>
        {permission.isPrefix && (
          <span className="permissionPrefix" title={SAVED_PERMISSION_TEXTS.prefixHint}>{SAVED_PERMISSION_TEXTS.prefix}</span>
        )}
        <div className="savedPermissionActions">
          {hasDetails && (
            <button
              className="plain"
              aria-expanded={showRaw}
              aria-label={`${listName}: ${label} ${SAVED_PERMISSION_TEXTS.details}`}
              onClick={() => setShowRaw((x) => !x)}
            >
              {showRaw ? SAVED_PERMISSION_TEXTS.hideDetails : SAVED_PERMISSION_TEXTS.details}
            </button>
          )}
          <button
            className="soft danger"
            aria-label={`${listName}: ${permission.target} iznini kaldır`}
            onClick={onRemove}
          >
            {SAVED_PERMISSION_TEXTS.remove}
          </button>
        </div>
      </div>
      {showRaw && (
        <div className="savedPermissionDetails">
          <pre className="savedPermissionRaw">{permission.target}</pre>
          {permission.isPrefix && <p className="muted">{SAVED_PERMISSION_TEXTS.prefixHint}</p>}
        </div>
      )}
    </div>
  )
}

function Update({ update, onInstall }: { update: UpdateState; onInstall(): void }) {
  const { phase, failure, output, source } = update
  const status = UPDATE_PHASE_TEXTS[phase]
  const isBusy = phase === 'building' || phase === 'installing' || phase === 'restarting'
  const hasFailure = phase === 'failed' && failure !== null
  const headerStatus: SectionStatus | undefined = hasFailure
    ? { label: 'Hata', look: 'failed' }
    : isBusy
      ? { label: 'Sürüyor', look: 'running' }
      : undefined
  const summary = !headerStatus && phase === 'unavailable' ? 'Kullanılamıyor' : undefined

  return (
    <SettingsSection
      title={UPDATE_TEXTS.title}
      summary={summary}
      status={headerStatus}
      needsAttention={isBusy || hasFailure}
      hasError={hasFailure}
    >
      <p className="muted">{UPDATE_TEXTS.description}</p>
      {phase !== 'unavailable' && <p className="muted ellipsis" title={source}>{source}</p>}
      <div>
        <button className="soft" disabled={phase !== 'idle' && phase !== 'failed'} onClick={onInstall}>
          {UPDATE_TEXTS.button}
        </button>
      </div>
      {status && <p className="muted" role="status">{status}</p>}
      {failure && phase === 'failed' && <p className="error" role="alert">{UPDATE_FAILURE_TEXTS[failure]}</p>}
      {output && (
        <details open={phase === 'failed'}>
          <summary className="muted">{UPDATE_TEXTS.output}</summary>
          <pre className="updateOutput">{output}</pre>
        </details>
      )}
    </SettingsSection>
  )
}

function Server({ server, onChange }: { server: ServerSettings; onChange(tool: string, isOpen: boolean): void }) {
  const { name, projects, tools, isComplete } = server
  const openCount = tools.filter((x) => x.isOpen).length
  return (
    <SettingsSection title={`MCP: ${name}`} summary={`${openCount}/${tools.length} araç açık`}>
      <p className="muted">
        {`${projects.join(', ') || 'Hiçbir proje'} kullanıyor. ${openCount} araç açık. `}
        Kod çalıştıran araçlar (ör. execute_code) buradaki bütün engelleri aşabilir.
        {!isComplete && ' Diğer araçlar, bu sunucuyu kullanan bir kart çalışınca listelenir.'}
      </p>
      <div className="tools">
        {tools.map((x) => (
          <label key={x.name} className="switchRow">
            <span className="ellipsis" title={x.name}>{x.name}</span>
            <input type="checkbox" role="switch" checked={x.isOpen} onChange={(y) => onChange(x.name, y.target.checked)} />
          </label>
        ))}
      </div>
    </SettingsSection>
  )
}
