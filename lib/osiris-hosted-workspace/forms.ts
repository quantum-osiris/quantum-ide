export const taskStatuses = ["todo", "doing", "done"] as const
export type TaskStatus = (typeof taskStatuses)[number]
export const statusLabels: Record<TaskStatus, string> = {
  todo: "To do",
  doing: "In progress",
  done: "Done",
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return taskStatuses.some((status) => status === value)
}
