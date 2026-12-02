import type { Provider } from '../providers/types'

/**
 * A tab that can serve the run, or null.
 *
 * The remembered id is checked against its current URL rather than trusted: Chrome recycles tab
 * ids across restarts, so a stale id can name somebody else's tab. "Can serve" is the provider's
 * call — for PhotoShelter it means the same portal the run was scanned from.
 */
export async function ensureProviderTab(
  provider: Provider,
  sourceUrl: string,
  preferred: number | null,
): Promise<number | null> {
  if (preferred !== null) {
    try {
      const tab = await chrome.tabs.get(preferred)
      if (tab.id !== undefined && tab.url && provider.canServe(tab.url, sourceUrl)) return tab.id
    } catch {
      // Closed since we last saw it.
    }
  }

  const tabs = await chrome.tabs.query({ url: provider.tabPatterns })
  for (const tab of tabs) {
    if (tab.id !== undefined && tab.url && provider.canServe(tab.url, sourceUrl)) return tab.id
  }
  return null
}
