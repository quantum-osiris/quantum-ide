// Restricted ZIP32 profile for replication capsules. UTF-8 text only, STORED entries,
// no paths, extras, timestamps, compression, filesystem extraction or ZIP64.
const utf8 = new TextEncoder()
const maxBytes = 16 * 1024 * 1024
const namePattern = /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/

function crc32(data: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function packCapsule(files: Record<string, string>) {
  const names = Object.keys(files).sort()
  if (!names.length || names.length > 20 || names.some(n => !namePattern.test(n))) throw Error("Invalid capsule filenames.")
  const items = names.map(name => {
    const payload = utf8.encode(files[name])
    return { name: utf8.encode(name), payload, checksum: crc32(payload), offset: 0 }
  })
  const length = items.reduce((n, item) => n + 30 + 46 + 2 * item.name.length + item.payload.length, 22)
  if (length > maxBytes) throw Error("The replication capsule exceeds 16 MiB.")
  const out = new Uint8Array(length)
  const view = new DataView(out.buffer)
  let pos = 0
  function u16(x: number) { view.setUint16(pos, x, true); pos += 2 }
  function u32(x: number) { view.setUint32(pos, x, true); pos += 4 }
  function write(data: Uint8Array) { out.set(data, pos); pos += data.length }
  function header(item: typeof items[number]) {
    u16(20) // version needed
    u16(0x0800) // UTF-8
    u16(0) // stored
    u16(0)
    u16(33) // DOS epoch, 1980-01-01
    u32(item.checksum)
    u32(item.payload.length)
    u32(item.payload.length)
    u16(item.name.length)
    u16(0)
  }
  for (const item of items) {
    item.offset = pos
    u32(0x04034b50)
    header(item)
    write(item.name)
    write(item.payload)
  }
  const start = pos
  for (const item of items) {
    u32(0x02014b50)
    u16(20)
    header(item)
    u16(0)
    u16(0)
    u16(0)
    u32(0)
    u32(item.offset)
    write(item.name)
  }
  const size = pos - start
  u32(0x06054b50)
  u16(0)
  u16(0)
  u16(items.length)
  u16(items.length)
  u32(size)
  u32(start)
  u16(0)
  return out
}

export function unpackCapsule(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw Error("Oversized replication capsule.")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const files: Record<string, string> = Object.create(null)
  let pos = 0
  while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const start = pos + 30
    const body = start + view.getUint16(pos + 26, true)
    const end = body + view.getUint32(pos + 18, true)
    if (end > bytes.length || body - start > 48 || Object.keys(files).length >= 20) throw Error("Invalid capsule entry.")
    const name = decode.decode(bytes.subarray(start, body))
    if (!namePattern.test(name) || Object.hasOwn(files, name)) throw Error("Invalid or duplicate capsule name.")
    files[name] = decode.decode(bytes.subarray(body, end))
    pos = end
  }
  // Regenerate every local header, CRC, directory and end record. Reject any alternate interpretation.
  const canonical = packCapsule(files)
  if (canonical.length !== bytes.length || canonical.some((x,i) => x !== bytes[i])) throw Error("Invalid capsule ZIP or checksum.")
  return files
}
