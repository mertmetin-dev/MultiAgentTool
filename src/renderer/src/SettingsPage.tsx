import type { AgentInfo, BoardList, Permissions, ServerSettings, Settings } from '../../shared/types'
import type { BoardActions } from './useBoard'

const MAX_AGENTS = [1, 2, 3, 4, 5, 6]

const PERMISSIONS: { name: keyof Permissions; title: string; description: string }[] = [
  { name: 'deleteFiles', title: 'Dosya silme', description: 'Ajan proje klasöründe dosya silebilir (rm, rmdir).' },
  { name: 'commit', title: 'Commit', description: 'Ajan değişiklikleri commit edebilir.' },
  { name: 'push', title: 'Push', description: "Ajan commit'leri uzak depoya gönderebilir." }
]

interface SettingsPageProps {
  settings: Settings | null
  lists: BoardList[]
  agents: AgentInfo[]
  actions: BoardActions
}

// What agents may do. Everything here only counts from the next message to an agent on.
// Every connected MCP server gets its own section, so nothing here knows a certain server.
export function SettingsPage({ settings, lists, agents, actions }: SettingsPageProps) {
  return (
    <main className="settings">
      {settings && (
        <>
          <section>
            <h3>Kod kartlarının izinleri</h3>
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
            {lists.filter((x) => x.context.projectFolder).map((list) => (
              <label key={list.id} className="switchRow">
                <span>
                  <strong>{list.name}</strong>
                  <span className="muted">Orchestrator modeli</span>
                </span>
                <select
                  value={settings.orchestrator.agents[list.id]}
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
        </>
      )}
    </main>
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
