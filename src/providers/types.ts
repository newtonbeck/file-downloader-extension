export interface ProviderCtx {
  /** Null when no provider tab is open. A provider that needs one throws with `needsTab`. */
  tabId: number | null
}

export interface FolderRef {
  kind: 'folder'
  name: string
  /** Provider-opaque. */
  raw: unknown
}

export interface FileRef {
  kind: 'file'
  name: string
  sizeBytes: number
  raw: unknown
}

export type EntryRef = FolderRef | FileRef

export interface ProviderError {
  code: string
  /** User-facing and actionable. No jargon, no status codes. */
  message: string
  /** The engine branches on this, never on `code`. */
  retryable: boolean
  /** Cannot proceed until a provider tab is available. */
  needsTab?: boolean
  /** What we hold can no longer be trusted — abort the run loudly rather than continue. */
  fatal?: boolean
  /**
   * This one folder is visible but the user is not allowed into it, while the session itself is
   * fine. A scan skips it and reports it instead of failing. Never set this when the refusal could
   * mean the whole session is gone, or a signed-out scan would "succeed" with nothing in it.
   */
  inaccessible?: boolean
  retryAfterMs?: number
  status?: number
  /** Log only, never shown. */
  detail?: string
}

type Tagged = Error & { providerError: ProviderError }

/** A real Error (so stacks survive) carrying the typed payload the engine branches on. */
export function providerError(error: ProviderError): Tagged {
  const err = new Error(error.message) as Tagged
  err.providerError = error
  return err
}

export function asProviderError(value: unknown): ProviderError | null {
  if (value && typeof value === 'object' && 'providerError' in value) {
    return (value as Tagged).providerError
  }
  return null
}

export type MatchResult = { ok: true; ref: FolderRef } | { ok: false; reason: string }

export interface Provider {
  readonly id: string
  /** Shown to the user, e.g. "Open the Dropbox folder in a tab". */
  readonly label: string
  /** `chrome.tabs.query` patterns for tabs this provider could use; must sit under host_permissions. */
  readonly tabPatterns: string[]
  /**
   * Whether the primary download path needs a live provider tab. When false the tab is only
   * required for scanning, and a run can continue with every provider tab closed.
   */
  readonly needsTabForDownload: boolean
  /** Whether the fallback resolution path (taken after repeated size mismatches) needs a tab. */
  readonly needsTabForFallback: boolean
  /** Cheap host check: is this URL this provider's to judge, whether or not it is scannable. */
  claimsUrl(url: string): boolean
  matchUrl(url: string): MatchResult
  /**
   * Whether a tab at `tabUrl` can serve a run scanned from `sourceUrl`. Providers whose session
   * is per-site (one PhotoShelter portal's cookies are useless on another) compare origins.
   */
  canServe(tabUrl: string, sourceUrl: string): boolean
  /**
   * Whether a finished download is the file the listing promised. This is what catches an error
   * page saved under a video's name; providers that rewrite files on the way out loosen it.
   */
  sizeMatches(expected: number, received: number): boolean
  /** Drains pagination internally — the engine never sees a cursor. */
  listFolder(ctx: ProviderCtx, ref: FolderRef): Promise<EntryRef[]>
  resolveDownloadUrl(ctx: ProviderCtx, ref: FileRef, useFallback: boolean): Promise<string>
}
