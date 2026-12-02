import { providerError } from '../types'
import type { EntryRef, Provider, ProviderCtx } from '../types'
import { ChildType, FolderKind } from './api-types'
import type { PhotoShelterFileRaw, PhotoShelterFolderRaw } from './api-types'
import { downloadUrl, isPortalHost, parsePortalUrl } from './parse'
import { listAllChildren } from './protocol'

function requireTab(ctx: ProviderCtx): number {
  if (ctx.tabId === null) {
    throw providerError({
      code: 'TAB_REQUIRED',
      message: 'Open the PhotoShelter site in a tab to continue.',
      retryable: true,
      needsTab: true,
    })
  }
  return ctx.tabId
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

function unreadable(name: string): Error {
  return providerError({
    code: 'PROTOCOL_CHANGED',
    message: `Could not read the entry “${name || 'unnamed'}” from PhotoShelter, so this gallery cannot be downloaded completely.`,
    retryable: false,
    fatal: true,
  })
}

export const photoshelterProvider: Provider = {
  id: 'photoshelter',
  label: 'PhotoShelter',
  tabPatterns: ['https://*.photoshelter.com/*'],

  // The download endpoint takes the site key plus the browser's session cookie, both of which
  // chrome.downloads supplies without a page — the tab is only needed for scanning.
  needsTabForDownload: false,
  needsTabForFallback: false,

  claimsUrl(url) {
    try {
      return isPortalHost(new URL(url).hostname)
    } catch {
      return false
    }
  },

  matchUrl: parsePortalUrl,

  // Each portal is its own site with its own session, so only a tab on the same portal will do.
  canServe(tabUrl, sourceUrl) {
    const origin = originOf(sourceUrl)
    return origin !== null && originOf(tabUrl) === origin
  },

  // PhotoShelter re-embeds IPTC/XMP into images on the way out, so a correct download routinely
  // differs from the listed size by kilobytes in either direction (measured: +5 KB on a 13 MB
  // JPEG, −11 KB on a 4 MB one; videos arrive exact). What this must still catch is an error body
  // saved under the file's name, which is a few hundred bytes — hence a ratio, not a delta.
  sizeMatches(expected, received) {
    if (expected <= 0 || received <= 0) return true
    return received >= expected * 0.5 && received <= expected * 1.5 + 1024 * 1024
  },

  async listFolder(ctx, ref) {
    const tabId = requireTab(ctx)
    const folder = ref.raw as PhotoShelterFolderRaw
    const { children, apiKeyV4 } = await listAllChildren(tabId, folder)

    const refs: EntryRef[] = []
    for (const child of children) {
      // Dropping an entry we cannot read would quietly shrink the download, past the point where
      // the count reconciliation could notice.
      if (!child.id || !child.name) throw unreadable(child.name)

      if (child.type === ChildType.Collection || child.type === ChildType.Gallery) {
        const raw: PhotoShelterFolderRaw = {
          origin: folder.origin,
          kind: child.type === ChildType.Collection ? FolderKind.Collection : FolderKind.Gallery,
          id: child.id,
          // A gallery's access context is the collection it was reached through, if any.
          collectionId:
            child.type === ChildType.Gallery && folder.kind === FolderKind.Collection ? folder.id : null,
        }
        refs.push({ kind: 'folder', name: child.name.trim() || child.id, raw })
        continue
      }

      if (child.bytes < 0 || folder.kind !== FolderKind.Gallery || !folder.id) throw unreadable(child.name)
      if (!apiKeyV4) {
        throw providerError({
          code: 'PROTOCOL_CHANGED',
          message:
            'Could not read the PhotoShelter download settings from this page. Its site configuration has probably changed.',
          retryable: false,
          fatal: true,
        })
      }
      const raw: PhotoShelterFileRaw = {
        origin: folder.origin,
        mediaId: child.id,
        galleryId: folder.id,
        collectionId: folder.collectionId,
        apiKey: apiKeyV4,
      }
      refs.push({ kind: 'file', name: child.name, sizeBytes: child.bytes, raw })
    }
    return refs
  },

  // There is no second resolution path: the portal's own button uses this same endpoint. A
  // fallback request therefore just retries it.
  async resolveDownloadUrl(_ctx, ref) {
    return downloadUrl(ref.raw as PhotoShelterFileRaw)
  },
}
