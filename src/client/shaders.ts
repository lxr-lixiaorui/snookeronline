import { Effect } from '@babylonjs/core';

/**
 * Registers clean-room GLSL shaders matching PCOL Snooker's exact visual pipeline:
 * 1) pcolBall: Glossy dielectric balls with box-parallax room cubemap, iconic overhead
 *    strip canopy specular reflection (like pcol-poster.jpg), dynamic inter-ball bounce
 *    color hints, ground contact AO, Fresnel Schlick, exponential tone mapping.
 * 2) pcolCarpet: Woven snooker baize with cotangent-frame chaotic micro-normal, base/overlay,
 *    and RGB-packed lightmap (R=spec mask, G=AO, B=GI bounce), exponential tone mapping.
 * 3) planebatch: Dynamic ground-plane UI batch shader (shadows, gunsight, respot rings)
 *    clipped cleanly by the table play-area mask.
 * 4) powerview: 3D world-space cue power bar shader.
 */
let registered = false;

export function registerPcolShaders(): void {
  if (registered) return;
  registered = true;

  // ── 1. pcolBall (Dynamic glossy snooker ball shader) ──
  Effect.ShadersStore['pcolBallVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec3 normal;
    uniform mat4 world;
    uniform mat4 viewProjection;
    varying vec3 vPositionW;
    varying vec3 vNormalW;
    void main(void) {
      vec4 wp = world * vec4(position, 1.0);
      vPositionW = wp.xyz;
      vNormalW = normalize(mat3(world) * normal);
      gl_Position = viewProjection * wp;
    }
  `;

  Effect.ShadersStore['pcolBallFragmentShader'] = /* glsl */ `
    precision highp float;
    varying vec3 vPositionW;
    varying vec3 vNormalW;
    uniform vec3 vEyePosition;
    uniform vec3 vDiffuseColor;
    uniform float vRoughness;
    uniform samplerCube envSampler;
    uniform vec3 vBallCenter;
    uniform float vBallRadius;
    uniform vec3 vTableCenter;
    uniform float vBedY;
    uniform int vNeighborCount;
    uniform vec3 vNeighborPos[6];
    uniform vec3 vNeighborCol[6];

    vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
      return F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(1.0 - cosTheta, 5.0);
    }

    vec3 toGamma(vec3 c) {
      return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
    }

    void main(void) {
      vec3 N = normalize(vNormalW);
      vec3 V = normalize(vEyePosition - vPositionW);
      float NdotV = clamp(dot(N, V), 0.0, 1.0);
      vec3 R = reflect(-V, N);

      // Box-parallax-corrected reflection ray inside club room around table
      vec3 aabbMin = vec3(-2.4, 0.88, -1.5);
      vec3 aabbMax = vec3( 2.4, 1.88,  1.5);
      vec3 safeR = R + vec3(0.0001);
      vec3 t1 = (aabbMax - vPositionW) / safeR;
      vec3 t2 = (aabbMin - vPositionW) / safeR;
      vec3 tmax = max(t1, t2);
      float dist = min(min(tmax.x, tmax.y), tmax.z);
      vec3 hitP = vPositionW + R * max(0.0, dist);
      vec3 envDir = normalize(hitP - vec3(0.0, 1.25, 0.0));

      vec3 envCol = pow(textureCube(envSampler, envDir).rgb, vec3(2.2));

      // Crisp analytic overhead dual-tube canopy reflection (signature Aramith Pro-Cup look!)
      float canopySpec = 0.0;
      if (R.y > 0.04) {
        float tCanopy = (1.80 - vPositionW.y) / R.y;
        vec3 cp = vPositionW + R * tCanopy;
        float dx = max(0.0, abs(cp.x) - 1.10);
        // Subtle twin fluorescent tube dark seam down the center
        float dz = max(0.0, abs(cp.z) - 0.18);
        float dRect = sqrt(dx * dx + dz * dz);
        float outerBar = smoothstep(0.055, 0.008, dRect);
        float midSeam = smoothstep(0.006, 0.036, abs(cp.z));
        canopySpec = outerBar * (0.72 + 0.28 * midSeam) * 3.8;
        canopySpec += smoothstep(0.28, 0.03, dRect) * 0.22;
      }

      // Secondary warm club sconce catchlights (gives rich curved sparkle on rear/side of cue ball!)
      vec3 sconceSpec = vec3(0.0);
      vec3 keyCatch = normalize(vec3(0.8, 1.35, -0.5) - vPositionW);
      vec3 fillCatch = normalize(vec3(-1.2, 1.45, 0.8) - vPositionW);
      sconceSpec += vec3(1.0, 0.84, 0.56) * pow(max(dot(R, keyCatch), 0.0), 42.0) * 1.15;
      sconceSpec += vec3(0.95, 0.86, 0.72) * pow(max(dot(R, fillCatch), 0.0), 36.0) * 0.65;

      // Secondary subtle inter-ball reflection orbs + close contact AO
      vec3 interBallSpec = vec3(0.0);
      float neighborAO = 1.0;
      for (int i = 0; i < 6; i++) {
        if (i >= vNeighborCount) break;
        vec3 toB = vNeighborPos[i] - vPositionW;
        float dB = length(toB);
        if (dB < 0.001) continue;
        vec3 dirB = toB / dB;
        neighborAO *= mix(0.48, 1.0, smoothstep(0.0, vBallRadius * 2.5, dB - vBallRadius));
        float align = dot(R, dirB);
        float angR = atan(vBallRadius, dB);
        float cosLim = cos(angR * 1.18);
        if (align > cosLim - 0.07) {
          float spot = smoothstep(cosLim - 0.05, cosLim + 0.012, align);
          interBallSpec += vNeighborCol[i] * spot * (1.85 / (1.0 + dB * 2.2));
        }
      }

      // Rich phenolic resin hemispherical irradiance (dramatic dark lower half + crisp emerald bounce!)
      float up = N.y * 0.5 + 0.5;
      float tableDist = length(vBallCenter.xz * vec2(0.55, 0.95));
      float overheadPool = mix(0.42, 1.0, exp(-tableDist * tableDist * 0.45));
      vec3 greenBounce = vec3(0.012, 0.16, 0.036);
      vec3 warmTop = vec3(0.96, 0.86, 0.74) * overheadPool;
      vec3 irradiance = mix(greenBounce, warmTop, pow(up, 0.88));

      // Tight overhead directional soft key term
      vec3 L = normalize(vec3(0.0, 2.3, 0.0) - vPositionW);
      float NdotL = max(dot(N, L), 0.0);
      irradiance += vec3(0.72, 0.66, 0.58) * NdotL * 0.45 * overheadPool;

      // Ground contact AO near the baize felt (deepens ball seating!)
      float hAboveBed = max(0.0, vPositionW.y - vBedY);
      float groundAO = mix(0.18, 1.0, smoothstep(0.0, vBallRadius * 1.35, hAboveBed));
      float ao = groundAO * neighborAO;

      // High-gloss Aramith clearcoat Fresnel (damped cleanly near felt contact so no bright bottom crescent appears!)
      vec3 F0 = vec3(0.055);
      vec3 F = fresnelSchlickRoughness(NdotV, F0, vRoughness);
      float lowerMask = smoothstep(-0.18, 0.24, N.y);
      vec3 refl = (envCol * 0.82 + vec3(1.0, 0.96, 0.90) * canopySpec + sconceSpec + interBallSpec) * (F * 1.2 * lowerMask + 0.018 * lowerMask);

      // Slight core saturation lift for jewel-like phenolic colors (reds, yellow, blue, pink, black!)
      vec3 diffuse = vDiffuseColor * irradiance * (vec3(1.0) - F) * ao;
      vec3 color = diffuse + refl * mix(0.22, 1.0, groundAO);

      // Rich filmic exponential tone mapping
      const float cal = 1.72;
      color = vec3(1.0) - exp2(-cal * color);
      gl_FragColor = vec4(toGamma(color), 1.0);
    }
  `;

  // ── 2. pcolCarpet (Snooker felt baize with cotangent-frame micro-normal) ──
  Effect.ShadersStore['pcolCarpetVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec3 normal;
    attribute vec2 uv;
    uniform mat4 world;
    uniform mat4 viewProjection;
    varying vec3 vPositionW;
    varying vec3 vNormalW;
    varying vec2 vUV;
    void main(void) {
      vec4 wp = world * vec4(position, 1.0);
      vPositionW = wp.xyz;
      vNormalW = normalize(mat3(world) * normal);
      vUV = uv;
      gl_Position = viewProjection * wp;
    }
  `;

  Effect.ShadersStore['pcolCarpetFragmentShader'] = /* glsl */ `
    precision highp float;
    #extension GL_OES_standard_derivatives : enable
    varying vec3 vPositionW;
    varying vec3 vNormalW;
    varying vec2 vUV;
    uniform vec3 vEyePosition;
    uniform vec3 vDiffuseColor;
    uniform vec3 vReflectivityColor;
    uniform sampler2D chaoticSampler;
    uniform sampler2D diffuseBaseSampler;
    uniform sampler2D diffuseOverlaySampler;
    uniform sampler2D lightmapSampler;
    uniform vec2 vChaoticScale;
    uniform float vChaoticLevel;
    uniform vec2 vBaseScale;
    uniform float vBaseLevel;

    mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
      vec3 dp1 = dFdx(p);
      vec3 dp2 = dFdy(p);
      vec2 duv1 = dFdx(uv);
      vec2 duv2 = dFdy(uv);
      vec3 dp2perp = cross(dp2, N);
      vec3 dp1perp = cross(N, dp1);
      vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
      vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
      float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-6);
      return mat3(T * invmax, B * invmax, N);
    }

    vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
    vec3 toGamma(vec3 c)  { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }

    void main(void) {
      vec3 V = normalize(vEyePosition - vPositionW);
      vec3 baseN = normalize(vNormalW);
      vec2 uvN = vUV * vChaoticScale;
      vec3 nMap = texture2D(chaoticSampler, uvN).rgb * 2.0 - 1.0;
      mat3 TBN = cotangentFrame(baseN, vPositionW, uvN);
      vec3 N = normalize(TBN * mix(vec3(0.0, 0.0, 1.0), nMap, vChaoticLevel));

      vec3 albedo = vDiffuseColor;
      vec4 ov = texture2D(diffuseOverlaySampler, vUV);
      albedo = mix(albedo, toLinear(ov.rgb), ov.a * 0.92);

      // Tight overhead tournament canopy illumination (rich light pool falloff toward rails & corners!)
      vec3 lightPos = vec3(0.0, 2.15, 0.0);
      vec3 L = normalize(lightPos - vPositionW);
      float dist = length(lightPos - vPositionW);
      float atten = 5.6 / (dist * dist * 0.92 + 0.65);
      float NdotL = max(dot(N, L), 0.0);
      // Pronounced directional worsted-wool velvet sheen at low chin-on-cue grazing angles!
      float NdotV = clamp(dot(N, V), 0.0, 1.0);
      float sheen = pow(1.0 - NdotV, 2.8) * 0.34;
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 16.0) * 0.075;

      // Subtle low warm ambient + dramatic overhead canopy focus
      vec3 diffuseBase = vec3(0.18, 0.21, 0.17) + vec3(1.0, 0.96, 0.87) * (NdotL * atten + sheen * (0.45 + 0.55 * atten));
      vec3 baseTex = toLinear(texture2D(diffuseBaseSampler, vUV * vBaseScale).rgb);
      diffuseBase *= mix(vec3(1.0), baseTex, vBaseLevel);

      vec3 lm = texture2D(lightmapSampler, vUV).rgb;
      diffuseBase += lm.b * 0.75;
      diffuseBase *= lm.g;

      vec3 specBase = vReflectivityColor * spec * atten * baseTex * 2.4 * lm.g * (1.0 - lm.r);
      vec3 finalDiffuse = max(diffuseBase * albedo * (1.0 - max(vReflectivityColor.r, vReflectivityColor.g)), 0.0);
      vec3 color = finalDiffuse + specBase;

      const float cal = 1.68;
      color = vec3(1.0) - exp2(-cal * color);
      gl_FragColor = vec4(toGamma(color), 1.0);
    }
  `;

  // ── 3. planebatch (Shadows, Gunsight, Respot icons clipped by tableMask) ──
  Effect.ShadersStore['planebatchVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec2 uv;
    attribute float alpha;
    attribute vec3 color;
    uniform mat4 world;
    uniform mat4 viewProjection;
    uniform vec4 border; // cx, cz, w, h
    varying vec2 vUV;
    varying vec2 vMaskUV;
    varying float vAlpha;
    varying vec3 vColor;
    void main(void) {
      vec4 wp = world * vec4(position, 1.0);
      vUV = uv;
      vAlpha = alpha;
      vColor = color;
      vMaskUV = vec2(
        (wp.x - border.x) / border.z + 0.5,
        (wp.z - border.y) / border.w + 0.5
      );
      gl_Position = viewProjection * wp;
    }
  `;

  Effect.ShadersStore['planebatchFragmentShader'] = /* glsl */ `
    precision highp float;
    varying vec2 vUV;
    varying vec2 vMaskUV;
    varying float vAlpha;
    varying vec3 vColor;
    uniform sampler2D sourceSampler;
    uniform sampler2D maskSampler;
    void main(void) {
      vec4 tex = texture2D(sourceSampler, vUV);
      float mask = texture2D(maskSampler, vMaskUV).r;
      float a = tex.a * vAlpha * mask;
      if (a <= 0.004) discard;
      gl_FragColor = vec4(tex.rgb * vColor, a);
    }
  `;

  // ── 4. powerview (Sleek glass-capsule 3D world-space power gauge) ──
  Effect.ShadersStore['powerviewVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec2 uv;
    uniform mat4 world;
    uniform mat4 viewProjection;
    varying vec2 vUV;
    varying float vX;
    void main(void) {
      vUV = uv;
      vX = position.x;
      gl_Position = viewProjection * world * vec4(position, 1.0);
    }
  `;

  Effect.ShadersStore['powerviewFragmentShader'] = /* glsl */ `
    precision highp float;
    varying vec2 vUV;
    varying float vX;
    uniform float alpha;
    uniform float power; // [0..1]
    void main(void) {
      // Pill / capsule SDF in local UV [0..1] x [0..1]
      vec2 p = vec2((vUV.x - 0.5) * 2.0, (vUV.y - 0.5) * 2.0);
      float r = 0.72;
      float boxX = max(0.0, abs(p.x) - (1.0 - r * 0.08));
      float d = length(vec2(boxX * 14.0, p.y)) - r;
      float edge = smoothstep(0.28, -0.05, d);
      if (edge <= 0.004) discard;

      // Dark translucent glass track + hairline rim
      float rim = smoothstep(0.18, 0.02, abs(d));
      vec3 trackCol = mix(vec3(0.05, 0.06, 0.08), vec3(0.42, 0.46, 0.50), rim * 0.65);

      // Subtle 25% / 50% / 75% divider ticks
      float tick = smoothstep(0.012, 0.003, abs(vUV.x - 0.25))
                 + smoothstep(0.012, 0.003, abs(vUV.x - 0.50))
                 + smoothstep(0.012, 0.003, abs(vUV.x - 0.75));
      trackCol += vec3(0.22, 0.24, 0.26) * clamp(tick, 0.0, 1.0);

      // Smooth championship fill ramp: ice-cyan -> emerald -> amber -> crimson
      float fillMask = smoothstep(power + 0.012, power - 0.012, vUV.x);
      vec3 cLow = vec3(0.22, 0.78, 1.0);
      vec3 cMid = vec3(0.96, 0.76, 0.22);
      vec3 cHi  = vec3(1.0, 0.28, 0.16);
      vec3 fillCol = mix(cLow, cMid, smoothstep(0.18, 0.62, vUV.x));
      fillCol = mix(fillCol, cHi, smoothstep(0.62, 0.96, vUV.x));

      // Subtle glossy highlight along top edge + glowing meniscus at active tip
      float sheen = smoothstep(0.6, -0.1, p.y) * 0.28;
      float meniscus = exp(-pow((vUV.x - power) * 32.0, 2.0)) * step(0.02, power);
      fillCol += vec3(sheen) + vec3(0.9, 0.95, 1.0) * meniscus * 0.65;

      vec3 col = mix(trackCol, fillCol, fillMask * step(0.005, power));
      float trackAlpha = mix(0.54, 0.94, fillMask * step(0.005, power));
      float a = edge * alpha * trackAlpha;
      if (a <= 0.004) discard;
      gl_FragColor = vec4(col, a);
    }
  `;

  // ── 5. gsLine (Laser-silk anti-aliased aiming guide line w/ shadow border & soft fade) ──
  Effect.ShadersStore['gsLineVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec2 uv;
    uniform mat4 world;
    uniform mat4 viewProjection;
    varying vec2 vUV;
    void main(void) {
      vUV = uv;
      gl_Position = viewProjection * world * vec4(position, 1.0);
    }
  `;

  Effect.ShadersStore['gsLineFragmentShader'] = /* glsl */ `
    precision highp float;
    varying vec2 vUV;
    uniform vec3 uColor;
    uniform float uAlpha;
    uniform float uDashFreq;   // 0 = solid beam, >0 = refined dashes along length
    uniform float uFadeStart;  // 0..1 where tail fade begins
    uniform float uCoreWidth;  // ~0.12..0.22
    void main(void) {
      // Cross-axis distance from center (0 at center, 1 at quad edge)
      float d = abs(vUV.y - 0.5) * 2.0;

      // Razor-sharp core + silky feathered halo + subtle dark under-border for bright baulk-line legibility
      float core = smoothstep(uCoreWidth + 0.09, uCoreWidth * 0.35, d);
      float glow = exp(-d * d * 7.5) * 0.38;
      float shadowRim = smoothstep(uCoreWidth + 0.42, uCoreWidth + 0.14, d) * (1.0 - core);

      // Soft start taper & crisp tail taper (keeps impact end confident & legible!)
      float head = smoothstep(0.0, 0.035, vUV.x);
      float tail = smoothstep(1.0, uFadeStart, vUV.x);
      float alongFade = head * pow(tail, 0.9);

      // Optional crisp dashed pattern for deflection / object-ball lines
      float dash = 1.0;
      if (uDashFreq > 0.01) {
        float phase = fract(vUV.x * uDashFreq);
        dash = smoothstep(0.0, 0.06, phase) * smoothstep(0.76, 0.62, phase);
      }

      float brightAlpha = (core * 0.96 + glow) * dash * alongFade * uAlpha;
      float darkAlpha = shadowRim * 0.32 * dash * alongFade * uAlpha;
      float outA = max(brightAlpha, darkAlpha);
      if (outA <= 0.004) discard;

      // Blend subtle dark edge shadow behind luminous center silk core
      vec3 col = mix(vec3(0.02, 0.06, 0.03), uColor + vec3(0.18) * core, clamp(brightAlpha / max(outA, 0.001), 0.0, 1.0));
      gl_FragColor = vec4(col, outA);
    }
  `;

  // ── 6. gsRing (Anti-aliased frosted ghost ball & segmented optical target reticle) ──
  Effect.ShadersStore['gsRingVertexShader'] = /* glsl */ `
    precision highp float;
    attribute vec3 position;
    attribute vec2 uv;
    uniform mat4 world;
    uniform mat4 viewProjection;
    varying vec2 vUV;
    void main(void) {
      vUV = uv;
      gl_Position = viewProjection * world * vec4(position, 1.0);
    }
  `;

  Effect.ShadersStore['gsRingFragmentShader'] = /* glsl */ `
    precision highp float;
    varying vec2 vUV;
    uniform vec3 uColor;
    uniform float uAlpha;
    uniform float uMode; // 0 = frosted ghost ball, 1 = segmented optical target reticle
    void main(void) {
      vec2 p = (vUV - 0.5) * 2.0; // [-1..1] across quad
      float d = length(p);
      float ang = atan(p.y, p.x);

      float ringR = mix(0.78, 0.85, uMode);
      float distR = abs(d - ringR);
      float stroke = smoothstep(0.092, 0.022, distR);
      float glow = exp(-distR * distR * 150.0) * 0.48;
      float darkRim = smoothstep(0.16, 0.075, distR) * (1.0 - stroke) * 0.34;

      if (uMode < 0.5) {
        // Ghost ball: crisp full thin circle + delicate frosted fill + pinpoint center crosshair dot
        float fill = smoothstep(ringR, ringR - 0.03, d) * 0.095;
        float dotC = smoothstep(0.10, 0.035, d) * 0.88;
        float brightA = (stroke * 0.94 + glow + fill + dotC) * uAlpha;
        float outA = max(brightA, darkRim * uAlpha);
        if (outA <= 0.004) discard;
        vec3 col = mix(vec3(0.02, 0.05, 0.03), uColor + vec3(0.12) * max(stroke, dotC), clamp(brightA / max(outA, 0.001), 0.0, 1.0));
        gl_FragColor = vec4(col, outA);
      } else {
        // Target ball: 4 crisp bracket arcs hugging the object ball equator
        float seg = smoothstep(0.18, 0.42, abs(sin(ang * 2.0)));
        float brightA = (stroke * 0.95 + glow) * seg * uAlpha;
        float outA = max(brightA, darkRim * seg * uAlpha);
        if (outA <= 0.004) discard;
        vec3 col = mix(vec3(0.03, 0.03, 0.03), uColor + vec3(0.15) * stroke, clamp(brightA / max(outA, 0.001), 0.0, 1.0));
        gl_FragColor = vec4(col, outA);
      }
    }
  `;
}
