"use client"

import { useMemo } from "react"
import { projectGroups, type CloudWorkspaceLike, type DisambiguatedCloudProject } from "@/lib/workbench/workspace-disambiguation"

export function ProjectTree<T extends CloudWorkspaceLike>({ projects, activeId, busy, open }: {
  projects: T[]
  activeId: string | null
  busy: boolean
  open: (project: T) => void
}) {
  const groups = useMemo(() => projectGroups(projects, activeId), [projects, activeId])
  function row(item: DisambiguatedCloudProject<T>) {
    const { project } = item
    return <button type="button" className="wb-project" disabled={busy}
      aria-pressed={project.id === activeId} onClick={() => open(project)}
      title={project.name + " · " + project.updatedAt}>
      <strong>{item.cleanTitle}</strong>
      <span>
        {item.isFork && <b data-testid="cloud-project-fork-badge">Fork</b>}
        {project.language === "openqasm3" ? "QASM" : "DNA"} · {item.hashBadge} · {item.relativeTime}
      </span>
    </button>
  }
  return <ul className="wb-tree">
    {groups.map(({key, parent, others}) => <li key={key}>
      {row(parent)}
      {others.length > 0 && <details>
        <summary aria-label={others.length + " related to " + parent.cleanTitle}>
          {others.length} related {others.length === 1 ? "save" : "saves"}
        </summary>
        <ul>{others.map(item => <li key={item.project.id}>{row(item)}</li>)}</ul>
      </details>}
    </li>)}
  </ul>
}
