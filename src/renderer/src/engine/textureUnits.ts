/** The WebGL context with the texture each unit holds, as vite/cesium.ts's sampler patch reads it. */
export type TrackedContext = Pick<WebGL2RenderingContext, 'activeTexture' | 'bindTexture' | 'deleteTexture' | 'TEXTURE0'> & {
  boundTextures?: Array<WebGLTexture | null | undefined>
}

/**
 * Records which texture each unit holds, so Cesium's sampler uniforms can skip binding one that
 * is already there. It sees every call on the context, whoever makes it.
 */
export function trackTextureUnits(gl: TrackedContext): void {
  if (gl.boundTextures) return
  const bound: Array<WebGLTexture | null | undefined> = (gl.boundTextures = [])
  const { activeTexture, bindTexture, deleteTexture } = gl
  let unit = 0
  gl.activeTexture = (texture) => {
    unit = texture - gl.TEXTURE0
    activeTexture.call(gl, texture)
  }
  gl.bindTexture = (target, texture) => {
    bound[unit] = texture
    bindTexture.call(gl, target, texture)
  }
  gl.deleteTexture = (texture) => {
    // Deleting a texture unbinds it.
    for (let i = 0; i < bound.length; i++) if (bound[i] === texture) bound[i] = undefined
    deleteTexture.call(gl, texture)
  }
}
