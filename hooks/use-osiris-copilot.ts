"use client"

import { useCallback, useMemo } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { classifyCopilotError, type CopilotErrorInfo } from "@/lib/osiris/copilot-errors"

export type { CopilotErrorInfo }

export interface UseOsirisCopilotOptions {
  orgId: string
  workspaceId: string
  projectId?: string
  activeFile?: string
  activeSource?: string
}

export function useOsirisCopilot(opts: UseOsirisCopilotOptions) {
  const { orgId, workspaceId, projectId, activeFile, activeSource } = opts

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/osiris/copilot",
        body: () => ({
          orgId,
          workspaceId,
          ...(projectId ? { projectId } : {}),
          ...(activeFile ? { activeFile } : {}),
          ...(activeSource ? { activeSource } : {}),
        }),
      }),
    [orgId, workspaceId, projectId, activeFile, activeSource],
  )

  const { messages, sendMessage, regenerate, clearError, stop, status, error, setMessages } = useChat({
    transport,
  })

  const errorInfo = useMemo(() => classifyCopilotError(error), [error])

  const retryLastTurn = useCallback(() => {
    clearError()
    void regenerate()
  }, [clearError, regenerate])

  return {
    messages,
    sendMessage,
    stop,
    status,
    error,
    errorInfo,
    retryLastTurn,
    dismissError: clearError,
    setMessages,
  }
}
