// WebGL2 GLSL shaders for the 3D night sky renderer (Milky Way sky dome, Hipparcos vector
// starfield & live planets, geodesic constellation lines, and terrain-occluded GPU sky labels).

export const MILKY_WAY_VS = /* glsl */ `
in vec4 position;
in vec2 textureCoordinates;

out vec2 v_ndc;

void main() {
  v_ndc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

export const MILKY_WAY_FS = /* glsl */ `
uniform sampler2D u_milkyWay;
uniform mat3 u_fixedToGal;
uniform vec3 u_cameraUp;
uniform float u_alpha;
uniform float u_brightness;
uniform float u_hasTexture;

in vec2 v_ndc;

void main() {
  if (u_alpha <= 0.001) {
    out_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // z_ndc = 0.0 stays finite and forward for both finite and infinite perspective frustums.
  vec4 eyePos = czm_inverseProjection * vec4(v_ndc, 0.0, 1.0);
  vec3 dirEye = normalize(eyePos.xyz / eyePos.w);
  vec3 dirWc = normalize(czm_inverseViewRotation * dirEye);
  vec3 gal = normalize(u_fixedToGal * dirWc);

  float galLon = atan(gal.y, gal.x);
  float galLat = asin(clamp(gal.z, -1.0, 1.0));
  float texU = 0.5 - galLon * 0.15915494309189535;
  float texV = 0.5 + galLat * 0.3183098861837907;

  vec3 mwColor = vec3(0.0);
  if (u_hasTexture > 0.5) {
    // Seam-free equirectangular derivatives across the l = +/-180 deg wrap edge, with a gentle
    // mip softening so diffuse Milky Way clouds stay silky while vector catalog stars stay crisp.
    float wrapU = fract(texU + 0.5);
    float dux1 = dFdx(texU);
    float duy1 = dFdy(texU);
    float dux2 = dFdx(wrapU);
    float duy2 = dFdy(wrapU);
    float dux = abs(dux1) < abs(dux2) ? dux1 : dux2;
    float duy = abs(duy1) < abs(duy2) ? duy1 : duy2;
    vec2 gradX = vec2(dux, dFdx(texV)) * 1.35;
    vec2 gradY = vec2(duy, dFdy(texV)) * 1.35;
    vec3 raw = textureGrad(u_milkyWay, vec2(texU, texV), gradX, gradY).rgb;
    // Remove the dark-sky JPEG noise floor (~15/255), suppress pole pinch at |b| > 75 deg,
    // and apply a soft highlight shoulder so the Galactic Core never clips flat white.
    vec3 clean = max(raw - vec3(0.06), vec3(0.0)) * (1.0 / 0.94);
    float poleFade = smoothstep(0.985, 0.90, abs(gal.z));
    vec3 lifted = pow(clean, vec3(1.55)) * (1.85 * u_brightness * poleFade);
    mwColor = lifted / (vec3(1.0) + lifted * 0.45);
  }

  // Deep natural night-sky base with subtle atmospheric horizon extinction.
  float altSin = dot(dirWc, u_cameraUp);
  float horizonExt = mix(0.45, 1.0, smoothstep(-0.04, 0.10, altSin));
  vec3 skyBase = vec3(0.008, 0.013, 0.026) * mix(0.7, 1.0, smoothstep(-0.05, 0.25, altSin));
  vec3 finalRgb = (skyBase + mwColor * horizonExt) * u_alpha;

  out_FragColor = vec4(finalRgb, 1.0);
}
`

export const STARS_VS = /* glsl */ `
in vec3 a_dirEqj;
in vec4 a_colorMag;

uniform mat3 u_eqjToFixed;
uniform vec3 u_cameraUp;
uniform float u_alpha;
uniform float u_brightness;

out vec3 v_color;
out float v_intensity;

void main() {
  vec3 dirWc = u_eqjToFixed * a_dirEqj;
  vec3 eye = czm_viewRotation * (dirWc * (czm_entireFrustum.y * 0.5));
  if (eye.z >= 0.0 || u_alpha <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_color = vec3(0.0);
    v_intensity = 0.0;
    return;
  }

  gl_Position = czm_projection * vec4(eye, 1.0);

  float vmag = a_colorMag.w;
  float normBright = clamp((6.2 - vmag) / 7.2, 0.0, 1.5);
  float brightScale = mix(0.88, 1.2, clamp((u_brightness - 0.5) / 2.0, 0.0, 1.0));
  float pxSize = (1.8 + pow(normBright, 1.85) * 9.5) * czm_pixelRatio * brightScale;
  gl_PointSize = clamp(pxSize, 1.4 * czm_pixelRatio, 20.0 * czm_pixelRatio);

  float altSin = dot(dirWc, u_cameraUp);
  float horizonExt = mix(0.45, 1.0, smoothstep(-0.03, 0.12, altSin));
  float flux = (0.18 + 1.65 * pow(normBright, 2.05)) * u_brightness * u_alpha * horizonExt;

  v_color = a_colorMag.rgb;
  v_intensity = flux;
}
`

export const STARS_FS = /* glsl */ `
in vec3 v_color;
in float v_intensity;

void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;

  float core = exp(-r2 * 10.5);
  float halo = 0.34 * exp(-r2 * 2.5);
  float glow = (core + halo) * v_intensity;
  vec3 rgb = mix(v_color, vec3(1.0), clamp(core * 0.85, 0.0, 1.0));

  out_FragColor = vec4(rgb, clamp(glow, 0.0, 1.0));
}
`

export const LINES_VS = /* glsl */ `
in vec3 a_dirEqj;
in vec4 a_colorAlpha;

uniform mat3 u_eqjToFixed;
uniform vec3 u_cameraUp;
uniform float u_alpha;

out vec4 v_color;

void main() {
  vec3 dirWc = u_eqjToFixed * a_dirEqj;
  vec3 eye = czm_viewRotation * (dirWc * (czm_entireFrustum.y * 0.5));
  gl_Position = czm_projection * vec4(eye, 1.0);

  float altSin = dot(dirWc, u_cameraUp);
  float horizonFade = smoothstep(-0.06, 0.02, altSin);
  v_color = vec4(a_colorAlpha.rgb, a_colorAlpha.a * u_alpha * horizonFade);
}
`

export const LINES_FS = /* glsl */ `
in vec4 v_color;

void main() {
  if (v_color.a <= 0.002) discard;
  out_FragColor = v_color;
}
`

export const LABELS_VS = /* glsl */ `
in vec2 a_ndc;
in vec2 a_uv;
in float a_alpha;

uniform float u_alpha;

out vec2 v_uv;
out float v_alpha;

void main() {
  gl_Position = vec4(a_ndc, 0.0, 1.0);
  v_uv = a_uv;
  v_alpha = a_alpha * u_alpha;
}
`

export const LABELS_FS = /* glsl */ `
uniform sampler2D u_atlas;

in vec2 v_uv;
in float v_alpha;

void main() {
  vec4 tex = texture(u_atlas, v_uv);
  float alphaVal = tex.a * v_alpha;
  if (alphaVal <= 0.005) discard;
  out_FragColor = vec4(tex.rgb, alphaVal);
}
`
