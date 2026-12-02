// Allowlist of absolute file paths the privileged `media://` scheme may serve.
// Populated as assets are probed or projects opened, so a compromised renderer
// can't read arbitrary files off disk through the bypassCSP media protocol.

import { isAbsolute, resolve } from 'path'

const allowed = new Set<string>()

function norm(p: string): string {
  const s = resolve(p).replace(/\\/g, '/')
  // Windows file system is case-insensitive; match accordingly.
  return process.platform === 'win32' ? s.toLowerCase() : s
}

export function allowPath(p: string): void {
  if (p && !p.includes('\0') && isAbsolute(p)) allowed.add(norm(p))
}

export function isPathAllowed(p: string): boolean {
  return Boolean(p && !p.includes('\0') && isAbsolute(p) && allowed.has(norm(p)))
}
