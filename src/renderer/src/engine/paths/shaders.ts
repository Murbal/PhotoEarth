import { ROUTE_COLORS } from '@shared/routes'

/**
 * Paths as strips along the ground: as wide as the real thing up close, and a constant width on
 * screen from afar. Drawn twice, for the parts in front of everything drawn so far and for those
 * behind something (PATH_HIDDEN), which show more faintly. Imported routes (PATH_ROUTE) are wider,
 * and their mark is a color.
 */
export const PATH_VS = /* glsl */ `
in vec3 a_position;
in vec3 a_direction;
// (side, how much wider at a bend, mark: 1 for a track, 0 for a footpath)
in vec3 a_side;
// (pixels per radian, device pixels per CSS pixel, brightness)
uniform vec3 u_path;
// What the lines are centred on in the frame, and how far around it they reach (meters).
uniform vec3 u_pathArea;
out vec3 v_positionEC;
out float v_side;
// Half widths of the line and its casing as shares of the strip, and of the line in CSS pixels.
out vec3 v_widths;
out float v_kind;
out float v_fade;

void main() {
  vec4 p = czm_modelView * vec4(a_position, 1.0);
  v_positionEC = p.xyz;
  v_side = a_side.x;
  v_kind = a_side.z;
  v_fade = 1.0 - smoothstep(0.85, 1.0, distance(a_position.xy, u_pathArea.xy) / u_pathArea.z);
  // A little toward the camera, so the ground it lies on doesn't cover it: more from afar, where
  // the points are farther apart and the ground rises above the line between them.
  p.xyz *= 1.0 - clamp(3.0 / max(length(p.xyz), 1.0), 0.001, 0.05);

#ifdef PATH_ROUTE
  float realHalf = 1.1;
  float leastPx = 2.1 * u_path.y;
#else
  float realHalf = mix(0.55, 1.1, a_side.z);
  float leastPx = mix(1.15, 1.35, a_side.z) * u_path.y;
#endif
  float padPx = 2.2 * u_path.y;
  vec3 across = (czm_modelView * vec4(normalize(vec3(-a_direction.y, a_direction.x, 0.0) + vec3(1.0e-6)), 0.0)).xyz * a_side.y;
  float corePx = leastPx;
  if (-p.z > 0.5) {
    // Pixels a meter along the path and across it take on screen here.
    vec3 along = (czm_modelView * vec4(a_direction, 0.0)).xyz;
    float perMeter = u_path.x / -p.z;
    vec2 view = p.xy / -p.z;
    vec2 alongPx = (along.xy + view * along.z) * perMeter;
    vec2 acrossPx = (across.xy + view * across.z) * perMeter;
    float len = length(alongPx);
    vec2 normal = len > 1.0e-4 ? vec2(-alongPx.y, alongPx.x) / len : vec2(1.0, 0.0);
    // Where the path climbs more steeply than the line of sight, its strip is seen from below. Its
    // sides keep their order on screen: swapped from one point to the next, they would pinch the line.
    float facing = dot(normal, acrossPx);
    float halfPx = abs(facing) * realHalf;
    if (halfPx > leastPx) {
      corePx = halfPx;
      p.xyz += across * sign(facing) * realHalf * a_side.x * (corePx + padPx) / corePx;
      gl_Position = czm_projection * p;
    } else {
      gl_Position = czm_projection * p;
      gl_Position.xy += normal * a_side.x * (corePx + padPx) * 2.0 / czm_viewport.zw * gl_Position.w;
    }
  } else {
    corePx = 1000.0;
    p.xyz += across * realHalf * a_side.x;
    gl_Position = czm_projection * p;
  }
  v_widths = vec3(corePx / (corePx + padPx), (corePx + 1.2 * u_path.y) / (corePx + padPx), corePx / u_path.y);
}
`

export const PATH_FS = /* glsl */ `
uniform vec3 u_path;
#ifdef PATH_ROUTE
uniform vec3 u_routeColors[${ROUTE_COLORS.length}];
#endif
in vec3 v_positionEC;
in float v_side;
in vec3 v_widths;
in float v_kind;
in float v_fade;

void main() {
  float r = abs(v_side);
  float blur = fwidth(v_side) * 0.75;
  float line = 1.0 - smoothstep(v_widths.x - blur, v_widths.x + blur, r);
  float outline = (1.0 - smoothstep(v_widths.y - blur, v_widths.y + blur, r)) * 0.5;
  // Seen from close by, where it would cover the ground, only its edges stay solid.
  float close = smoothstep(4.0, 14.0, v_widths.z);
  float inside = 1.0 - smoothstep(v_widths.x * 0.86 - blur, v_widths.x * 0.86 + blur, r);
  line *= 1.0 - close * mix(0.35, 0.85, inside);
  outline *= 1.0 - close;
  float alpha = max(line, outline) * v_fade;
#ifdef PATH_HIDDEN
  // The globe depth texture holds the 3D tiles (or the terrain) alone, without our trees. What
  // lies a little behind them is under a modeled tree; farther behind, it is behind a hill.
  float depth = czm_unpackDepth(texture(czm_globeDepthTexture, gl_FragCoord.xy / czm_viewport.zw));
  if (depth > 0.0 && depth < 1.0) {
    vec4 surface = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth);
    float behind = length(v_positionEC) - length(surface.xyz / surface.w);
    alpha *= 1.0 - smoothstep(30.0, 80.0, behind);
  }
  alpha *= 0.8;
#endif
  if (alpha < 0.004) discard;
#ifdef PATH_ROUTE
  vec3 color = u_routeColors[int(v_kind + 0.5)];
#else
  vec3 color = mix(vec3(1.0, 0.72, 0.22), vec3(0.96, 0.93, 0.84), v_kind);
#endif
  out_FragColor = vec4(color * u_path.z * line / max(max(line, outline), 1.0e-4), alpha);
}
`
