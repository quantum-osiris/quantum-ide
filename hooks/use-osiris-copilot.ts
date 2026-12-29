"use client"

import { useCallback, useEffect, useMemo, useRef } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { classifyCopilotError, type CopilotErrorInfo } from "@/lib/osiris/copilot-errors"

export type { CopilotErrorInfo }

export interface CopilotModelSelectionInput {
  provider?: "auto" | "anthropic" | "openai" | "mistral" | "google" | "ollama" | "gateway" | "neon"
  modelId?: string
}

export interface UseOsirisCopilotOptions {
  expectedOwner?: string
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
    expectedOwner,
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
  const onRouteTraceRef = useRef(onRouteTraceHeader)
  useEffect(() => {
    onSourceHeaderRef.current = onSourceHeader
    onRouteTraceRef.current = onRouteTraceHeader
  }, [onSourceHeader, onRouteTraceHeader])
  const readHeaders = useCallback((headers: Headers) => {
    onSourceHeaderRef.current?.(headers.get("X-OSIRIS-Copilot-Source"))
    onRouteTraceRef.current?.(headers.get("X-Osiris-Route-Trace"))
  }, [])

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/osiris/copilot",
        fetch: async (input, init) => {
          const res = await globalThis.fetch(input, init)
          readHeaders(res.headers)
          return res
        },
      }),
    [readHeaders],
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
      ...(expectedOwner ? { expectedOwner } : {}),
      ...(orgId ? { orgId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(activeSource ? { activeSource } : {}),
      ...(workbenchTelemetrySummary ? { workbenchTelemetrySummary } : {}),
      ...(selectedModel?.provider ? { provider: selectedModel.provider } : {}),
      ...(selectedModel?.modelId ? { modelId: selectedModel.modelId } : {}),
    }),
    [expectedOwner, orgId, workspaceId, projectId, activeFile, activeSource, workbenchTelemetrySummary, selectedModel],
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
