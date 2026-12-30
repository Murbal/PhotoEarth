/** What vite/cesium.ts's early depth patch reads from Cesium's context. */
export interface EarlyDepthContext {
  _gl: Pick<WebGL2RenderingContext, 'getExtension'>
  earlyDepth?: { DEPTH_CLAMP: number; clamping: boolean }
}

/**
 * Lets the GPU skip 3D tile pixels that are hidden behind nearer ones, where the graphics
 * driver supports it. The picture stays the same.
 */
export function enableEarlyDepth(context: EarlyDepthContext): void {
  const clamp = context._gl.getExtension('EXT_depth_clamp') as { DEPTH_CLAMP_EXT: number } | null
  if (!clamp || !context._gl.getExtension('EXT_conservative_depth')) return
  context.earlyDepth = { DEPTH_CLAMP: clamp.DEPTH_CLAMP_EXT, clamping: false }
}
