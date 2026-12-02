import { dropboxProvider } from './dropbox'
import { photoshelterProvider } from './photoshelter'
import type { MatchResult, Provider } from './types'

export const PROVIDERS: readonly Provider[] = [dropboxProvider, photoshelterProvider]

/** Runs stored before providers were recorded on the run are Dropbox runs — it was the only one. */
const LEGACY_PROVIDER_ID = dropboxProvider.id

export function providerById(id: string | undefined): Provider {
  const wanted = id ?? LEGACY_PROVIDER_ID
  const found = PROVIDERS.find((provider) => provider.id === wanted)
  if (!found) throw new Error(`Unknown provider “${wanted}”. Cancel this run and scan again.`)
  return found
}

export type ProviderMatch = MatchResult & { provider: Provider | null }

/** The provider that owns this URL and its verdict on it, or a generic refusal when none does. */
export function matchAnyProvider(url: string): ProviderMatch {
  const provider = PROVIDERS.find((candidate) => candidate.claimsUrl(url))
  if (!provider) {
    return {
      ok: false,
      reason: 'Open a Dropbox shared folder or a PhotoShelter gallery to scan it.',
      provider: null,
    }
  }
  return { ...provider.matchUrl(url), provider }
}
