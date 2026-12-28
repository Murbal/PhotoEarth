import type { LatLng, PlaceDetails, PlaceSuggestion, Result } from '@shared/types'

/**
 * Place search through Autocomplete, asked once per submitted search rather than while typing
 * (Text Search would cost more). The searches up to a picked result and its Place Details call
 * share one session token. Requests go through the main process so the key stays out of renderer
 * network logs and CORS doesn't apply.
 */
export class PlacesSession {
  private token = crypto.randomUUID()
  private seq = 0

  async search(query: string, bias?: LatLng): Promise<Result<PlaceSuggestion[]> | null> {
    const id = ++this.seq
    const res = await window.photoearth.places.autocomplete({ input: query, sessionToken: this.token, bias })
    // Drop responses that arrive after a newer search.
    return id === this.seq ? res : null
  }

  async details(placeId: string): Promise<Result<PlaceDetails>> {
    const res = await window.photoearth.places.details(placeId, this.token)
    this.token = crypto.randomUUID()
    return res
  }
}
