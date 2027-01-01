export interface RoomCreateSettings {
  duration: string
  wheel: string
  playerLimit: string
  roundLimit: string
}

export function normalizePlayerName(raw: unknown): string {
  return String(raw ?? "").trim().slice(0, 18)
}

export function isValidPlayerName(raw: unknown): boolean {
  return normalizePlayerName(raw).length > 0
}

export function normalizeRoomCode(raw: unknown): string {
  return String(raw ?? "").replace(/\D/g, "").slice(0, 6)
}

export function isValidRoomCode(raw: unknown): boolean {
  return /^\d{6}$/.test(normalizeRoomCode(raw))
}

export function buildRoomParams(
  mode: "create" | "join",
  name: string,
  code?: string,
  avatarIndex = 0,
  settings?: RoomCreateSettings,
): URLSearchParams | null {
  const cleanName = normalizePlayerName(name)
  if (!cleanName) return null
  const safeAvatar = Number.isFinite(avatarIndex) ? Math.max(0, Math.min(7, Math.trunc(avatarIndex))) : 0
  const params = new URLSearchParams({ mode, name: cleanName, avatar: String(safeAvatar) })
  if (mode === "join") {
    const cleanCode = normalizeRoomCode(code)
    if (!isValidRoomCode(cleanCode)) return null
    params.set("code", cleanCode)
  }
  if (mode === "create" && settings) {
    Object.entries(settings).forEach(([key, value]) => params.set(key, value))
  }
  return params
}

export function resolveNameEnterAction(
  isTabbedLayout: boolean,
  joining: boolean,
  hasValidName: boolean,
): "create" | "join" | null {
  if (!hasValidName || !isTabbedLayout) return null
  return joining ? "join" : "create"
}
