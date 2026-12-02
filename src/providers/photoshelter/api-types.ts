import type { ProviderError } from '../types'

export const FolderKind = {
  /** "Invited Galleries": everything shared with the signed-in user. */
  Shares: 'shares',
  /** The portal's own top level ("Galleries"). */
  Root: 'root',
  Collection: 'collection',
  Gallery: 'gallery',
} as const
export type FolderKind = (typeof FolderKind)[keyof typeof FolderKind]

export interface PhotoShelterFolderRaw {
  /** The portal, e.g. https://acme.photoshelter.com — its session cookies are not shared. */
  origin: string
  kind: FolderKind
  /** Null for Shares and Root. */
  id: string | null
  /**
   * The collection a gallery was reached through. PhotoShelter grants access to a gallery via
   * its parent collection, so a gallery listed without this context answers 401.
   */
  collectionId: string | null
}

export interface PhotoShelterFileRaw {
  origin: string
  mediaId: string
  galleryId: string
  collectionId: string | null
  /**
   * The portal's public v4 site key, read from the page at scan time. Not a credential — every
   * visitor's page carries it — but the download endpoint answers 403 without it.
   */
  apiKey: string
}

export const ChildType = {
  Collection: 'collection',
  Gallery: 'gallery',
  Media: 'media',
} as const
export type ChildType = (typeof ChildType)[keyof typeof ChildType]

/** What the injected function returns per child — everything else is stripped in the page. */
export interface StrippedChild {
  type: ChildType
  id: string
  name: string
  /** -1 when the listing carried no readable size; the provider treats that as a protocol change. */
  bytes: number
}

export interface StrippedPage {
  children: StrippedChild[]
  total: number | null
  apiKeyV4: string | null
}

export type InjectedResult<T> = { ok: true; value: T } | { ok: false; error: ProviderError }
