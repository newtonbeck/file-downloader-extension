import type { MatchResult } from '../types'
import { FolderKind } from './api-types'
import type { PhotoShelterFolderRaw, PhotoShelterFileRaw } from './api-types'

// PhotoShelter ids are a type prefix, zero padding, then an opaque tail that may contain '.'.
const GALLERY_ID = /^G0000[A-Za-z0-9._-]{11}$/
const COLLECTION_ID = /^C0000[A-Za-z0-9._-]{11}$/
const ANY_ID = /^[A-Z]{1,2}0{3,4}[A-Za-z0-9._-]{11}$/

/** Portals live on <name>.photoshelter.com; these hosts are PhotoShelter itself, not a portal. */
const NOT_PORTALS = new Set(['www.photoshelter.com', 'photoshelter.com', 'm.psecn.photoshelter.com'])

function reject(reason: string): MatchResult {
  return { ok: false, reason }
}

export function isPortalHost(hostname: string): boolean {
  return hostname.endsWith('.photoshelter.com') && !NOT_PORTALS.has(hostname)
}

function slugToName(slug: string): string {
  try {
    return decodeURIComponent(slug).replace(/-/g, ' ')
  } catch {
    return slug
  }
}

/**
 * The tab's URL → the folder to scan.
 *
 * Portal URLs carry ids rather than names: `/galleries/<C>/<G>/<I>/<slug>` for a photo inside a
 * gallery inside a collection, `/galleries/<C>/<slug>` for a collection. The deepest gallery or
 * collection in the path is what the user is looking at, so that becomes the root. A photo id
 * after the gallery is ignored — scanning from a single photo means "this gallery".
 */
export function parsePortalUrl(rawUrl: string): MatchResult {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return reject('That is not a web address.')
  }

  if (!isPortalHost(url.hostname)) return reject('Open a PhotoShelter gallery to scan it.')

  const segments = url.pathname.split('/').filter(Boolean)
  const origin = url.origin

  if (segments[0] === 'galleries' && segments[1] === 'invited_galleries') {
    return folder({ origin, kind: FolderKind.Shares, id: null, collectionId: null }, 'Invited Galleries')
  }

  const galleryAt = segments.findIndex((segment) => GALLERY_ID.test(segment))
  if (galleryAt >= 0) {
    const parent = segments.slice(0, galleryAt).filter((segment) => COLLECTION_ID.test(segment)).pop()
    const raw: PhotoShelterFolderRaw = {
      origin,
      kind: FolderKind.Gallery,
      id: segments[galleryAt],
      collectionId: parent ?? null,
    }
    return folder(raw, nameAfter(segments, galleryAt) ?? 'PhotoShelter gallery')
  }

  let collectionAt = -1
  segments.forEach((segment, index) => {
    if (COLLECTION_ID.test(segment)) collectionAt = index
  })
  if (collectionAt >= 0) {
    const raw: PhotoShelterFolderRaw = {
      origin,
      kind: FolderKind.Collection,
      id: segments[collectionAt],
      collectionId: null,
    }
    return folder(raw, nameAfter(segments, collectionAt) ?? 'PhotoShelter collection')
  }

  if (segments[0] === 'galleries' && (segments.length === 1 || segments[1] === 'root')) {
    return folder({ origin, kind: FolderKind.Root, id: null, collectionId: null }, 'Galleries')
  }

  return reject('Open a gallery, a collection, or Invited Galleries on this PhotoShelter site to scan it.')
}

function folder(raw: PhotoShelterFolderRaw, name: string): MatchResult {
  return { ok: true, ref: { kind: 'folder', name, raw } }
}

/** The human slug right after an id, if the URL has one and it is not another id. */
function nameAfter(segments: string[], index: number): string | null {
  const next = segments[index + 1]
  if (!next || ANY_ID.test(next)) return null
  return slugToName(next)
}

/**
 * The original, as the portal's own Download button fetches it. PhotoShelter re-embeds metadata
 * into images on the way out, so the bytes differ slightly from the listing — see sizeMatches.
 */
export function downloadUrl(file: PhotoShelterFileRaw): string {
  const url = new URL(`/psapi/v4.0/media/${encodeURIComponent(file.mediaId)}/download`, file.origin)
  url.searchParams.set('api_key', file.apiKey)
  url.searchParams.set('gallery_id', file.galleryId)
  if (file.collectionId) url.searchParams.set('collection_id', file.collectionId)
  return url.toString()
}
