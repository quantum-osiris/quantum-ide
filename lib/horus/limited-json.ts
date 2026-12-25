/** Bound both declared and streamed UTF-8 data before parsing any JSON. */
export async function limitedJson(message: Request | Response, maxBytes: number): Promise<unknown> {
  const reader = message.body?.getReader()
  if (!reader) throw new SyntaxError("Missing JSON body")
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let size = 0
    let raw = ""
    if (Number(message.headers.get("content-length")) > maxBytes) {
      await reader.cancel()
      throw new RangeError("JSON too large")
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new RangeError("JSON too large")
      }
      raw += decoder.decode(value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode())
  } finally {
    reader.releaseLock()
  }
}
