// Minimal typings for the Cesium renderer internals the terrain shadow pass uses. They are
// exported at runtime by the `cesium` package but marked @private, so its typings omit them.
// Pinned to the installed Cesium version; check them when upgrading Cesium.
// Cesium's own Event: unimported, the name means the DOM's.
import type { Event } from 'cesium'

declare module 'cesium' {
  /** Cesium's WebGL context wrapper (scene.context). */
  export interface CesiumContext {
    readonly webgl2: boolean
    readonly textureFloatLinear: boolean
    readonly floatingPointTexture: boolean
    readonly defaultTexture: Texture
    getViewportQuadVertexArray(): unknown
  }

  export interface CesiumFrameState {
    context: CesiumContext
    frameNumber: number
    commandList: unknown[]
    panoramaCommandList: unknown[]
    afterRender: Array<() => boolean | void>
    creditDisplay: { addCreditToNextFrame(credit: Credit): void }
    passes: { render: boolean; pick: boolean }
    mode: SceneMode
  }

  export namespace RequestScheduler {
    const requestCompletedEvent: Event
    const statistics: {
      readonly numberOfActiveRequests: number
    }
    /** How many requests may wait for the next update, best priority first. */
    let priorityHeapLength: number
    function numberOfActiveRequestsByServer(serverKey: string): number | undefined
    /** Sends what is waiting, as far as the limits allow; Cesium calls it once per frame. */
    function update(): void
  }

  export namespace TaskProcessor {
    const taskCompletedEvent: Event
  }

  /** Reads the geometry of a loaded model. */
  export class ModelReader {
    static forEachPrimitive(
      model: unknown,
      options: object,
      callback: (runtimePrimitive: unknown, primitive: { attributes: Array<{ semantic: string }>; indices?: object }, instances: Array<{ transform: Matrix4 }>) => void
    ): void
    /** As plain numbers, whatever the compression. */
    static readAttributeAsTypedArray(attribute: object): ArrayLike<number>
    static readIndicesAsTypedArray(indices: object): ArrayLike<number>
  }

  export const TextureWrap: {
    readonly CLAMP_TO_EDGE: number
    readonly REPEAT: number
    readonly MIRRORED_REPEAT: number
  }

  export const BufferUsage: {
    readonly STATIC_DRAW: number
    readonly DYNAMIC_DRAW: number
    readonly STREAM_DRAW: number
  }

  export class Buffer {
    /** False keeps the buffer alive when a vertex array using it is destroyed. */
    vertexArrayDestroyable: boolean
    static createIndexBuffer(options: { context: CesiumContext; typedArray: ArrayBufferView; usage: number; indexDatatype: IndexDatatype }): Buffer
    static createVertexBuffer(options: {
      context: CesiumContext
      typedArray?: ArrayBufferView
      sizeInBytes?: number
      usage: number
    }): Buffer
    copyFromArrayView(arrayView: ArrayBufferView, offsetInBytes?: number): void
    isDestroyed(): boolean
    destroy(): void
  }

  export interface VertexArrayAttribute {
    index: number
    vertexBuffer: Buffer
    componentsPerAttribute: number
    componentDatatype: ComponentDatatype
    normalize?: boolean
    offsetInBytes?: number
    strideInBytes?: number
  }

  export class VertexArray {
    constructor(options: { context: CesiumContext; attributes: VertexArrayAttribute[]; indexBuffer?: Buffer })
    isDestroyed(): boolean
    destroy(): void
  }

  export class Sampler {
    constructor(options?: {
      wrapS?: number
      wrapT?: number
      minificationFilter?: TextureMinificationFilter
      magnificationFilter?: TextureMagnificationFilter
      maximumAnisotropy?: number
    })
    static readonly NEAREST: Sampler
  }

  export class Texture {
    constructor(options: {
      context: CesiumContext
      width?: number
      height?: number
      pixelFormat?: PixelFormat
      pixelDatatype?: PixelDatatype
      source?: { arrayBufferView: ArrayBufferView; width: number; height: number } | HTMLCanvasElement | HTMLImageElement | ImageBitmap
      flipY?: boolean
      sampler?: Sampler
    })
    readonly width: number
    readonly height: number
    generateMipmap(hint?: number): void
    copyFrom(options: {
      source: { arrayBufferView: ArrayBufferView; width: number; height: number } | ImageBitmap
      xOffset?: number
      yOffset?: number
      skipColorSpaceConversion?: boolean
    }): void
    isDestroyed(): boolean
    destroy(): void
  }

  export class Framebuffer {
    constructor(options: { context: CesiumContext; colorTextures: Texture[]; destroyAttachments?: boolean })
    isDestroyed(): boolean
    destroy(): void
  }

  export class ShaderSource {
    constructor(options: { sources?: string[]; defines?: string[]; pickColorQualifier?: string; includeBuiltIns?: boolean })
    sources: string[]
    defines: string[]
  }

  export class ShaderProgram {
    static fromCache(options: {
      context: CesiumContext
      vertexShaderSource: string | ShaderSource
      fragmentShaderSource: string | ShaderSource
      attributeLocations?: Record<string, number>
    }): ShaderProgram
    isDestroyed(): boolean
    destroy(): void
  }

  export class RenderState {
    static fromCache(renderState?: Record<string, unknown>): RenderState
  }

  export class DrawCommand {
    constructor(options?: {
      vertexArray?: unknown
      primitiveType?: PrimitiveType
      count?: number
      modelMatrix?: Matrix4
      boundingVolume?: BoundingSphere
      cull?: boolean
      castShadows?: boolean
      receiveShadows?: boolean
      pass?: number
      renderState?: RenderState
      shaderProgram?: ShaderProgram
      uniformMap?: Record<string, () => unknown>
      framebuffer?: Framebuffer
      owner?: unknown
    })
    count: number | undefined
    renderState: RenderState
    framebuffer: Framebuffer | undefined
    shaderProgram: ShaderProgram | undefined
    derivedCommands: Record<string, unknown>
    uniformMap: Record<string, () => unknown>
    execute(context: CesiumContext, passState?: unknown): void
  }

  export const Pass: { readonly ENVIRONMENT: number; readonly COMPUTE: number; readonly OPAQUE: number }

  /** WebGL limits of the current context (filled in when the first context is created). */
  export const ContextLimits: {
    readonly maximumTextureSize: number
    readonly maximumSamples: number
    readonly maximumTextureFilterAnisotropy: number
  }

  // Cesium's "preload flight" tileset pass (Scene.updatePreloadFlightPass), driven by
  // TilePreloader with a predicted camera.
  interface Camera {
    canPreloadFlight(): boolean
    /** Set during `flyTo` animations. */
    readonly _currentFlight?: unknown
  }
  interface Cesium3DTileset {
    /** CPU ray cast against the loaded (selected) tiles; needs WebGL 2 or enablePick. */
    pick(ray: Ray, frameState: CesiumFrameState, result?: Cartesian3): Cartesian3 | undefined
  }
  export class Cesium3DTile {}
  interface Scene {
    /** Extra shadow caster test per cascade (vite/cesium.ts), after Cesium's bounding sphere test. */
    casterVisible?: (cullingVolume: CullingVolume, command: unknown) => boolean
    readonly frameState: CesiumFrameState
    /** What Cesium divides a tile's screen-space error by. */
    readonly pixelRatio: number
    readonly tweens: {
      readonly length: number
      add(options: unknown): unknown
    }
    /** Surface height below the camera (terrain and collidable 3D tiles), as of this frame's start. */
    readonly globeHeight: number | undefined
    preloadFlightCamera: Camera
    preloadFlightCullingVolume: CullingVolume | undefined
  }

  export const ShadowMapShader: {
    createShadowReceiveFragmentShader(
      fs: ShaderSource,
      shadowMap: unknown,
      castShadows: boolean,
      isTerrain: boolean,
      hasTerrainNormal: boolean
    ): ShaderSource
  }
}
