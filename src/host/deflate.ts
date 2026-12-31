/** zlib streams through the web's compression API, which needs no Node import. */
const through = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream)).arrayBuffer())

export const inflated = (bytes: Uint8Array): Promise<Uint8Array> => through(bytes, new DecompressionStream('deflate'))
export const deflated = (bytes: Uint8Array): Promise<Uint8Array> => through(bytes, new CompressionStream('deflate'))
