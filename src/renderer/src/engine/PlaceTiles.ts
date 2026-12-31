import { Credit, type CreditDisplay } from 'cesium'
import type { PlaceTile, PlaceTileRequest, Result } from '@shared/types'
import { tileKey, type TileCoord } from '../lib/placeLabels'

/** Tiles kept in memory, oldest dropped first. */
const MAX_TILES = 200

/**
 * The vector tiles with the place names, shared by the map labels and the horizon's peaks so
 * that neither loads one twice, and the credit their source asks for.
 */
export class PlaceTiles {
  private source: string | null = null
  private readonly tiles = new Map<string, Promise<Result<PlaceTile>>>()
  private attribution = ''
  private inUse = false
  private credit: Credit | null = null

  constructor(
    private readonly creditDisplay: CreditDisplay,
    private readonly fetch: (request: PlaceTileRequest) => Promise<Result<PlaceTile>>
  ) {}

  configure(source: string): void {
    if (source === this.source) return
    this.source = source
    this.tiles.clear()
    this.setAttribution('')
  }

  load(tile: TileCoord): Promise<Result<PlaceTile>> {
    const source = this.source
    if (!source) return Promise.resolve({ ok: false, error: { status: 'error', message: 'No place name source.' } })
    const key = tileKey(tile)
    const known = this.tiles.get(key)
    if (known) return known
    const job = this.fetch({ source, z: tile.z, x: tile.x, y: tile.y }).catch(
      (): Result<PlaceTile> => ({ ok: false, error: { status: 'error', message: 'Place names could not be loaded.' } })
    )
    this.tiles.set(key, job)
    if (this.tiles.size > MAX_TILES) this.tiles.delete(this.tiles.keys().next().value!)
    void job.then((res) => {
      if (source !== this.source) return
      if (res.ok) this.setAttribution(res.data.attribution)
      // Failed tiles may be asked for again.
      else if (this.tiles.get(key) === job) this.tiles.delete(key)
    })
    return job
  }

  /** Whether names from the tiles are on screen, which is when the credit shows. */
  setInUse(inUse: boolean): void {
    this.inUse = inUse
    this.updateCredit()
  }

  /** The source's credit; the paths, which come from the same source, report it too. */
  setAttribution(attribution: string): void {
    if (attribution === this.attribution) return
    this.attribution = attribution
    this.updateCredit(true)
  }

  private updateCredit(changed = false): void {
    const show = this.inUse && !!this.attribution
    if (this.credit && (!show || changed)) {
      this.creditDisplay.removeStaticCredit(this.credit)
      this.credit = null
    }
    if (show && !this.credit) {
      // Says what it is for, which keeps it apart from Google's credits. Cesium sanitizes the HTML.
      // The class lets the status bar shorten it instead of leaving it out.
      this.credit = new Credit(`<span class="names-credit">Names and paths: ${this.attribution}</span>`, true)
      this.creditDisplay.addStaticCredit(this.credit)
    }
  }
}
