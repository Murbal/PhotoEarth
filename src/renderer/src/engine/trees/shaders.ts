import { RECEIVER_GLSL } from '../shadows/shaders'

/** Nothing is drawn this close to the camera (meters): standing at a tree isn't standing inside it. */
const CLEARANCE = 5

/**
 * Tree and building mesh: one vertex per terrain-grid cell centre, raised by what stands there
 * (texture G: > 0 a tree, < 0 a building, that tall). Empty cells sink a little below the
 * terrain, so a forest's edge reaches down into the ground even where the 3D tiles' ground
 * differs from the terrain model's. Positions are in
 * the grid's local tangent-plane frame (x east, y north, z up), placed by the command's model
 * matrix, the same mapping the receiver shaders invert.
 */
export const TREE_VS = /* glsl */ `
in vec2 a_ij;
uniform highp sampler2D u_treeHeights;
// (minX, minY, cell, n) of the grid in the frame, meters.
uniform vec4 u_treeRect;
uniform float u_treeInvR;
out vec3 v_positionEC;
out vec3 v_normalEC;
out vec2 v_local;
out float v_canopy;
out float v_tree;
out float v_building;
out float v_up;
out float v_height;

const float PE_SINK = 3.0;
// Depth push along the view ray (same pixel, a little farther away): where the 3D tiles model
// the same trees, theirs draw in front and the mesh only fills what they lack.
const float PE_PUSH = 3.0;

float pe_top(ivec2 p) {
  ivec2 q = clamp(p, ivec2(0), ivec2(int(u_treeRect.w) - 1));
  vec2 hc = texelFetch(u_treeHeights, q, 0).rg;
  return hc.g != 0.0 ? hc.r + abs(hc.g) : hc.r - PE_SINK;
}

void main() {
  ivec2 ij = ivec2(a_ij);
  vec2 hc = texelFetch(u_treeHeights, ij, 0).rg;
  float h = hc.g != 0.0 ? hc.r + abs(hc.g) : hc.r - PE_SINK;
  float cell = u_treeRect.z;
  float dx = pe_top(ij + ivec2(1, 0)) - pe_top(ij - ivec2(1, 0));
  float dy = pe_top(ij + ivec2(0, 1)) - pe_top(ij - ivec2(0, 1));
  vec3 n = normalize(vec3(-dx, -dy, 2.0 * cell));
  vec2 xy = u_treeRect.xy + (a_ij + 0.5) * cell;
  vec2 lxy = xy * (1.0 + h * u_treeInvR);
  vec3 local = vec3(lxy, h - 0.5 * dot(lxy, lxy) * u_treeInvR);
  vec4 p = czm_modelView * vec4(local, 1.0);
  v_positionEC = p.xyz;
  v_normalEC = czm_normal * n;
  v_local = xy;
  v_canopy = abs(hc.g);
  v_tree = hc.g > 0.0 ? 1.0 : 0.0;
  v_building = hc.g < 0.0 ? 1.0 : 0.0;
  v_up = n.z;
  v_height = h;
  float d = length(p.xyz);
  p.xyz *= (d + PE_PUSH) / max(d, 1.0);
  gl_Position = czm_projection * p;
}
`

/**
 * Lit like the photorealistic tiles are (their shader dims for night and terrain shadows),
 * with a sun-facing term so the canopy reads as a volume, value noise for crowns, and haze.
 */
export const TREE_FS = /* glsl */ `
uniform sampler2D u_peMask0;
uniform sampler2D u_peMask1;
uniform sampler2D u_peMask2;
uniform vec4 u_peRect0;
uniform vec4 u_peRect1;
uniform vec4 u_peRect2;
uniform vec4 u_peParams;
uniform mat4 u_peEyeToLocal;
uniform vec2 u_peExaggeration;
uniform float u_treeDaylight;
uniform vec3 u_treeShadowTint;
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec2 v_local;
in float v_canopy;
in float v_tree;
in float v_building;
in float v_up;
in float v_height;

${RECEIVER_GLSL}

float pe_hash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

// Smooth noise in the volume, so the sides of a stand look like its top.
float pe_noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  vec2 e = vec2(0.0, 1.0);
  vec4 low = vec4(pe_hash(i), pe_hash(i + e.yxx), pe_hash(i + e.xyx), pe_hash(i + e.yyx));
  vec4 high = vec4(pe_hash(i + e.xxy), pe_hash(i + e.yxy), pe_hash(i + e.xyy), pe_hash(i + e.yyy));
  vec4 v = mix(low, high, u.z);
  return mix(mix(v.x, v.y, u.x), mix(v.z, v.w, u.x), u.y);
}

void main() {
  if (dot(v_positionEC, v_positionEC) < ${(CLEARANCE * CLEARANCE).toFixed(1)}) discard;
  vec3 n = normalize(v_normalEC);
  if (!gl_FrontFacing) n = -n;
  float lambert = max(dot(n, czm_lightDirectionEC), 0.0);
  float vis = pe_terrainVisibility(v_positionEC);
  // Crowns: a few metres across near the viewer, fading to an even tone with distance.
  float dist = length(v_positionEC);
  float detail = 1.0 - smoothstep(300.0, 2500.0, dist);
  vec3 at = vec3(v_local, v_height);
  float crown = mix(0.5, smoothstep(0.25, 0.75, 0.4 * pe_noise(at / 4.5) + 0.35 * pe_noise(at / 1.6) + 0.25 * pe_noise(at / 0.5)), detail);
  // Matched to the photogrammetry's foliage: dark, slightly blue greens.
  vec3 albedo = mix(vec3(0.08, 0.13, 0.09), vec3(0.35, 0.44, 0.30), crown);
  // Taller stands read a little darker (conifers, deep shade between crowns).
  albedo *= mix(1.05, 0.85, smoothstep(10.0, 35.0, v_canopy));
  // Buildings: plaster walls, darker roofs (by how much the surface faces up).
  float building = v_building / max(v_tree + v_building, 1.0e-3);
  vec3 roof = vec3(0.34, 0.30, 0.28);
  vec3 wall = vec3(0.70, 0.68, 0.64);
  albedo = mix(albedo, mix(wall, roof, smoothstep(0.55, 0.85, v_up)), building);
  float sun = vis * (0.45 + 0.55 * lambert);
  // The tiles' photo is dimmed before gamma correction, these colors come after it.
  vec3 lit = mix(pow(u_treeShadowTint, vec3(1.0 / 2.2)) * 0.75, vec3(1.15), sun);
  vec3 night = pow(vec3(0.09, 0.11, 0.17) * 3.0, vec3(1.0 / 2.2));
  vec3 color = albedo * mix(night, lit, u_treeDaylight);
  float haze = (1.0 - exp(-dist / 30000.0)) * 0.7;
  color = mix(color, vec3(0.60, 0.68, 0.78) * mix(0.08, 1.0, u_treeDaylight), haze);
  out_FragColor = vec4(color, 1.0);
}
`
