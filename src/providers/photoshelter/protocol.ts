import { asProviderError, providerError } from '../types'
import type { ProviderError } from '../types'
import type { InjectedResult, PhotoShelterFolderRaw, StrippedChild, StrippedPage } from './api-types'
import { photoshelterListInjected } from './injected'

/** The portal's own UI asks for 50; 100 halves the requests and is honoured. */
const PER_PAGE = 100
const MAX_PAGES = 500
const LIST_ATTEMPTS = 3
const PAGE_DELAY_MS = 300

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jittered(ms: number): number {
  return Math.round(ms * (0.8 + Math.random() * 0.4))
}

function protocolChanged(detail: string): Error {
  return providerError({
    code: 'PROTOCOL_CHANGED',
    message:
      'PhotoShelter’s gallery listing did not behave as expected, so this extension cannot read the gallery reliably.',
    retryable: false,
    fatal: true,
    detail,
  })
}

async function runInPage<Args extends unknown[], Value>(
  tabId: number,
  func: (...args: Args) => Promise<InjectedResult<Value>>,
  args: Args,
): Promise<Value> {
  let results
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args })
  } catch (error) {
    throw providerError({
      code: 'TAB_LOST',
      message: 'Lost the PhotoShelter tab. Open the gallery again to continue.',
      retryable: true,
      needsTab: true,
      detail: error instanceof Error ? error.message : String(error),
    })
  }

  const result = results[0]?.result
  if (!result) throw protocolChanged('injection returned nothing')
  if (!result.ok) throw providerError(result.error)
  return result.value
}

async function listOnePage(
  tabId: number,
  folder: PhotoShelterFolderRaw,
  page: number,
): Promise<StrippedPage> {
  let lastError: ProviderError | null = null

  for (let attempt = 1; attempt <= LIST_ATTEMPTS; attempt += 1) {
    try {
      return await runInPage(tabId, photoshelterListInjected, [
        { kind: folder.kind, id: folder.id, collectionId: folder.collectionId, page, perPage: PER_PAGE },
      ])
    } catch (error) {
      const info = asProviderError(error)
      if (!info || !info.retryable) throw error
      lastError = info
      if (attempt < LIST_ATTEMPTS) {
        await sleep(Math.min(info.retryAfterMs ?? 0, 10_000) || jittered(1500 * attempt))
      }
    }
  }

  throw providerError({
    ...(lastError ?? { code: 'REQUEST_REJECTED', message: 'PhotoShelter would not list this gallery.' }),
    retryable: false,
  })
}

function describe(folder: PhotoShelterFolderRaw): string {
  return `${folder.kind}${folder.id ? ` ${folder.id}` : ''}`
}

/**
 * Every child of one folder, pagination drained and reconciled against the listing's own Total.
 *
 * Not every endpoint honours paging — Invited Galleries returns everything on every page — so
 * children are de-duplicated by id and the loop stops on reaching Total rather than on an empty
 * page. A count that never reaches Total is a hard error, never a warning: a short listing is a
 * silently partial download.
 */
export async function listAllChildren(
  tabId: number,
  folder: PhotoShelterFolderRaw,
): Promise<{ children: StrippedChild[]; apiKeyV4: string | null }> {
  const seen = new Set<string>()
  const all: StrippedChild[] = []
  let expected: number | null = null
  let apiKeyV4: string | null = null

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const value = await listOnePage(tabId, folder, page)
    apiKeyV4 = value.apiKeyV4 ?? apiKeyV4

    if (page === 1) {
      // The count is the only proof of completeness, so its absence is fatal rather than tolerated.
      if (value.total === null) throw protocolChanged(`no Total for ${describe(folder)}`)
      expected = value.total
    }

    let fresh = 0
    for (const child of value.children) {
      const key = `${child.type}:${child.id}`
      if (seen.has(key)) continue
      seen.add(key)
      all.push(child)
      fresh += 1
    }

    if (expected !== null && all.length >= expected) break
    // A page that adds nothing new means the endpoint has stopped advancing; the count check
    // below turns that into the right error.
    if (fresh === 0) break
    await sleep(jittered(PAGE_DELAY_MS))
  }

  if (expected !== null && all.length !== expected) {
    throw providerError({
      code: 'INCOMPLETE_LISTING',
      message: `PhotoShelter listed ${all.length} of ${expected} items in one of the galleries. Stopping rather than downloading part of it.`,
      retryable: false,
      fatal: true,
      detail: describe(folder),
    })
  }

  return { children: all, apiKeyV4 }
}
