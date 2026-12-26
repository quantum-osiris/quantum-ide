"use client"

import { useMemo } from "react"
import { projectGroups, revisionGroups, type CloudWorkspaceLike, type DisambiguatedCloudProject } from "@/lib/workbench/workspace-disambiguation"

export function ProjectTree<T extends CloudWorkspaceLike>({ projects, activeId, busy, open, cloud=false }: {
  projects: T[]
  activeId: string | null
  busy: boolean
  cloud?: boolean
  open: (project: T) => void
}) {
  const groups = useMemo(() => (cloud ? revisionGroups : projectGroups)(projects, activeId), [projects, activeId, cloud])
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
        <summary aria-label={(cloud ? (others.length+1)+" identical revisions of " : others.length+" related to ")+parent.cleanTitle}>
          {cloud ? (others.length+1)+" revisions" : others.length+" related "+(others.length===1?"save":"saves")}
        </summary>
        <ul>{(cloud?[parent,...others]:others).map(item => <li key={item.project.id}>
          {row(item)}
          {cloud && <time className="block px-2 pb-2 text-[11px] text-muted-foreground" dateTime={item.project.updatedAt}>
            {item.project.updatedAt.replace("T"," ").replace(/\.\d+Z$/, " UTC")}
          </time>}
        </li>)}</ul>
      </details>}
    </li>)}
  </ul>
}
