/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) + Strict I-JSON (RFC 7493) Parser.
 *
 * Implements:
 * - RFC 8785 §3.2.2.2 string escaping (lowercase \u00xx for control chars, short escapes \b \t \n \f \r \" \\)
 * - RFC 8785 §3.2.2.3 IEEE-754 number formatting (ECMAScript Number.prototype.toString, -0 -> "0", rejects NaN/Infinity)
 * - RFC 8785 §3.2.3 UTF-16 code unit lexicographical property sorting (critical for non-BMP characters > U+FFFF)
 * - RFC 7493 (I-JSON) strict parser rejecting duplicate object keys at any nesting depth, unpaired UTF-16 surrogates,
 *   trailing tokens, and prototype-pollution vectors (`__proto__` defined via Object.defineProperty).
 *
 * Pure erasable TypeScript with zero Node-only or browser-only imports.
 */

import { sha256Hex } from "../quantum/engine.ts"

/**
 * Compare two strings strictly by UTF-16 code unit order (RFC 8785 §3.2.3).
 * In JavaScript, `charCodeAt(i)` returns the 16-bit UTF-16 code unit at index `i`.
 */
export function compareUtf16CodeUnits(a: string, b: string): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i)
    if (diff !== 0) return diff
  }
  return a.length - b.length
}

/**
 * Check whether a JS string contains any unpaired UTF-16 surrogate code units.
 */
export function hasUnpairedSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate must be followed by a low surrogate
      if (i + 1 >= s.length) return true
      const next = s.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i++ // skip paired low surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Unpaired low surrogate
      return true
    }
  }
  return false
}

/**
 * Format a string according to RFC 8785 §3.2.2.2.
 */
export function jcsFormatString(s: string): string {
  if (hasUnpairedSurrogate(s)) {
    throw new TypeError("RFC 8785 JCS rejects strings containing unpaired UTF-16 surrogates.")
  }
  let out = '"'
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code === 0x22) {
      out += '\\"'
    } else if (code === 0x5c) {
      out += "\\\\"
    } else if (code === 0x08) {
      out += "\\b"
    } else if (code === 0x09) {
      out += "\\t"
    } else if (code === 0x0a) {
      out += "\\n"
    } else if (code === 0x0c) {
      out += "\\f"
    } else if (code === 0x0d) {
      out += "\\r"
    } else if (code < 0x20) {
      out += "\\u" + code.toString(16).padStart(4, "0").toLowerCase()
    } else {
      out += s[i]
    }
  }
  out += '"'
  return out
}

/**
 * Format an IEEE-754 double according to RFC 8785 §3.2.2.3 (ECMAScript Number.prototype.toString).
 */
export function jcsFormatNumber(n: number): string {
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new TypeError(`RFC 8785 JCS rejects non-finite number: ${String(n)}`)
  }
  if (n === 0) {
    // Handles both +0 and -0
    return "0"
  }
  return Number.prototype.toString.call(n)
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Serialize a JSON value to its canonical RFC 8785 (JCS) string representation.
 * Throws TypeError on non-JSON types (`undefined`, `NaN`, `Infinity`, functions, symbols, non-plain objects, unpaired surrogates).
 */
export function jcsCanonicalize(value: unknown): string {
  if (value === null) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") return jcsFormatNumber(value)
  if (typeof value === "string") return jcsFormatString(value)

  if (Array.isArray(value)) {
    const parts: string[] = []
    for (let i = 0; i < value.length; i++) {
      parts.push(jcsCanonicalize(value[i]))
    }
    return `[${parts.join(",")}]`
  }

  if (isPlainJsonObject(value)) {
    const keys = Object.keys(value).sort(compareUtf16CodeUnits)
    const parts: string[] = []
    for (const key of keys) {
      const propVal = value[key]
      if (propVal === undefined) {
        throw new TypeError(`RFC 8785 JCS rejects undefined property value at key "${key}".`)
      }
      parts.push(`${jcsFormatString(key)}:${jcsCanonicalize(propVal)}`)
    }
    return `{${parts.join(",")}}`
  }

  throw new TypeError(`RFC 8785 JCS rejects non-JSON value of type ${typeof value}`)
}

/**
 * Compute lowercase 64-hex SHA-256 over the UTF-8 bytes of `jcsCanonicalize(value)`.
 */
export function jcsSha256Hex(value: unknown): string {
  return sha256Hex(jcsCanonicalize(value))
}

// ── Strict RFC 8259 / I-JSON (RFC 7493) Parser with Duplicate-Key Rejection ──

export interface StrictParseOptions {
  maxBytes?: number
  maxDepth?: number
}

/**
 * Parse a raw JSON string strictly:
 * - Rejects duplicate object keys at any nesting level
 * - Rejects unpaired UTF-16 surrogates
 * - Rejects trailing garbage, comments, NaN, Infinity, leading zeros
 * - Enforces byte length and nesting depth limits
 * - Defines properties via Object.defineProperty so `__proto__` cannot mutate Object.prototype
 */
export function parseJsonStrict(raw: string, options: StrictParseOptions = {}): unknown {
  if (typeof raw !== "string") {
    throw new SyntaxError("JSON input must be a string.")
  }
  const maxBytes = options.maxBytes ?? 1024 * 1024
  const maxDepth = options.maxDepth ?? 64
  const byteLen = new TextEncoder().encode(raw).length
  if (byteLen > maxBytes) {
    throw new RangeError(`JSON payload exceeds maximum size (${byteLen} > ${maxBytes} bytes).`)
  }

  let pos = 0
  const len = raw.length

  function skipWhitespace(): void {
    while (pos < len) {
      const ch = raw.charCodeAt(pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos++
      } else {
        break
      }
    }
  }

  function parseString(): string {
    if (raw.charCodeAt(pos) !== 0x22) {
      throw new SyntaxError(`Expected '"' at position ${pos}`)
    }
    pos++ // skip opening '"'
    let out = ""
    while (pos < len) {
      const ch = raw.charCodeAt(pos++)
      if (ch === 0x22) {
        if (hasUnpairedSurrogate(out)) {
          throw new SyntaxError("String contains unpaired UTF-16 surrogate.")
        }
        return out
      }
      if (ch < 0x20) {
        throw new SyntaxError(`Unescaped control character in string at position ${pos - 1}`)
      }
      if (ch === 0x5c) {
        if (pos >= len) throw new SyntaxError("Unexpected end of string escape")
        const esc = raw.charCodeAt(pos++)
        switch (esc) {
          case 0x22:
            out += '"'
            break
          case 0x5c:
            out += "\\"
            break
          case 0x2f:
            out += "/"
            break
          case 0x62:
            out += "\b"
            break
          case 0x66:
            out += "\f"
            break
          case 0x6e:
            out += "\n"
            break
          case 0x72:
            out += "\r"
            break
          case 0x74:
            out += "\t"
            break
          case 0x75: {
            if (pos + 4 > len) throw new SyntaxError("Incomplete \\uXXXX escape")
            const hex = raw.slice(pos, pos + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new SyntaxError(`Invalid \\u${hex} escape at position ${pos}`)
            }
            pos += 4
            out += String.fromCharCode(parseInt(hex, 16))
            break
          }
          default:
            throw new SyntaxError(`Invalid escape sequence at position ${pos - 1}`)
        }
      } else {
        out += String.fromCharCode(ch)
      }
    }
    throw new SyntaxError("Unterminated string literal")
  }

  function parseNumber(): number {
    const start = pos
    if (raw.charCodeAt(pos) === 0x2d) pos++ // '-'
    if (pos >= len) throw new SyntaxError("Unexpected end of number")
    const firstDigit = raw.charCodeAt(pos)
    if (firstDigit === 0x30) {
      pos++
      if (pos < len) {
        const next = raw.charCodeAt(pos)
        if (next >= 0x30 && next <= 0x39) {
          throw new SyntaxError(`Leading zero not permitted in JSON number at position ${start}`)
        }
      }
    } else if (firstDigit >= 0x31 && firstDigit <= 0x39) {
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) {
        pos++
      }
    } else {
      throw new SyntaxError(`Invalid number at position ${start}`)
    }

    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos++
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        throw new SyntaxError(`Expected digit after decimal point at position ${pos}`)
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) {
        pos++
      }
    }

    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos++
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) {
        pos++
      }
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        throw new SyntaxError(`Expected digit in exponent at position ${pos}`)
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) {
        pos++
      }
    }

    const numStr = raw.slice(start, pos)
    const num = Number(numStr)
    if (!Number.isFinite(num)) {
      throw new RangeError(`Number out of IEEE-754 double range: ${numStr}`)
    }
    return num === 0 ? 0 : num
  }

  function parseObject(depth: number): Record<string, unknown> {
    if (depth > maxDepth) {
      throw new RangeError(`JSON nesting depth exceeds limit (${maxDepth})`)
    }
    pos++ // skip '{'
    skipWhitespace()
    const obj: Record<string, unknown> = {}
    const seenKeys = new Set<string>()
    if (pos < len && raw.charCodeAt(pos) === 0x7d) {
      pos++
      return obj
    }
    while (pos < len) {
      skipWhitespace()
      if (raw.charCodeAt(pos) !== 0x22) {
        throw new SyntaxError(`Expected string key in object at position ${pos}`)
      }
      const key = parseString()
      if (seenKeys.has(key)) {
        throw new SyntaxError(`Duplicate object key "${key}" rejected by strict I-JSON / RFC 8785 parser.`)
      }
      seenKeys.add(key)
      skipWhitespace()
      if (raw.charCodeAt(pos) !== 0x3a) {
        throw new SyntaxError(`Expected ':' after key "${key}" at position ${pos}`)
      }
      pos++
      skipWhitespace()
      const val = parseValue(depth + 1)
      Object.defineProperty(obj, key, {
        value: val,
        enumerable: true,
        configurable: true,
        writable: true,
      })
      skipWhitespace()
      const sep = raw.charCodeAt(pos)
      if (sep === 0x7d) {
        pos++
        return obj
      }
      if (sep !== 0x2c) {
        throw new SyntaxError(`Expected ',' or '}' in object at position ${pos}`)
      }
      pos++
    }
    throw new SyntaxError("Unterminated JSON object")
  }

  function parseArray(depth: number): unknown[] {
    if (depth > maxDepth) {
      throw new RangeError(`JSON nesting depth exceeds limit (${maxDepth})`)
    }
    pos++ // skip '['
    skipWhitespace()
    const arr: unknown[] = []
    if (pos < len && raw.charCodeAt(pos) === 0x5d) {
      pos++
      return arr
    }
    while (pos < len) {
      skipWhitespace()
      arr.push(parseValue(depth + 1))
      skipWhitespace()
      const sep = raw.charCodeAt(pos)
      if (sep === 0x5d) {
        pos++
        return arr
      }
      if (sep !== 0x2c) {
        throw new SyntaxError(`Expected ',' or ']' in array at position ${pos}`)
      }
      pos++
    }
    throw new SyntaxError("Unterminated JSON array")
  }

  function parseValue(depth: number): unknown {
    skipWhitespace()
    if (pos >= len) throw new SyntaxError("Unexpected end of JSON input")
    const ch = raw.charCodeAt(pos)
    if (ch === 0x22) return parseString()
    if (ch === 0x7b) return parseObject(depth)
    if (ch === 0x5b) return parseArray(depth)
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseNumber()
    if (raw.startsWith("true", pos)) {
      pos += 4
      return true
    }
    if (raw.startsWith("false", pos)) {
      pos += 5
      return false
    }
    if (raw.startsWith("null", pos)) {
      pos += 4
      return null
    }
    throw new SyntaxError(`Unexpected token at position ${pos}`)
  }

  const result = parseValue(1)
  skipWhitespace()
  if (pos !== len) {
    throw new SyntaxError(`Unexpected trailing content at position ${pos}`)
  }
  return result
}
