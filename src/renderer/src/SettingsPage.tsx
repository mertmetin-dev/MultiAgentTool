import {
  ACCENT_COLORS, DEFAULT_APPEARANCE, THEME_MODES, type AgentInfo, type BoardList, type Effort, type GitPermission,
  type PermissionChoice, type Permissions, type ServerSettings, type Settings, type ThemeMode, type UpdateState
} from '../../shared/types'
import {
  ACCENT_COLOR_LABELS, APPEARANCE_TEXTS, describeMissingFolder, THEME_LABELS, UPDATE_FAILURE_TEXTS, UPDATE_PHASE_TEXTS,
  UPDATE_TEXTS
} from './texts'
import type { BoardActions } from './useBoard'

const MAX_AGENTS = [1, 2, 3, 4, 5, 6]

const EFFORT_LABELS: Record<Effort, string> = {
  low: 'Düşük',
  medium: 'Orta',
  high: 'Yüksek',
  xhigh: 'Çok yüksek',
  max: 'Maksimum'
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
  actions: BoardActions
}

// What agents may do. Everything here only counts from the next message to an agent on.
// Every connected MCP server gets its own section, so nothing here knows a certain server.
export function SettingsPage({ settings, lists, agents, update, actions }: SettingsPageProps) {
  const models = agents.filter((x) => x.efforts && x.efforts.length > 0)
  const appearance = settings?.appearance ?? DEFAULT_APPEARANCE
  const isDefaultAppearance = appearance.theme === DEFAULT_APPEARANCE.theme && appearance.accent === DEFAULT_APPEARANCE.accent

  return (
    <main className="settings">
      {settings && (
        <>
          <section>
            <h3>{APPEARANCE_TEXTS.title}</h3>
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
          </section>

          <section>
            <h3>Ajanların izinleri</h3>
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
          </section>

          {lists.length > 0 && (
            <section>
              <h3>Proje bazlı git izinleri</h3>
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
            </section>
          )}

          {models.length > 0 && (
            <section>
              <h3>Modellerin effort düzeyi</h3>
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
            </section>
          )}

          <section>
            <h3>Orchestrator</h3>
            <p className="muted">
              Kendisine bıraktığın kartları alt ajanlara dağıtır, modeli bütün modeller arasından işe ve kalan limite göre seçer.
              Kendisi dosya değiştirmez. Alt ajanlar yukarıdaki izinlere uyar.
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
          </section>

          {settings.servers === null && <p className="error">MCP ayarları okunamadı. Veri klasöründeki mcp.json dosyasını kontrol et.</p>}
          {settings.servers?.map((server) => (
            <Server
              key={server.name}
              server={server}
              onChange={(tool, isOpen) => void actions.setTool(server.name, tool, isOpen)}
            />
          ))}

          <Update update={update} onInstall={() => void actions.installUpdate()} />
        </>
      )}
    </main>
  )
}

function Update({ update, onInstall }: { update: UpdateState; onInstall(): void }) {
  const { phase, failure, output, source } = update
  const status = UPDATE_PHASE_TEXTS[phase]
  return (
    <section aria-label={UPDATE_TEXTS.title}>
      <h3>{UPDATE_TEXTS.title}</h3>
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
    </section>
  )
}

function Server({ server, onChange }: { server: ServerSettings; onChange(tool: string, isOpen: boolean): void }) {
  const { name, projects, tools, isComplete } = server
  return (
    <section aria-label={name}>
      <h3>{`MCP: ${name}`}</h3>
      <p className="muted">
        {`${projects.join(', ') || 'Hiçbir proje'} kullanıyor. ${tools.filter((x) => x.isOpen).length} araç açık. `}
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
    </section>
  )
}
