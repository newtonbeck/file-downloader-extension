import type { InjectedResult, StrippedChild, StrippedPage } from './api-types'

/**
 * ⚠ Handed to `chrome.scripting.executeScript({ func })`, which serializes it with
 * `Function.prototype.toString()` and re-parses it inside the PhotoShelter page. The same rules as
 * src/providers/dropbox/injected.ts apply: every input is a parameter, nothing but locals and page
 * globals is referenced, only `import type`, errors are RETURNED, and the function stays dumb —
 * one request in, stripped data out. Pagination and reconciliation live in protocol.ts.
 */
export async function photoshelterListInjected(params: {
  kind: string
  id: string | null
  collectionId: string | null
  page: number
  perPage: number
}): Promise<InjectedResult<StrippedPage>> {
  try {
    // The portal's site keys are baked into every page, signed in or not; the session itself
    // travels as cookies. Read fresh each call — a reload may have rotated them.
    const env = (window as unknown as { C2_CFG?: { customEnv?: Record<string, unknown> } }).C2_CFG
      ?.customEnv
    const apiKey = env && typeof env.api_key === 'string' ? env.api_key : null
    const apiKeyV4 = env && typeof env.api_key_v4 === 'string' ? env.api_key_v4 : null
    const orgId = env && typeof env.id === 'string' ? env.id : null
    if (!apiKey) {
      return {
        ok: false,
        error: {
          code: 'NO_SITE_CONFIG',
          message:
            'Could not read the PhotoShelter site settings from this page. Reload the tab and try again.',
          retryable: false,
        },
      }
    }

    const query = new URLSearchParams()
    query.set('api_key', apiKey)
    query.set('fields', '*')
    query.set('page', String(params.page))
    query.set('per_page', String(params.perPage))

    let path: string
    if (params.kind === 'shares') {
      path = '/psapi/v3/mem/user/shares/'
      query.set('sort_by', 'name')
      query.set('sort_dir', 'asc')
    } else if (params.kind === 'root') {
      path = '/psapi/v3/libris/root/children/'
      if (orgId) query.set('org_id', orgId)
    } else if (params.kind === 'collection') {
      path = `/psapi/v3/collection/${encodeURIComponent(params.id ?? '')}/children`
    } else {
      path = `/psapi/v3/gallery/${encodeURIComponent(params.id ?? '')}/media`
      query.set('group_by', 'none')
      if (params.collectionId) query.set('collection_id', params.collectionId)
      // Without these extends the media entries carry ids only — no name, no size.
      const fields = 'file_name,file_size'
      query.set(
        'extend',
        JSON.stringify({
          Image: { fields: `image_id,${fields}`, params: {} },
          Video: { fields: `video_id,${fields}`, params: {} },
          Audio: { fields: `audio_id,${fields}`, params: {} },
          Doc: { fields: `doc_id,${fields}`, params: {} },
        }),
      )
    }

    const response = await fetch(`${path}?${query.toString()}`, { credentials: 'include' })
    const text = await response.text()

    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      return {
        ok: false,
        error: {
          code: 'PROTOCOL_CHANGED',
          message:
            'PhotoShelter returned a web page instead of gallery data. Its internal endpoints have probably changed, so this extension cannot read the gallery reliably.',
          retryable: false,
          fatal: true,
          status: response.status,
          detail: text.slice(0, 400),
        },
      }
    }

    const body = payload as { status?: unknown; data?: unknown; error?: { message?: unknown } }

    if (!response.ok || body.status !== 'ok') {
      const status = response.status
      const retryAfterHeader = response.headers.get('Retry-After')
      const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN
      const denied = status === 401 || status === 403

      if (denied) {
        // A portal lists galleries the user may not open: one with its own permissions
        // (access_inherit "f") answers 401 while its siblings work. A lapsed session answers 401
        // too, so ask the session endpoint which it is — it is 401 only when signed out.
        let signedIn = false
        try {
          const session = await fetch(`/psapi/v3/mem/user/session?api_key=${encodeURIComponent(apiKey)}`, {
            credentials: 'include',
          })
          const sessionBody = (await session.json()) as { status?: unknown }
          signedIn = session.ok && sessionBody.status === 'ok'
        } catch {
          // Unknown counts as signed out: wrongly stopping is recoverable, wrongly skipping is not.
        }
        return {
          ok: false,
          error: signedIn
            ? {
                code: 'ACCESS_DENIED',
                message: 'You do not have access to this gallery.',
                retryable: false,
                inaccessible: true,
                status,
              }
            : {
                code: 'SIGNED_OUT',
                message: 'You are signed out of this PhotoShelter site. Sign in, reload the tab, and scan again.',
                retryable: false,
                status,
              },
        }
      }

      return {
        ok: false,
        error: {
          code: status === 429 ? 'THROTTLED' : 'REQUEST_REJECTED',
          message: 'PhotoShelter refused the request. It may be rate-limiting; try again in a few minutes.',
          retryable: status !== 404,
          status,
          retryAfterMs: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : undefined,
          detail: typeof body.error?.message === 'string' ? body.error.message : text.slice(0, 400),
        },
      }
    }

    const data = (body.data ?? {}) as Record<string, unknown>
    // An empty gallery or collection omits the list key altogether and reports a Total of 0.
    // Only that exact combination means "empty"; a missing list with any other count is a
    // response we do not understand.
    const listed = params.kind === 'gallery' ? data.GalleryMedia : data.Children
    const rawList = listed === undefined && Number(data.Total ?? data.TotalChildren) === 0 ? [] : listed
    if (!Array.isArray(rawList)) {
      return {
        ok: false,
        error: {
          code: 'PROTOCOL_CHANGED',
          message:
            'PhotoShelter returned gallery data in a shape this extension does not recognise. Its internal endpoints have probably changed.',
          retryable: false,
          fatal: true,
          detail: text.slice(0, 400),
        },
      }
    }

    const children: StrippedChild[] = []
    for (const wrapper of rawList as Array<Record<string, Record<string, unknown>>>) {
      // Each entry is a one-key wrapper naming its type: { ChildGallery: {...} },
      // { GalleryVideo: { video_id, Video: { file_name, file_size } } }, and so on.
      const wrapperKey = Object.keys(wrapper)[0] ?? ''
      const node = wrapper[wrapperKey] ?? {}

      if (wrapperKey === 'ChildCollection') {
        children.push({
          type: 'collection',
          id: String(node.collection_id ?? ''),
          name: String(node.name ?? ''),
          bytes: 0,
        })
      } else if (wrapperKey === 'ChildGallery') {
        children.push({
          type: 'gallery',
          id: String(node.gallery_id ?? ''),
          name: String(node.name ?? ''),
          bytes: 0,
        })
      } else {
        // GalleryImage → Image / image_id, GalleryVideo → Video / video_id, …
        const mediaType = wrapperKey.replace(/^Gallery/, '')
        const media = (node[mediaType] ?? {}) as Record<string, unknown>
        const id = node[`${mediaType.toLowerCase()}_id`] ?? media[`${mediaType.toLowerCase()}_id`]
        // Sizes arrive as decimal strings.
        const size = Number(media.file_size)
        children.push({
          type: 'media',
          id: typeof id === 'string' ? id : '',
          name: typeof media.file_name === 'string' ? media.file_name : '',
          bytes: Number.isFinite(size) && size >= 0 ? size : -1,
        })
      }
    }

    // The root listing reports its count as TotalChildren; every other listing as Total.
    const totalRaw = data.Total ?? data.TotalChildren
    const total = Number(totalRaw)

    return {
      ok: true,
      value: {
        children,
        total: totalRaw !== undefined && Number.isFinite(total) ? total : null,
        apiKeyV4,
      },
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'NETWORK',
        message: 'Could not reach PhotoShelter from the gallery tab.',
        retryable: true,
        detail: error instanceof Error ? error.message : String(error),
      },
    }
  }
}
