/**
 * Build-time changes to CesiumJS for frame rate. Cesium is bundled from its ES module sources,
 * which (unlike Cesium's own release build) still contain the debug-only argument checks, and
 * a few of its hot paths stall the GPU or do redundant work for how PhotoEarth uses it.
 *
 * Each patch names the exact source it replaces; the build fails if Cesium changes underneath
 * it, rather than silently shipping without it.
 */

/** `//>>includeStart('debug', pragmas.debug)` … `//>>includeEnd('debug')`, as Cesium's build strips them. */
const DEBUG_BLOCK = /\/\/>>includeStart\('debug', pragmas\.debug\);?[\s\S]*?\/\/>>includeEnd\('debug'\);?/g

const CESIUM_SOURCE = /\/node_modules\/@cesium\/(core|engine|widgets)\/Source\//

export interface Patch {
  /** Path suffix of the Cesium source file. */
  file: string
  find: string
  replace: string
}

export const CESIUM_PATCHES: readonly Patch[] = [
  // In some views the camera's axes flicker by a rounding error (~1e-15) every frame. Cesium's
  // tolerance is as small, so it never raised moveEnd: the view stayed in its coarser moving
  // detail, kept rendering, and never got its place names. 1e-12 is still only micrometers.
  {
    file: '/Scene/View.js',
    find: 'if (!cameraEqual(camera, cameraClone, CesiumMath.EPSILON15)) {',
    replace: 'if (!cameraEqual(camera, cameraClone, CesiumMath.EPSILON12)) {'
  },
  // CPU picking (camera collision, surface height, ray casts) on WebGL 2 reads the vertex and
  // index buffers back from the GPU on every pick, which stalls until the GPU has finished all
  // queued work: a full pipeline flush per pick, every frame the camera moves. With
  // `enablePick`, keep the CPU copies on WebGL 2 too (Cesium only does so on WebGL 1).
  {
    file: '/Scene/GltfLoader.js',
    find: 'isPositionAttribute && loader._enablePick && !frameState.context.webgl2;',
    replace: 'isPositionAttribute && loader._enablePick;'
  },
  {
    file: '/Scene/GltfLoader.js',
    find: '(loader._loadIndicesForWireframe || loader._enablePick) &&\n    !frameState.context.webgl2;',
    replace: 'loader._enablePick ||\n    (loader._loadIndicesForWireframe && !frameState.context.webgl2);'
  },
  // Ray–mesh picking transformed all three vertices of every triangle into world space. Move
  // the ray into the instance's model space once instead (same parametric distance: the map is
  // affine), and test the stored vertices directly.
  {
    file: '/Scene/Model/pickModel.js',
    find: `      const indicesLength = indices.length;
      for (let i = 0; i < indicesLength; i += 3) {`,
    replace: `      const indicesLength = indices.length;
      if (verticalExaggeration === 1.0) {
        for (const instance of instances) {
          const m = instance.transform;
          const inverse = Matrix4.inverse(m, scratchPickInverse);
          Matrix4.multiplyByPoint(inverse, ray.origin, scratchLocalRay.origin);
          Matrix4.multiplyByPointAsVector(inverse, ray.direction, scratchLocalRay.direction);
          // A mirroring transform flips the winding that back-face culling relies on.
          const det =
            m[0] * (m[5] * m[10] - m[6] * m[9]) -
            m[4] * (m[1] * m[10] - m[2] * m[9]) +
            m[8] * (m[1] * m[6] - m[2] * m[5]);
          const a = det < 0 ? scratchV2 : scratchV1;
          const b = det < 0 ? scratchV1 : scratchV2;
          const cull = model.backFaceCulling ?? true;
          for (let i = 0; i < indicesLength; i += 3) {
            readPosition(vertices, indices[i], numPosComponents, scratchV0);
            readPosition(vertices, indices[i + 1], numPosComponents, a);
            readPosition(vertices, indices[i + 2], numPosComponents, b);
            const t = IntersectionTests.rayTriangleParametric(scratchLocalRay, scratchV0, scratchV1, scratchV2, cull);
            if (defined(t) && t < minT && t >= 0.0) {
              minT = t;
            }
          }
        }
        return;
      }
      for (let i = 0; i < indicesLength; i += 3) {`
  },
  {
    file: '/Scene/Model/pickModel.js',
    find: 'const scratchBoundingSphere = new BoundingSphere();',
    replace: 'const scratchBoundingSphere = new BoundingSphere();\nconst scratchPickInverse = new Matrix4();\nconst scratchLocalRay = new Ray();'
  },
  // In-flight tile requests are cancelled as soon as one frame passes without a traversal
  // touching the tile. PhotoEarth runs the predicted-pose preload pass only every few frames
  // (a full extra traversal each time), so give requests a few frames' grace.
  {
    file: '/Scene/Cesium3DTileset.js',
    find: 'const outOfView = frameState.frameNumber - tile._touchedFrame >= 1;',
    replace: 'const outOfView = frameState.frameNumber - tile._touchedFrame >= 8;'
  },
  // Every pass of every frame snapshotted the tileset statistics, including a copy of the
  // per-texture reference counts (thousands of entries with Google's tiles). The snapshots are
  // only read for debug display; the counts are only changed on the tileset's own statistics.
  {
    file: '/Scene/Cesium3DTilesetStatistics.js',
    find: `  result.texturesReferenceCounterById = {
    ...statistics.texturesReferenceCounterById,
  };`,
    replace: '  result.texturesReferenceCounterById = statistics.texturesReferenceCounterById;'
  },
  // Shadow casters: with a low sun every cascade's light volume reaches far toward the sun,
  // so every visible tile (hundreds, many kilometres away) was drawn into all four cascades.
  // With `shadowMap.casterMargin` set (meters), a command casts into a cascade only when it
  // is within reach of that cascade's receivers: its far distance (×1.4 for the frustum
  // corners) plus the margin, i.e. the longest shadow worth drawing. PhotoEarth sets it only
  // when heightmap terrain shadows cover the distance, so nothing visible is lost.
  {
    file: '/Scene/Scene.js',
    find: `  const { shadowMapCullingVolume, isPointLight, passes } = shadowMap;
  const numberOfPasses = passes.length;
`,
    replace: `  const { shadowMapCullingVolume, isPointLight, passes } = shadowMap;
  const numberOfPasses = passes.length;
  const casterMargin = shadowMap.casterMargin;
  const cullCasters = !isPointLight && typeof casterMargin === "number";
  const casterFrom = scene.camera.positionWC;
  const cascadeFar = shadowMap._cascadeSplits[1];
  const casterReach = [cascadeFar.x, cascadeFar.y, cascadeFar.z, cascadeFar.w].map(
    (far) => far * 1.4 + casterMargin,
  );
  const casterReachAll =
    numberOfPasses === 1
      ? shadowMap.maximumDistance * 1.4 + casterMargin
      : casterReach[numberOfPasses - 1];
`
  },
  {
    file: '/Scene/Scene.js',
    find: `      !scene.isVisible(shadowMapCullingVolume, command)
    ) {
      continue;
    }
`,
    replace: `      !scene.isVisible(shadowMapCullingVolume, command)
    ) {
      continue;
    }

    let casterDistance = 0;
    if (cullCasters && defined(command.boundingVolume)) {
      const bv = command.boundingVolume;
      casterDistance = Cartesian3.distance(casterFrom, bv.center) - bv.radius;
      if (casterDistance > casterReachAll) {
        continue;
      }
    }
`
  },
  {
    file: '/Scene/Scene.js',
    find: `      for (let j = numberOfPasses - 1; j >= 0; --j) {
        const cascadeVolume = passes[j].cullingVolume;`,
    replace: `      for (let j = numberOfPasses - 1; j >= 0; --j) {
        if (cullCasters && casterDistance > casterReach[j]) {
          // Smaller cascades reach even less far.
          break;
        }
        const cascadeVolume = passes[j].cullingVolume;`
  },
  // Every visited tile recomputed parent × own transform every frame; Google's tiles carry no
  // transform of their own, so the product is the parent's.
  {
    file: '/Scene/Cesium3DTile.js',
    find: `  const computedTransform = Matrix4.multiplyTransformation(
    parentTransform,
    this.transform,
    scratchTransform,
  );`,
    replace: `  const computedTransform = Matrix4.equals(this.transform, Matrix4.IDENTITY)
    ? parentTransform
    : Matrix4.multiplyTransformation(
        parentTransform,
        this.transform,
        scratchTransform,
      );`
  },
  // Tile content (glTF parsing, model set-up) was created on the main thread the moment each
  // response arrived, so a burst of arrivals landed in one gap between frames. With
  // `tileset.contentGate` (a function of the tile returning a promise), creation waits for its
  // turn; while the camera moves, PhotoEarth hands out only as many as fit into the frame.
  {
    file: '/Scene/Cesium3DTile.js',
    find: `  try {
    const content = await makeContent(tile, arrayBuffer);`,
    replace: `  if (typeof tileset.contentGate === "function") {
    await tileset.contentGate(tile);
    if (tile.isDestroyed()) {
      --tileset.statistics.numberOfPendingRequests;
      return;
    }
  }

  try {
    const content = await makeContent(tile, arrayBuffer);`
  },
  // The preload-flight pass traverses every tileset with the full level of detail. With
  // `scene.preloadFlightScreenSpaceErrorFactor`, it uses a coarser one (memory-adjusted error
  // scaled for the pass, restored after): far fewer tiles to visit, and the coarse tiles are
  // what a moving view shows anyway (TilesetManager.setMoving). A flight's destination is seen
  // at rest: with `scene.preloadFlightAtRest` the pass uses `tileset.restingScreenSpaceError`
  // and no distance-based reduction, not the coarser detail of the camera in motion.
  {
    file: '/Scene/Scene.js',
    find: `  preloadFlightTilesetPassState.camera = scene.preloadFlightCamera;
  preloadFlightTilesetPassState.cullingVolume =
    scene.preloadFlightCullingVolume;

  const primitives = scene.primitives;
  primitives.updateForPass(frameState, preloadFlightTilesetPassState);`,
    replace: `  preloadFlightTilesetPassState.camera = scene.preloadFlightCamera;
  preloadFlightTilesetPassState.cullingVolume =
    scene.preloadFlightCullingVolume;

  const primitives = scene.primitives;
  const sseFactor = scene.preloadFlightScreenSpaceErrorFactor ?? 1;
  const atRest = scene.preloadFlightAtRest === true;
  const scaled = [];
  if (sseFactor !== 1 || atRest) {
    for (let i = 0; i < primitives.length; ++i) {
      const p = primitives.get(i);
      if (defined(p) && p.isCesium3DTileset) {
        scaled.push(
          p,
          p._memoryAdjustedScreenSpaceError,
          p._dynamicScreenSpaceErrorComputedDensity,
        );
        if (atRest && defined(p.restingScreenSpaceError)) {
          // In proportion, which keeps what Cesium added to fit the memory limit.
          p._memoryAdjustedScreenSpaceError *=
            p.restingScreenSpaceError / p.maximumScreenSpaceError;
          p._dynamicScreenSpaceErrorComputedDensity = 0;
        } else {
          p._memoryAdjustedScreenSpaceError *= sseFactor;
        }
      }
    }
  }
  primitives.updateForPass(frameState, preloadFlightTilesetPassState);
  for (let i = 0; i < scaled.length; i += 3) {
    scaled[i]._memoryAdjustedScreenSpaceError = scaled[i + 1];
    scaled[i]._dynamicScreenSpaceErrorComputedDensity = scaled[i + 2];
  }`
  },
  // A tile is replaced by its children only once all of them are loaded, also those outside the
  // view: about every sixth request was for a tile that isn't drawn, and the picture waited for
  // it. With `tileset.waitForOffScreenTiles` false, only the children in view count (the others
  // still load, after everything in view: TileRequests). While it is true, a tile that was
  // already replaced stays so; if a missing child comes into view, its parent is drawn again.
  // Children that a ridge hides (`peHidden`, FastTiles) count as outside the view.
  {
    file: '/Scene/Cesium3DTilesetBaseTraversal.js',
    find: `  const checkRefines = replace && tile.hasRenderableContent;
  let refines = true;
`,
    replace: `  const checkRefines = replace && tile.hasRenderableContent;
  const waitForAll = tileset.waitForOffScreenTiles !== false && !tile._refines;
  let refines = true;
`
  },
  {
    file: '/Scene/Cesium3DTilesetBaseTraversal.js',
    find: `        childRefines = executeEmptyTraversal(child, frameState);
      } else {
        childRefines = child.contentAvailable;
      }
      refines = refines && childRefines;`,
    replace: `        childRefines = executeEmptyTraversal(child, frameState, waitForAll);
      } else {
        childRefines = child.contentAvailable;
      }
      refines =
        refines &&
        (childRefines || (!waitForAll && (!child.isVisible || child.peHidden)));`
  },
  {
    file: '/Scene/Cesium3DTilesetBaseTraversal.js',
    find: 'function executeEmptyTraversal(root, frameState) {',
    replace: 'function executeEmptyTraversal(root, frameState, waitForAll) {'
  },
  {
    file: '/Scene/Cesium3DTilesetBaseTraversal.js',
    find: `    const childrenLength = children.length;

    // Only traverse`,
    replace: `    const childrenLength = children.length;
    updateTile(tile, frameState);

    // Only traverse`
  },
  {
    file: '/Scene/Cesium3DTilesetBaseTraversal.js',
    find: `    if (blocksRefinement && !tile.contentAvailable) {
      allDescendantsLoaded = false;
    }

    updateTile(tile, frameState);
    if`,
    replace: `    if (
      blocksRefinement &&
      !tile.contentAvailable &&
      (waitForAll || (tile.isVisible && !tile.peHidden))
    ) {
      allDescendantsLoaded = false;
    }

    if`
  },
  // Cesium sends requests once per frame, so a free slot stays empty until the next one.
  // TileRequests uses this to fill it as soon as an answer arrives.
  {
    file: '/Scene/Cesium3DTileset.js',
    find: `function sortTilesByPriority(a, b) {`,
    replace: `Cesium3DTileset.prototype.requestTile = function (tile) {
  requestContent(this, tile);
};

function sortTilesByPriority(a, b) {`
  },
  // A shader program whose last user (a tile) unloads was destroyed at the end of the frame,
  // and the next tile needing it compiled it again: a synchronous link of 60–120 ms (ANGLE /
  // D3D11) in the middle of camera motion. Keep released programs compiled (Cesium revives
  // them from this list on reuse) unless the cache grows past a cap.
  {
    file: '/Renderer/ShaderCache.js',
    find: `ShaderCache.prototype.destroyReleasedShaderPrograms = function () {
  const shadersToRelease = this._shadersToRelease;

  for (const keyword in shadersToRelease) {
    if (shadersToRelease.hasOwnProperty(keyword)) {
      const cachedShader = shadersToRelease[keyword];
      destroyShader(this, cachedShader);
      --this._numberOfShaders;
    }
  }

  this._shadersToRelease = {};
};`,
    replace: `ShaderCache.prototype.destroyReleasedShaderPrograms = function () {
  const shadersToRelease = this._shadersToRelease;
  let excess = this._numberOfShaders - 256;
  if (excess <= 0) {
    return;
  }
  // Oldest releases first (keys keep insertion order).
  for (const keyword of Object.keys(shadersToRelease)) {
    if (excess-- <= 0) {
      break;
    }
    destroyShader(this, shadersToRelease[keyword]);
    --this._numberOfShaders;
    delete shadersToRelease[keyword];
  }
};`
  },
  // In request-render mode, every animation tick that doesn't render runs a full tileset
  // traversal to check whether deferred tile requests can go out now. With a 144 Hz display
  // that kept a CPU core busy while idle, and during camera motion it runs on every tick
  // between input events. Check at most four times a second.
  {
    file: '/Scene/Scene.js',
    find: `    if (!shouldRender) {
      tryAndCatchError(this, updateRequestRenderModeDeferCheckPass);
    }`,
    replace: `    if (!shouldRender) {
      const deferCheckNow = performance.now();
      if (!(deferCheckNow - (this._deferCheckAt ?? -Infinity) < 250)) {
        this._deferCheckAt = deferCheckNow;
        tryAndCatchError(this, updateRequestRenderModeDeferCheckPass);
      }
    }`
  },
  // Google's tileset is a box around the Earth's center, which Cesium's distance-based level of
  // detail (dynamicScreenSpaceError) takes for a small model standing on the Earth's axis: "up"
  // is the north pole and the camera "height" its distance from the equator plane, so the
  // reduction is random and mostly off. `tileset.distanceLodDensity(camera)` may supply the
  // density instead (TilesetManager does while the camera moves).
  {
    file: '/Scene/Cesium3DTileset.js',
    find: `  const camera = frameState.camera;
  const root = tileset._root;
  const tileBoundingVolume = root.contentBoundingVolume;
`,
    replace: `  const camera = frameState.camera;
  const root = tileset._root;
  const tileBoundingVolume = root.contentBoundingVolume;
  if (typeof tileset.distanceLodDensity === "function") {
    const density = tileset.distanceLodDensity(camera);
    if (defined(density)) {
      tileset._dynamicScreenSpaceErrorComputedDensity = density;
      return;
    }
  }
`
  },
  // A tile casts into a cascade when its bounding sphere touches it: for the near cascades
  // (tens of meters wide) that was several times too many. `scene.casterVisible` may rule a
  // command out more tightly (FastTiles tests the tile's oriented box).
  {
    file: '/Scene/Scene.js',
    find: `        if (scene.isVisible(cascadeVolume, command)) {
          passes[j].commandList.push(command);
          wasVisible = true;`,
    replace: `        if (scene.isVisible(cascadeVolume, command)) {
          if (
            typeof scene.casterVisible !== "function" ||
            scene.casterVisible(cascadeVolume, command)
          ) {
            passes[j].commandList.push(command);
          }
          wasVisible = true;`
  },
  // Uniforms. Every draw evaluated and compared all of its program's uniforms (62 for a tile),
  // though between two tiles only the model matrices and the tile's own texture differ. Now a
  // draw re-evaluates only what can have changed since the program's previous draw:
  // - automatic uniforms that don't depend on the model: once per `_epoch`, which moves on when
  //   the frame, camera, frustum or pass changes;
  // - uniform functions with a `sharedKey` (their value doesn't depend on the command): once
  //   per epoch and key. The tileset's shader and the shadow map tag theirs;
  // - everything else, and automatic textures (some are swapped mid-frame): every draw.
  {
    file: '/Renderer/UniformState.js',
    find: `UniformState.prototype.updateCamera = function (camera) {`,
    replace: `UniformState.prototype.updateCamera = function (camera) {
  this._epoch = (this._epoch ?? 0) + 1;`
  },
  {
    file: '/Renderer/UniformState.js',
    find: `UniformState.prototype.updateFrustum = function (frustum) {`,
    replace: `UniformState.prototype.updateFrustum = function (frustum) {
  this._epoch = (this._epoch ?? 0) + 1;`
  },
  {
    file: '/Renderer/UniformState.js',
    find: `UniformState.prototype.updatePass = function (pass) {
  this._pass = pass;`,
    replace: `UniformState.prototype.updatePass = function (pass) {
  if (this._pass !== pass) {
    this._epoch = (this._epoch ?? 0) + 1;
  }
  this._pass = pass;`
  },
  {
    file: '/Renderer/ShaderProgram.js',
    find: `ShaderProgram.prototype._setUniforms = function (
  uniformMap,
  uniformState,
  validate,
) {
  let len;
  let i;
`,
    replace: `const perDrawUniform = /model|normal|viewport|encodedCameraPositionMC/i;
const sharedSignatures = new Map();

// The program's uniforms that must be looked at on every draw.
function createDrawPlan(program) {
  return {
    uniforms: program._uniforms,
    epoch: undefined,
    signature: undefined,
    automatic: program._automaticUniforms.filter(
      (au) =>
        perDrawUniform.test(au.uniform.name) ||
        defined(au.uniform.textureUnitIndex) ||
        Array.isArray(au.uniform.value),
    ),
    samplers: program._uniforms.filter(
      (u) => defined(u.textureUnitIndex) || typeof u._setSampler === "function",
    ),
  };
}

// Which of a uniform map's functions the program needs per draw, and which are shared.
function createMapPlan(program, uniformMap) {
  const own = [];
  let signature = "";
  for (const mu of program._manualUniforms) {
    const key = uniformMap[mu.name].sharedKey;
    if (defined(key)) {
      signature += key + ";";
    } else {
      own.push(mu);
    }
  }
  if (!sharedSignatures.has(signature)) {
    sharedSignatures.set(signature, signature);
  }
  return {
    uniforms: program._uniforms,
    own: own,
    signature: sharedSignatures.get(signature),
  };
}

const mapPlans = new WeakMap();

ShaderProgram.prototype._setUniforms = function (
  uniformMap,
  uniformState,
  validate,
) {
  let len;
  let i;

  let plan = this._drawPlan;
  if (!defined(plan) || plan.uniforms !== this._uniforms) {
    plan = this._drawPlan = createDrawPlan(this);
  }
  let mapPlan;
  if (defined(uniformMap)) {
    mapPlan = mapPlans.get(uniformMap);
    if (!defined(mapPlan) || mapPlan.uniforms !== this._uniforms) {
      mapPlan = createMapPlan(this, uniformMap);
      mapPlans.set(uniformMap, mapPlan);
    }
  }
  const signature = defined(mapPlan) ? mapPlan.signature : undefined;
  if (
    !validate &&
    defined(uniformState._epoch) &&
    plan.epoch === uniformState._epoch &&
    plan.signature === signature
  ) {
    if (defined(mapPlan)) {
      const own = mapPlan.own;
      for (i = 0; i < own.length; ++i) {
        const mu = own[i];
        mu.value = uniformMap[mu.name]();
        if (!defined(mu.textureUnitIndex)) {
          mu.set();
        }
      }
    }
    const automatic = plan.automatic;
    for (i = 0; i < automatic.length; ++i) {
      const au = automatic[i];
      au.uniform.value = au.automaticUniform.getValue(uniformState);
      if (!defined(au.uniform.textureUnitIndex)) {
        au.uniform.set();
      }
    }
    // Other programs may have used the texture units since.
    const samplers = plan.samplers;
    for (i = 0; i < samplers.length; ++i) {
      samplers[i].set();
    }
    return;
  }
  plan.epoch = uniformState._epoch;
  plan.signature = signature;
`
  },
  // Re-binding the texture a unit already holds, up to ten times per tile. `gl.boundTextures`
  // is kept by the engine's trackTextureUnits (textureUnits.ts); without it nothing changes.
  {
    file: '/Renderer/createUniform.js',
    find: `    const gl = this._gl;
    gl.activeTexture(gl.TEXTURE0 + this.textureUnitIndex);

    const v = this.value;
    gl.bindTexture(v._target, v._texture);`,
    replace: `    const gl = this._gl;
    const v = this.value;
    const bound = gl.boundTextures;
    if (defined(bound) && bound[this.textureUnitIndex] === v._texture) {
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + this.textureUnitIndex);
    gl.bindTexture(v._target, v._texture);`
  },
  // The shadow map's receive uniforms are new functions for every command but read the same
  // shadow map: mark them as shared (see the uniforms patch).
  {
    file: '/Scene/ShadowMap.js',
    find: `  return combine(uniforms, mapUniforms, false);
}`,
    replace: `  shadowMap._sharedId ??= ++shadowMapCount;
  const prefix = "shadow" + shadowMap._sharedId + (isTerrain ? "t:" : "p:");
  for (const name of Object.keys(mapUniforms)) {
    if (typeof mapUniforms[name] === "function") {
      mapUniforms[name].sharedKey = prefix + name;
    }
  }

  return combine(uniforms, mapUniforms, false);
}
let shadowMapCount = 0;`
  },
  // Early depth test for the 3D tiles. Writing the logarithmic depth in the fragment shader
  // turns the GPU's early depth test off, so terrain hidden behind a nearer ridge was fully
  // shaded. With `context.earlyDepth` (EarlyDepth.ts), tiles are rasterized at a depth that is
  // never beyond the one they write: the tangent, at the tile's distance, to the logarithmic
  // depth as a function of 1/w. That function is convex, so the tangent stays below it, and it
  // is linear in 1/w, so it interpolates exactly. `depth_greater` lets the GPU reject on it.
  {
    file: '/Scene/DerivedCommand.js',
    find: 'import ShaderSource from "../Renderer/ShaderSource.js";',
    replace: 'import ShaderSource from "../Renderer/ShaderSource.js";\nimport Pass from "../Renderer/Pass.js";'
  },
  {
    file: '/Scene/DerivedCommand.js',
    find: 'function getLogDepthShaderProgram(context, shaderProgram) {',
    replace: 'function getLogDepthShaderProgram(context, shaderProgram, earlyDepth) {'
  },
  {
    file: '/Scene/DerivedCommand.js',
    find: `  fs.defines.push("LOG_DEPTH");

  let writesLogDepth = false;
  let sources = vs.sources;`,
    replace: `  fs.defines.push("LOG_DEPTH");
  if (earlyDepth) {
    vs.defines.push("EARLY_DEPTH");
    fs.defines.push("EARLY_DEPTH");
    fs.sources.unshift("#extension GL_EXT_conservative_depth : require\\n");
  }

  let writesLogDepth = false;
  let sources = vs.sources;`
  },
  {
    file: '/Scene/DerivedCommand.js',
    find: `    result.command.shaderProgram = getLogDepthShaderProgram(
      context,
      command.shaderProgram,
    );`,
    replace: `    result.command.shaderProgram = getLogDepthShaderProgram(
      context,
      command.shaderProgram,
      defined(context.earlyDepth) &&
        command.pass === Pass.CESIUM_3D_TILE &&
        !command.renderState?.polygonOffset?.enabled,
    );`
  },
  {
    file: '/Shaders/Builtin/Functions/writeLogDepth.js',
    find: 'in float v_depthFromNearPlusOne;\\n\\\n',
    replace: `in float v_depthFromNearPlusOne;\\n\\
#ifdef EARLY_DEPTH\\n\\
layout(depth_greater) out highp float gl_FragDepth;\\n\\
#endif\\n\\
`
  },
  {
    file: '/Shaders/Builtin/Functions/vertexLogDepth.js',
    find: `    gl_Position = czm_updatePositionDepth(gl_Position);\\n\\
`,
    replace: `    gl_Position = czm_updatePositionDepth(gl_Position);\\n\\
#ifdef EARLY_DEPTH\\n\\
    float near = czm_currentFrustum.x;\\n\\
    float perLog = 1.4426950408889634 * czm_oneOverLog2FarDepthFromNearPlusOne;\\n\\
    // Not so close to the near plane that the curve (convex from 2 near on) dips below the tangent.\\n\\
    float at = max(-czm_modelView[3].z, near * (2.0 + 2.0 / perLog));\\n\\
    float atDepth = at - near + 1.0;\\n\\
    float limit = perLog * (log(atDepth) + at / atDepth) - 1e-6;\\n\\
    gl_Position.z = 2.0 * (limit * gl_Position.w - perLog * at * at / atDepth) - gl_Position.w;\\n\\
#endif\\n\\
`
  },
  // That depth goes below 0 in front of the tile's distance: clamp it instead of clipping there.
  {
    file: '/Renderer/Context.js',
    find: `  shaderProgram._bind();

  context._maxFrameTextureUnitIndex`,
    replace: `  shaderProgram._bind();
  const earlyDepth = context.earlyDepth;
  if (defined(earlyDepth)) {
    const clamp = (shaderProgram._earlyDepth ??=
      shaderProgram._fragmentShaderText.includes("#define EARLY_DEPTH"));
    if (clamp !== earlyDepth.clamping) {
      earlyDepth.clamping = clamp;
      if (clamp) {
        context._gl.enable(earlyDepth.DEPTH_CLAMP);
      } else {
        context._gl.disable(earlyDepth.DEPTH_CLAMP);
      }
    }
  }

  context._maxFrameTextureUnitIndex`
  },
  // Google's nested tileset files hold hundreds of tiles each, all created in one go, and most
  // of that time (20 ms and more per file) went into parsing and combining every tile's URL.
  // Most of those tiles are never requested: derive the URL when it is first read.
  {
    file: '/Scene/Cesium3DTile.js',
    find: `      contentResource = baseResource.getDerivedResource({
        url: contentHeaderUri,
      });
      serverKey = RequestScheduler.getServerKey(
        contentResource.getUrlComponent(),
      );`,
    replace: `      contentUri = contentHeaderUri;`
  },
  {
    file: '/Scene/Cesium3DTile.js',
    find: `  let contentResource;
  let serverKey;

  baseResource = Resource.createIfNeeded(baseResource);`,
    replace: `  let contentResource;
  let contentUri;

  // This would copy the parent's resource for every tile.
  if (!(baseResource instanceof Resource)) {
    baseResource = Resource.createIfNeeded(baseResource);
  }`
  },
  {
    file: '/Scene/Cesium3DTile.js',
    find: `  this._contentResource = contentResource;
`,
    replace: `  this._contentUri = contentUri;
  this._contentBase = defined(contentUri) ? baseResource : undefined;
  this._contentResource = contentResource;
`
  },
  {
    file: '/Scene/Cesium3DTile.js',
    find: `  this._serverKey = serverKey;
`,
    replace: `  this._contentServerKey = undefined;
`
  },
  {
    file: '/Scene/Cesium3DTile.js',
    find: `Object.defineProperties(Cesium3DTile.prototype, {
`,
    replace: `Object.defineProperties(Cesium3DTile.prototype, {
  _contentResource: {
    get: function () {
      if (defined(this._contentBase)) {
        this._contentDerived = this._contentBase.getDerivedResource({
          url: this._contentUri,
        });
        this._contentBase = undefined;
      }
      return this._contentDerived;
    },
    set: function (value) {
      if (defined(value)) {
        this._contentBase = undefined;
      }
      this._contentDerived = value;
    },
  },
  _serverKey: {
    get: function () {
      if (!defined(this._contentServerKey) && defined(this._contentUri)) {
        this._contentServerKey = RequestScheduler.getServerKey(
          this._contentResource.getUrlComponent(),
        );
      }
      return this._contentServerKey;
    },
  },
`
  }
]

export interface CesiumTransformPlugin {
  name: string
  transform: (code: string, id: string) => { code: string; map: null } | null
}

/**
 * Strips Cesium's debug checks and applies CESIUM_PATCHES. Works as a Vite plugin (production build)
 * and as a Rolldown plugin for the dev server's dependency pre-bundling.
 */
export function cesiumOptimizations(): CesiumTransformPlugin {
  return {
    name: 'photoearth:cesium-optimizations',
    transform(code, id) {
      const path = id.split('?')[0].replace(/\\/g, '/')
      if (!CESIUM_SOURCE.test(path)) return null
      let out = code.replace(DEBUG_BLOCK, '')
      for (const patch of CESIUM_PATCHES) {
        if (!path.endsWith(patch.file)) continue
        if (!out.includes(patch.find)) {
          throw new Error(`photoearth:cesium-optimizations: Cesium changed, patch no longer applies to ${patch.file}:\n${patch.find}`)
        }
        out = out.replace(patch.find, () => patch.replace)
      }
      return out === code ? null : { code: out, map: null }
    }
  }
}
