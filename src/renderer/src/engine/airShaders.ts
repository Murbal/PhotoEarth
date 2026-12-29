import { RECEIVER_GLSL } from './shadows/shaders'
import { HAZE_SCALE_HEIGHT } from '../lib/air'

/**
 * Fog and haze over the finished picture. For every pixel it follows the line of sight as far as
 * the depth buffer says, and adds the light the air in between scatters toward the camera.
 *
 * - Fog fills everything below a height, low cloud the space between two, with a billowing top and
 *   gaps where it doesn't cover everything. The part of the ray inside is found analytically (with
 *   Earth curvature) and marched from where the ray enters. Cloud also casts its shadow.
 * - Haze is air that thins out exponentially with height, integrated in closed form over a few
 *   segments of the ray.
 *
 * Sunlight in the fog is cut off by the terrain shadows, so ridges cast theirs across it.
 */
export const AIR_FS = /* glsl */ `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;

// Camera height above the ellipsoid (m), 1 / (2 · Earth radius).
uniform vec2 u_air;
// How much longer steps through broken cloud are: 1, more while the camera moves.
uniform float u_airStride;
uniform vec3 u_airUpEC;
// Top (m above the ellipsoid), extinction inside (1/m; 0: off), depth over which it sets in, billow height.
uniform vec4 u_fog;
// Base of the layer (m above the ellipsoid; far below the ground for fog), noise above which it
// stands (< 0: no gaps), 1 for cloud with an underside, strength of its shadow on the ground.
uniform vec4 u_cloud;
// Extinction at the camera (1/m; 0: off).
uniform float u_haze;
uniform vec3 u_airSky;
// Skylight in the fog: like u_airSky, but at night as bright as the ground is kept.
uniform vec3 u_airFog;
uniform vec3 u_airSun;

uniform sampler2D u_peMask0;
uniform sampler2D u_peMask1;
uniform sampler2D u_peMask2;
uniform vec4 u_peRect0;
uniform vec4 u_peRect1;
uniform vec4 u_peRect2;
uniform vec4 u_peParams;
uniform mat4 u_peEyeToLocal;
uniform vec2 u_peExaggeration;

${RECEIVER_GLSL}

const float SKY_DISTANCE = 1.0e6;
const int FOG_STEPS = 30;
// Broken cloud: the ray may pass through gaps first.
const int CLOUD_STEPS = 128;
const int HAZE_SEGMENTS = 8;

float air_hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float air_noise(vec3 p) {
  vec3 i = floor(p);
  vec3 w = p - i;
  w = w * w * (3.0 - 2.0 * w);
  return mix(
    mix(mix(air_hash(i), air_hash(i + vec3(1, 0, 0)), w.x), mix(air_hash(i + vec3(0, 1, 0)), air_hash(i + vec3(1, 1, 0)), w.x), w.y),
    mix(mix(air_hash(i + vec3(0, 0, 1)), air_hash(i + vec3(1, 0, 1)), w.x), mix(air_hash(i + vec3(0, 1, 1)), air_hash(i + vec3(1, 1, 1)), w.x), w.y),
    w.z
  );
}

// Height of the fog's surface around its mean, -1 to 1, at an Earth-fixed position (m).
float air_billows(vec3 q) {
  float broad = air_noise(q / 1500.0);
  float mid = air_noise(q / 420.0 + 17.0);
  float fine = air_noise(q / 130.0 + 41.0);
  return (broad * 0.5 + mid * 0.33 + fine * 0.17) * 2.0 - 1.0;
}

// Where broken cloud stands, 0 to 1; its quantiles are FIELD_QUANTILES in lib/air.ts.
float air_field(vec3 q) {
  return air_noise(q / 3800.0) * 0.55 + air_noise(q / 1300.0 + 17.0) * 0.3 + air_noise(q / 420.0 + 41.0) * 0.15;
}

// How much cloud there is above or below an Earth-fixed position, 0 (a gap) to 1.
float air_cover(vec3 q) {
  return u_cloud.y < 0.0 ? 1.0 : smoothstep(u_cloud.y, u_cloud.y + 0.07, air_field(q));
}

// Distance at which a ray with slope c has risen, or fallen, by delta (m); < 0: never. a: its curving away from the ground.
float air_rise(float delta, float c, float a) {
  float root = sqrt(c * c + 4.0 * a * delta);
  return c > 0.0 ? 2.0 * delta / (c + root) : (root - c) / (2.0 * a);
}
float air_fall(float delta, float c, float a) {
  float disc = c * c - 4.0 * a * delta;
  return c < 0.0 && disc > 0.0 ? 2.0 * delta / (sqrt(disc) - c) : -1.0;
}

// Height above the ellipsoid after s meters along the ray; c: its slope at the camera.
float air_height(float s, float c) {
  return u_air.x + s * (c + s * (1.0 - c * c) * u_air.y);
}

// More light from around the sun than from elsewhere (1 on average to the side).
float air_glow(float cosSun, float g) {
  return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosSun, 1.5);
}

// Rolls bright light off below white, as film does, so neither the fog nor the glow around the sun burns out.
vec3 air_soften(vec3 light) {
  float peak = max(max(light.r, light.g), light.b);
  if (peak <= 0.68) return light;
  float soft = 0.68 + 0.28 * (1.0 - exp(-(peak - 0.68) / 0.28));
  // Keeps the hue, a little paler the brighter it gets.
  return mix(light * soft / peak, vec3(soft), 0.35 * (1.0 - 0.68 / peak));
}

float air_hazeDepth(float s, float c) {
  float sum = 0.0;
  float a = 0.0;
  float ha = u_air.x;
  for (int i = 1; i <= HAZE_SEGMENTS; i++) {
    float t = float(i) / float(HAZE_SEGMENTS);
    float b = s * t * t;
    float hb = air_height(b, c);
    float dh = (hb - ha) / ${HAZE_SCALE_HEIGHT.toFixed(1)};
    float start = exp(-(ha - u_air.x) / ${HAZE_SCALE_HEIGHT.toFixed(1)});
    // The mean of an exponential over a segment whose height changes evenly.
    sum += (b - a) * start * (abs(dh) < 1.0e-3 ? 1.0 - 0.5 * dh : (1.0 - exp(-dh)) / dh);
    a = b;
    ha = hb;
  }
  return u_haze * sum;
}

// The layer at an eye-space position with height h, s meters along the ray: its density (0 to 1),
// the height of its surface there, how far that rises above the mean (-1 to 1), and how much of that
// detail is left. In a gap: 0, and how far the noise is from where cloud begins.
vec4 air_layer(vec3 p, float h, float s) {
  float detail = 1.0 - smoothstep(12000.0, 60000.0, s);
  float top = u_fog.x;
  float bottom = u_cloud.x;
  float crest = 0.0;
  float cover = 1.0;
  bool aloft = u_cloud.z > 0.5;
  vec3 q = (czm_inverseView * vec4(p, 1.0)).xyz;
  if (u_cloud.y >= 0.0) {
    // air_field, given up as soon as the finer noise can't fill the gap anymore.
    float field = air_noise(q / 3800.0) * 0.55;
    if (field + 0.45 < u_cloud.y) return vec4(0.0, u_cloud.y - field - 0.3, 0.0, 0.0);
    field += air_noise(q / 1300.0 + 17.0) * 0.3;
    if (field + 0.15 < u_cloud.y - 0.05) return vec4(0.0, u_cloud.y - field - 0.1, 0.0, 0.0);
    field += air_noise(q / 420.0 + 41.0) * 0.15;
    if (field < u_cloud.y - 0.05) return vec4(0.0, u_cloud.y - field, 0.0, 0.0);
    // Frayed edges, up close.
    if (s < 10000.0 && field < u_cloud.y + 0.12) field += (air_noise(q / 150.0 + 7.0) - 0.5) * 0.09 * (1.0 - s / 10000.0);
    cover = smoothstep(u_cloud.y, u_cloud.y + 0.07, field);
    if (cover <= 0.0) return vec4(0.0, 0.03, 0.0, 0.0);
    // Thinner toward its edges.
    if (aloft) top = mix(mix(bottom, top, 0.45), top, cover);
  }
  // Cloud shows its sides too.
  bool surface = detail > 0.0 && (aloft || h > top - u_fog.w - u_fog.z * 2.0);
  if (surface) {
    crest = air_billows(q) * detail;
    top += u_fog.w * crest;
  }
  if (aloft) bottom -= crest * u_fog.w * 0.4;
  // Squared: fringes thinner than a step are too faint to show where the steps fall.
  float density = cover * cover * clamp((top - h) / u_fog.z, 0.0, 1.0) * clamp((h - bottom) / u_fog.z + 0.5, 0.0, 1.0);
  if (density > 0.0) return vec4(density, top, crest, surface ? detail : 0.0);
  // Over or under it: as much of a gap as that distance on a flat ray.
  return vec4(0.0, max(0.0, max(h - top, bottom - h)) / 800.0, 0.0, 0.0);
}

vec3 air_applyHaze(vec3 color, float s, float c, float cosSun) {
  if (u_haze <= 0.0) return color;
  float depth = air_hazeDepth(min(s, 6.0e5), c);
  // Blue scatters more: distant ridges lose it, and the air in front of them gains it.
  vec3 through = exp(-depth * vec3(0.86, 1.0, 1.18));
  vec3 light = u_airSky * vec3(0.97, 1.0, 1.04) + u_airSun * (0.24 + 0.15 * air_glow(cosSun, 0.68));
  return color * through + air_soften(light) * (1.0 - through);
}

// Distance along the axis of view to what is drawn at a pixel (m); the sky is SKY_DISTANCE away.
float air_depth(vec2 uv) {
  float z = texture(depthTexture, uv).r;
  if (z >= 1.0) return SKY_DISTANCE;
  #ifdef LOG_DEPTH
    return min(exp2(z * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x, SKY_DISTANCE);
  #else
    return min(-czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw + czm_viewport.xy, z, 1.0)).z, SKY_DISTANCE);
  #endif
}

void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  vec4 corner = czm_inverseProjection * vec4(v_textureCoordinates * 2.0 - 1.0, 0.0, 1.0);
  vec3 dir = corner.xyz / corner.w;
  dir /= -dir.z;
  float stretch = length(dir);
  // Antialiased edges mix in what lies behind them, still without its fog: a dark line around
  // ridges in front of fog. They get the air of the farther surface.
  vec2 px = 1.0 / czm_viewport.zw;
  float s = air_depth(v_textureCoordinates);
  float nearest = SKY_DISTANCE;
  float behind = 0.0;
  for (int i = 0; i < 4; i++) {
    float side = i < 2 ? -1.0 : 1.0;
    float d = air_depth(v_textureCoordinates + (i % 2 == 0 ? vec2(px.x, 0.0) : vec2(0.0, px.y)) * side);
    nearest = min(nearest, d);
    if (d < SKY_DISTANCE) behind = max(behind, d);
  }
  float c = dot(dir, u_airUpEC) / stretch;
  if (s >= SKY_DISTANCE) {
    // Sky below the horizon is a hairline gap between tiles, not a view into the distance.
    if (c < -2.0 * sqrt(max(u_air.x, 0.0) * u_air.y) - 0.002) s = nearest;
  } else if (behind > s * 1.25 + 50.0) s = behind;
  s = min(s * stretch, SKY_DISTANCE);
  dir /= stretch;
  float cosSun = dot(dir, czm_sunDirectionEC);
  // Interleaved gradient noise: hides the steps, and the banding of soft gradients.
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

  vec3 fogLight = vec3(0.0);
  float clear = 1.0;
  float fogDistance = 0.0;
  float upSun = dot(czm_sunDirectionEC, u_airUpEC);

  // The shadow of the cloud between the sun and what is drawn here.
  if (u_fog.y > 0.0 && u_cloud.z > 0.5 && u_cloud.w > 0.0 && s < SKY_DISTANCE && upSun > 0.01) {
    float over = mix(u_cloud.x, u_fog.x, 0.35) - air_height(s, c);
    if (over > 0.0) {
      vec3 ground = dir * s;
      vec3 q = (czm_inverseView * vec4(ground + czm_sunDirectionEC * min(over / upSun, 60000.0), 1.0)).xyz;
      float shadow = air_cover(q) * u_cloud.w * smoothstep(0.01, 0.12, upSun);
      if (shadow > 0.0) color.rgb *= 1.0 - shadow * pe_terrainVisibility(ground);
    }
  }

  if (u_fog.y > 0.0) {
    float ceiling = u_fog.x + u_fog.w;
    float above = u_air.x - ceiling;
    float a = max((1.0 - c * c) * u_air.y, 1.0e-12);
    float disc = c * c - 4.0 * a * above;
    float enter = 0.0;
    float leave = -1.0;
    if (disc > 0.0 && !(above > 0.0 && c >= 0.0)) {
      float root = sqrt(disc);
      if (c < 0.0) {
        enter = max(0.0, 2.0 * above / (root - c));
        leave = (root - c) / (2.0 * a);
      } else {
        leave = -2.0 * above / (c + root);
      }
    }
    // Out through the underside, or in from below it.
    float floorHeight = u_cloud.x - u_fog.w * 0.4;
    if (u_air.x > floorHeight) {
      float down = air_fall(u_air.x - floorHeight, c, a);
      if (down >= 0.0) leave = min(leave, down);
    } else enter = max(enter, air_rise(floorHeight - u_air.x, c, a));
    leave = min(leave, s);
    if (leave > enter) {
      float slope = max(abs(c + 2.0 * a * enter), 0.015);
      // Through the billows, and on until nothing is seen through it anymore.
      bool broken = u_cloud.y >= 0.0;
      float reach = broken ? min(leave - enter, 45000.0) : min(leave - enter, (2.0 * u_fog.w + u_fog.z) / slope + 5.0 / u_fog.y);
      vec3 sideways = (czm_inverseView * vec4(czm_sunDirectionEC - upSun * u_airUpEC, 0.0)).xyz;
      // Sunlight where the fog is seen: a few points from its mean surface down to where it closes,
      // spread in height too, as light scattered in the fog softens the edges of shadows. The
      // points don't depend on the dither, so those edges don't either.
      float surface = enter;
      if (above > -2.0 * u_fog.w) {
        float d = c * c - 4.0 * a * (u_air.x - u_fog.x);
        if (c < 0.0 && d > 0.0) surface = clamp(2.0 * (u_air.x - u_fog.x) / (sqrt(d) - c), enter, leave);
      }
      float lit = 0.0;
      for (int i = 0; i < 5; i++) {
        float k = float(i);
        vec3 p = dir * min(surface + k * 0.6 / u_fog.y, leave) + u_airUpEC * (k - 2.0) * 14.0;
        lit += pe_terrainVisibility(p) * (0.32 - 0.06 * k);
      }
      float before = 0.0;
      float weight = 0.0;
      bool inside = !broken;
      int misses = 0;
      float gap = 1.0;
      float relief = 0.0;
      bool shade = true;
      for (int i = 0; i < CLOUD_STEPS; i++) {
        float ds;
        float at;
        if (!broken) {
          if (i >= FOG_STEPS) break;
          // Shorter steps where the ray enters.
          float t = (float(i) + 1.0) / float(FOG_STEPS);
          float after = reach * t * mix(t, 1.0, 0.35);
          ds = after - before;
          at = enter + before + ds * dither;
          before = after;
        } else {
          if (before >= reach) break;
          float from = enter + before;
          if (!inside) {
            // Long strides through the gaps; where one ends in cloud, back to its edge.
            float stride = min(max(40.0, from * 0.04), 0.2 * (u_fog.x - u_cloud.x + u_fog.w) / max(abs(c), 0.02));
            if (u_cloud.z < 0.5) stride = max(40.0, from * 0.04);
            // Shorter ones near an edge, so thin fringes aren't stepped over.
            stride = u_airStride * min(stride, max(15.0 + from * 0.005, gap * 1300.0));
            float far = min(from + stride, enter + reach);
            vec4 ahead = air_layer(dir * far, air_height(far, c), far);
            if (ahead.x <= 0.0) {
              before = far - enter;
              gap = ahead.y;
              continue;
            }
            float near = from;
            for (int k = 0; k < 4; k++) {
              float half_ = 0.5 * (near + far);
              if (air_layer(dir * half_, air_height(half_, c), half_).x > 0.0) far = half_;
              else near = half_;
            }
            from = near;
            before = near - enter;
            inside = true;
            misses = 0;
            shade = true;
          }
          ds = u_airStride * max(0.6 / u_fog.y, from * 0.004);
          at = from + ds * (0.25 + 0.5 * dither);
          before += ds;
        }
        float h = air_height(at, c);
        vec3 p = dir * at;
        vec4 layer = air_layer(p, h, at);
        float density = u_fog.y * layer.x;
        if (density <= 0.0) {
          if (broken && ++misses > 2) {
            inside = false;
            gap = 0.0;
          }
          continue;
        }
        misses = 0;
        float top = layer.y;
        float crest = layer.z;
        // Rising toward the sun: this side is turned away from it.
        // In broken cloud, found once where the ray enters: it goes on little further than that.
        if (shade) relief = layer.w > 0.0 ? (air_billows((czm_inverseView * vec4(p, 1.0)).xyz + sideways * 90.0) * layer.w - crest) : 0.0;
        shade = !broken;
        // Light gets in from above: brightest at the surface, never dark further down.
        // Thick cloud is gray from below, though.
        float open = mix(u_cloud.z > 0.5 ? 0.3 : 0.62, 1.0, exp(-max(top - h, 0.0) * u_fog.y * (u_cloud.z > 0.5 ? 0.15 : 0.5)));
        float side = clamp(1.0 - relief * 2.4, 0.35, 1.5);
        // Hollows see less of the sky than crests.
        vec3 light = u_airFog * (u_cloud.z > 0.5 ? 0.38 + 0.5 * open + 0.2 * crest * open : 0.68 + 0.2 * open + 0.3 * crest) + u_airSun * lit * open * side * (0.34 + 0.13 * air_glow(cosSun, 0.55));
        float absorbed = clear * (1.0 - exp(-density * ds));
        fogLight += absorbed * light;
        fogDistance += absorbed * at;
        weight += absorbed;
        clear -= absorbed;
        if (clear < (broken ? 0.03 : 0.01)) {
          if (broken) clear = 0.0;
          break;
        }
      }
      if (weight > 0.0) {
        // What's left of the ray, deep inside.
        float rest = broken ? 0.0 : clear * (1.0 - exp(-u_fog.y * max(leave - enter - reach, 0.0)));
        fogLight += rest * fogLight / weight;
        fogDistance = fogDistance / weight;
        weight += rest;
        clear = max(clear - rest, 0.0);
        fogLight = air_soften(fogLight / weight);
      }
    }
  }

  vec3 result = air_applyHaze(color.rgb, s, c, cosSun);
  if (clear < 1.0) result = mix(air_applyHaze(fogLight, fogDistance, c, cosSun), result, clear);
  out_FragColor = vec4(result + (dither - 0.5) / 255.0, color.a);
}
`
