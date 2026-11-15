/** Reads and writes the Mission Control state as one JSON file on this machine. Server-only. */
import "server-only"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { EMPTY_STATE, isMissionState, type MissionState } from "./mission-store"

/** `OSIRIS_DATA_DIR`, or `.osiris-data` in the application folder (git-ignored). */
export function dataDir(): string {
  return process.env.OSIRIS_DATA_DIR || path.join(process.cwd(), ".osiris-data")
}

const file = () => path.join(dataDir(), "mission-control.json")

export async function loadMission(): Promise<MissionState> {
  let raw: string
  try { raw = await readFile(file(), "utf8") } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_STATE
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  // A file in another shape is never overwritten: the caller gets an error and the file stays.
  if (!isMissionState(parsed)) throw new Error("mission-control.json has an unexpected shape; it was left untouched.")
  return parsed
}

let queue: Promise<unknown> = Promise.resolve()

/** Applies `change` to the stored state and writes the result; changes run one at a time. */
export function updateMission(change: (state: MissionState) => MissionState | Promise<MissionState>): Promise<MissionState> {
  const run = queue.then(async () => {
    const next = await change(await loadMission())
    await mkdir(dataDir(), { recursive: true, mode: 0o700 })
    const temporary = `${file()}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(next, null, 1), { mode: 0o600 })
    await rename(temporary, file())
    return next
  })
  queue = run.catch(() => undefined)
  return run
}
