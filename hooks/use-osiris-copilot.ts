"use client"

import { useCallback, useMemo, useRef } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { classifyCopilotError, type CopilotErrorInfo } from "@/lib/osiris/copilot-errors"

export type { CopilotErrorInfo }

export interface CopilotModelSelectionInput {
  provider?: "auto" | "anthropic" | "openai" | "mistral" | "google" | "ollama" | "gateway"
  modelId?: string
}

export interface UseOsirisCopilotOptions {
  orgId: string
  workspaceId: string
  projectId?: string
  activeFile?: string
  activeSource?: string
  workbenchTelemetrySummary?: string
  selectedModel?: CopilotModelSelectionInput | null
  onSourceHeader?: (header: string | null) => void
  onRouteTraceHeader?: (traceJson: string | null) => void
}

export function useOsirisCopilot(opts: UseOsirisCopilotOptions) {
  const {
    orgId,
    workspaceId,
    projectId,
    activeFile,
    activeSource,
    workbenchTelemetrySummary,
    selectedModel,
    onSourceHeader,
    onRouteTraceHeader,
  } = opts
  const onSourceHeaderRef = useRef(onSourceHeader)
  onSourceHeaderRef.current = onSourceHeader
  const onRouteTraceRef = useRef(onRouteTraceHeader)
  onRouteTraceRef.current = onRouteTraceHeader

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/osiris/copilot",
        fetch: async (input, init) => {
          const res = await globalThis.fetch(input, init)
          onSourceHeaderRef.current?.(res.headers.get("X-OSIRIS-Copilot-Source"))
          onRouteTraceRef.current?.(res.headers.get("X-Osiris-Route-Trace"))
          return res
        },
      }),
    [],
  )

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
    transport,
  })

  const buildRequestBody = useCallback(
    () => ({
      ...(orgId ? { orgId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(activeSource ? { activeSource } : {}),
      ...(workbenchTelemetrySummary ? { workbenchTelemetrySummary } : {}),
      ...(selectedModel?.provider ? { provider: selectedModel.provider } : {}),
      ...(selectedModel?.modelId ? { modelId: selectedModel.modelId } : {}),
    }),
    [orgId, workspaceId, projectId, activeFile, activeSource, workbenchTelemetrySummary, selectedModel],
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
