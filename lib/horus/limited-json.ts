import { parseJsonStrict } from "../osiris/jcs.ts"

/** Bound both declared and streamed UTF-8 data before parsing any JSON. */
export async function limitedJson(message: Request | Response, maxBytes: number): Promise<unknown> {
  const declared = message.headers.get("content-length")
  const reader = message.body?.getReader()
  if (!reader) throw new SyntaxError("Missing JSON body")
  try {
    if (declared !== null) {
      if (!/^[0-9]+$/.test(declared)) throw new SyntaxError("Invalid content length")
      if (Number(declared) > maxBytes) throw new RangeError("JSON too large")
    }
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let size = 0
    let raw = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new RangeError("JSON too large")
      raw += decoder.decode(value, { stream: true })
    }
    // Compressed responses can report the wire length rather than the decoded length.
    if (declared !== null && !message.headers.has("content-encoding") && Number(declared) !== size) {
      throw new SyntaxError("Incomplete JSON body")
    }
    raw += decoder.decode()
    try {
      // Reject duplicate keys before they can overwrite the intended owner, revision or prompt.
      return parseJsonStrict(raw, { maxBytes })
    } catch {
      // Format and nesting errors are distinct from the transport's byte limit.
      throw new SyntaxError("Invalid JSON")
    }
  } catch (error) {
    // A failed or blocked upstream cancellation must not hide a size or decoding error.
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}
