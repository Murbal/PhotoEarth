import { PhotoStore as HostPhotoStore } from '../host/photos'
import { nodeFs } from './nodeFs'

export { asBytes, PHOTO_MIME, PhotoError, sniffImage, type PhotoInput, type PhotoType } from '../host/photos'

/** Reference photos in `dir` on the local disk (see host/photos.ts). */
export class PhotoStore extends HostPhotoStore {
  constructor(dir: string) {
    super(nodeFs, dir)
  }
}
