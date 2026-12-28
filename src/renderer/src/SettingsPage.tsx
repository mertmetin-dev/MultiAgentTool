import type { Permissions, ServerSettings, Settings } from '../../shared/types'
import type { BoardActions } from './useBoard'

const PERMISSIONS: { name: keyof Permissions; title: string; description: string }[] = [
  { name: 'deleteFiles', title: 'Dosya silme', description: 'Ajan proje klasöründe dosya silebilir (rm, rmdir).' },
  { name: 'commit', title: 'Commit', description: 'Ajan değişiklikleri commit edebilir.' },
  { name: 'push', title: 'Push', description: "Ajan commit'leri uzak depoya gönderebilir." }
]

// What agents may do. Everything here only counts from the next message to an agent on.
// Every connected MCP server gets its own section, so nothing here knows a certain server.
export function SettingsPage({ settings, actions }: { settings: Settings | null; actions: BoardActions }) {
  return (
    <main className="settings">
      {settings && (
        <>
          <section>
            <h3>Kod kartlarının izinleri</h3>
            <p className="muted">
              Kapalı olan her şey ajan için engellidir. Değişiklik, ajana göndereceğin bir sonraki mesajdan itibaren geçerli olur.
              Bu izinler yalnızca Claude ajanları için, Gemini ajanlarında üçü de hep kapalı.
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
