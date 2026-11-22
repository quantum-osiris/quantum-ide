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

const copilotTransport = new DefaultChatTransport({
  api: "/api/osiris/copilot",
})

export function useOsirisCopilot(opts: UseOsirisCopilotOptions) {
  const { orgId, workspaceId, projectId, activeFile, activeSource } = opts

  const {
    messages,
    sendMessage: rawSendMessage,
    regenerate,
    clearError,
    stop,
    status,
    error,
    setMessages,
  } = useChat({
    transport: copilotTransport,
  })

  const buildRequestBody = useCallback(
    () => ({
      ...(orgId ? { orgId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(activeSource ? { activeSource } : {}),
    }),
    [orgId, workspaceId, projectId, activeFile, activeSource],
  )

  const sendMessage = useCallback(
    (message: Parameters<typeof rawSendMessage>[0]) =>
      rawSendMessage(message, { body: buildRequestBody() }),
    [rawSendMessage, buildRequestBody],
  )

  const errorInfo = useMemo(() => classifyCopilotError(error), [error])

  const retryLastTurn = useCallback(() => {
    clearError()
    void regenerate({ body: buildRequestBody() })
  }, [clearError, regenerate, buildRequestBody])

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
