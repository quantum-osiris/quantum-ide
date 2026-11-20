/**
 * Device name from GET /api/quantum-bridge/status.
 * Only an explicit device field counts. Service names and `connected: true` alone do not.
 */

const DEVICE_KEYS = ["device_name", "deviceName", "android_device", "androidDevice"] as const

export interface BridgeRefusal {
  error_code: string
  message: string
}

export interface BridgeStatusView {
  deviceName: string | null
  connected: boolean
  refusal: BridgeRefusal | null
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function namedString(v: unknown): string | null {
  if (typeof v !== "string") return null
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function namedDevice(payload: unknown, depth = 0): string | null {
  const rec = obj(payload)
  if (!rec || depth > 5) return null
  for (const key of DEVICE_KEYS) {
    const named = namedString(rec[key])
    if (named) return named
  }
  const deviceString = namedString(rec.device)
  if (deviceString) return deviceString
  const device = obj(rec.device)
  if (device) {
    const named = namedString(device.name) ?? namedString(device.device_name) ?? namedString(device.deviceName)
    if (named) return named
  }
  for (const value of Object.values(rec)) {
    if (!value || typeof value !== "object") continue
    const nested = namedDevice(value, depth + 1)
    if (nested) return nested
  }
  return null
}

/** A device is connected only when this payload both names one and says connected. */
export function bridgeStatusView(status: number, payload: unknown): BridgeStatusView {
  const deviceName = status >= 200 && status < 300 ? namedDevice(payload) : null
  const rec = obj(payload)
  const connected = Boolean(deviceName) && rec?.connected === true
  if (connected && deviceName) return { deviceName, connected: true, refusal: null }
  if (deviceName) {
    return {
      deviceName,
      connected: false,
      refusal: {
        error_code: "BACKEND_REQUIRED",
        message: "Status named a device but did not report it connected.",
      },
    }
  }
  const errorCode = rec && typeof rec.error_code === "string" && rec.error_code ? rec.error_code : "BACKEND_REQUIRED"
  const message =
    rec && typeof rec.message === "string" && rec.message
      ? rec.message
      : "Quantum bridge status did not name a device."
  return { deviceName: null, connected: false, refusal: { error_code: errorCode, message } }
}
