import { useEffect, useState } from 'react'
import type { ProviderSkills, SkillInfo } from '../../shared/types'
import { describeSkillSource } from './texts'

interface Props {
  onLoad(): Promise<ProviderSkills[] | null>
}

export function SkillsPage({ onLoad }: Props) {
  const [groups, setGroups] = useState<ProviderSkills[] | null>(null)
  const [isReading, setIsReading] = useState(true)

  useEffect(() => {
    let isCancelled = false
    setIsReading(true)
    void onLoad().then((result) => {
      if (!isCancelled) {
        if (result !== null) {
          setGroups(result)
        }

        setIsReading(false)
      }
    })
    return () => {
      isCancelled = true
    }
  }, [])

  function renderSkill(skill: SkillInfo) {
    return (
      <article key={skill.path} className="skill">
        <div className="skillHeader">
          <strong>{skill.name}</strong>
          <span className="skillSource">{describeSkillSource(skill)}</span>
        </div>
        <p className={skill.description ? 'skillDescription' : 'muted'}>
          {skill.description || 'Açıklama yok.'}
        </p>
        <span className="muted skillPath ellipsis" title={skill.path}>{skill.path}</span>
      </article>
    )
  }

  return (
    <main className="skills">
      {isReading && groups === null && <p className="muted">Okunuyor…</p>}
      {!isReading && groups === null && <p className="error">Skiller okunamadı.</p>}
      {groups?.map((group) => (
        <section key={group.provider}>
          <h3>
            <span className="dot" style={{ background: group.color }} />
            {group.provider}
            <span className="count">{group.skills.length}</span>
          </h3>
          {group.skills.length === 0 ? (
            <p className="muted">Bu sağlayıcı için tanımlı skill bulunamadı.</p>
          ) : (
            group.skills.map(renderSkill)
          )}
        </section>
      ))}
    </main>
  )
}
