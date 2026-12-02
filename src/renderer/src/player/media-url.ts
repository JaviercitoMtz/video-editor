// Maps an absolute file path to the privileged `media://` scheme served by main.
export function toMediaUrl(absolutePath: string): string {
  const normalized = absolutePath.replace(/\\/g, '/')
  return `media://local/${encodeURIComponent(normalized)}`
}
