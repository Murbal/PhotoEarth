import { JsonFile as HostJsonFile } from '../host/jsonStore'
import { nodeFs } from './nodeFs'

/** A JSON file store on the local disk (see host/jsonStore.ts). */
export class JsonFile<T> extends HostJsonFile<T> {
  constructor(file: string, sanitize: (raw: unknown) => T, delayMs?: number) {
    super(nodeFs, file, sanitize, delayMs)
  }
}
