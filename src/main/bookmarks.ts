import { BookmarkStore as HostBookmarkStore } from '../host/bookmarks'
import { nodeFs } from './nodeFs'

/** Saved locations and profiles in `dir` on the local disk (see host/bookmarks.ts). */
export class BookmarkStore extends HostBookmarkStore {
  constructor(dir: string) {
    super(nodeFs, dir)
  }
}
