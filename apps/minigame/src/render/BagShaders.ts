/**
 * GLSL programs for the four visual layers. Everything is driven by manifest
 * colours and live physics attributes; there is no per-SKU shader branch.
 */

export const SHADOW_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const SHADOW_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec2 uSize;
  uniform vec2 uHalf;
  uniform float uRadius;
  varying vec2 vUv;

  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 p = (vUv - 0.5) * uSize;
    float d = sdRoundBox(p + vec2(0.035, -0.055), uHalf + vec2(0.012), uRadius + 0.02);
    float halo = 1.0 - smoothstep(-0.055, 0.24, d);
    float contact = 1.0 - smoothstep(-0.02, 0.095, d);
    float alpha = halo * 0.24 + contact * 0.22;
    gl_FragColor = vec4(vec3(0.032, 0.014, 0.008), alpha);
    #include <colorspace_fragment>
  }
`;

export const COPY_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const COPY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  varying vec2 vUv;
  void main() {
    gl_FragColor = vec4(texture2D(tScene, vUv).rgb, 1.0);
    #include <colorspace_fragment>
  }
`;

export const BODY_VERTEX = /* glsl */ `
  attribute float aMix;
  attribute float aOpen;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vMix;
  varying float vOpen;
  void main() {
    vUv = uv;
    vMix = aMix;
    vOpen = aOpen;
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const BODY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uBody;
  uniform vec3 uCore;
  uniform vec2 uBagSize;
  uniform float uCorner;
  uniform float uGloss;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vMix;
  varying float vOpen;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * vnoise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return s;
  }
  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 p = (vUv - 0.5) * uBagSize;
    float d = sdRoundBox(p, uBagSize * 0.5, uCorner);
    float aa = max(fwidth(d), 0.0008);
    float alpha = 1.0 - smoothstep(-aa, aa, d);
    if (alpha <= 0.004) discard;

    vec2 flowUv = vUv + vec2(0.0, uTime * 0.004);
    float marbling = fbm(flowUv * vec2(4.6, 3.6) + vec2(0.13, 0.31));
    float fine = fbm(flowUv * vec2(10.8, 8.9) + marbling * 0.82);
    float wave = sin((vUv.x * 2.1 + vUv.y * 1.3) + marbling * 3.3) * 0.075;
    float coreMask = smoothstep(0.42, 0.78, marbling * 0.54 + fine * 0.25 + wave + vMix * 0.92 + vOpen * 0.54);
    vec3 col = mix(uBody, uCore, coreMask);

    float grain = fbm(vUv * vec2(34.0, 29.0) + vec2(1.7, 4.1));
    col *= 0.92 + grain * 0.14;
    float cream = smoothstep(0.66, 0.81, fbm(vUv * vec2(22.0, 18.0) + vec2(9.1, 2.4)));
    col += uBody * cream * 0.10;

    vec3 N = normalize(vNormal);
    vec3 L = normalize(vec3(-0.38, 0.50, 0.78));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 H = normalize(L + V);
    float diffuse = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), mix(18.0, 82.0, uGloss));
    float rimDepth = 1.0 - smoothstep(-0.12, 0.0, d);
    col *= mix(0.56, 1.0, rimDepth);
    col *= 0.64 + 0.48 * diffuse;
    col += vec3(1.0, 0.95, 0.83) * spec * (0.10 + uGloss * 0.46);
    col += uCore * coreMask * vOpen * 0.07;
    col *= 1.0 - vOpen * 0.055;

    gl_FragColor = vec4(col, alpha * 0.985);
    #include <colorspace_fragment>
  }
`;

export const CRUST_VERTEX = /* glsl */ `
  attribute float aStress;
  attribute float aShade;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying float vStress;
  varying float vShade;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vLocal = position;
    vStress = aStress;
    vShade = aShade;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const CRUST_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uCrust;
  uniform vec3 uCrustShade;
  uniform float uGloss;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying float vStress;
  varying float vShade;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    float wear = clamp(vStress * 0.82 + (1.0 - vShade) * 0.22, 0.0, 1.0);
    vec3 col = mix(uCrust, uCrustShade, wear);
    col *= mix(0.84, 1.10, vShade);
    float sugar = vnoise(vLocal.xy * 62.0) * 0.62 + vnoise(vLocal.xy * 143.0) * 0.38;
    col *= 0.91 + sugar * 0.15;

    vec3 N = normalize(vNormal);
    vec3 L = normalize(vec3(-0.38, 0.50, 0.78));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float diffuse = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), mix(24.0, 96.0, uGloss + 0.16));
    col *= 0.62 + 0.47 * diffuse;
    col += vec3(1.0, 0.97, 0.88) * spec * (0.19 + uGloss * 0.72);
    col += uCrust * 0.08 * (1.0 - diffuse);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export const PARTICLE_VERTEX = /* glsl */ `
  varying vec3 vColor;
  varying vec2 vUv;
  varying float vPhase;
  void main() {
    vUv = uv;
    vColor = instanceColor;
    vec4 center = modelMatrix * vec4(instanceMatrix[3].xyz, 1.0);
    vPhase = dot(center.xy, vec2(17.3, 9.1));
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

export const PARTICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uGloss;
  varying vec3 vColor;
  varying vec2 vUv;
  varying float vPhase;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float r = sqrt(r2);
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 N = normalize(vec3(p.x, p.y, z));
    vec3 L = normalize(vec3(-0.42, 0.58, 0.70));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float diffuse = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), 22.0);
    float twinkle = pow(max(0.0, sin(uTime * 2.8 + vPhase * 11.3)), 9.0);
    vec3 col = vColor * (0.57 + 0.62 * diffuse);
    col += vec3(1.0, 0.96, 0.87) * (spec * (0.25 + uGloss * 0.7) + twinkle * 0.22);
    float alpha = (1.0 - smoothstep(0.86, 1.0, r)) * (1.0 - smoothstep(0.0, 0.068, vPhase * 0.0 + p.y * 0.12 + 0.059));
    gl_FragColor = vec4(col, max(alpha, 0.0));
    #include <colorspace_fragment>
  }
`;

export const FILM_VERTEX = /* glsl */ `
  attribute float aStrain;
  attribute vec2 aSlope;
  varying vec2 vUv;
  varying float vStrain;
  varying vec2 vSlope;
  void main() {
    vUv = uv;
    vStrain = aStrain;
    vSlope = aSlope;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const FILM_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform vec2 uResolution;
  uniform vec2 uFilmHalf;
  uniform float uFilmRadius;
  uniform vec3 uTint;
  uniform float uGloss;
  uniform float uWrinkle;
  uniform float uSerration;
  uniform float uEnergy;
  varying vec2 vUv;
  varying float vStrain;
  varying vec2 vSlope;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float wrinkle(vec2 p) {
    float a = vnoise(p * vec2(4.2, 3.4) + vec2(0.11, 0.07));
    float b = vnoise(p * vec2(9.8, 8.2) - vec2(0.17, 0.23));
    float fold = sin(p.x * 8.4 + p.y * 5.6 + a * 5.2 + b * 2.3);
    return a + b * 0.45 + fold * fold * 0.11;
  }
  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  void main() {
    vec2 p = (vUv - 0.5) * 2.0 * uFilmHalf;
    float d = sdRoundBox(p, uFilmHalf, uFilmRadius);
    float aa = max(fwidth(d), 0.0008);
    float coverage = 1.0 - smoothstep(-aa, aa, d);
    if (coverage <= 0.004) discard;

    float activity = clamp(uEnergy + vStrain, 0.0, 1.8);
    float strength = uWrinkle * (0.34 + activity * 0.85);
    float eps = 0.018;
    float h0 = wrinkle(vUv * vec2(3.2, 2.65));
    float hx = wrinkle((vUv + vec2(eps, 0.0)) * vec2(3.2, 2.65));
    float hy = wrinkle((vUv + vec2(0.0, eps)) * vec2(3.2, 2.65));
    vec2 grad = vec2(hx - h0, hy - h0) / eps;
    vec2 distort = (vec2(grad.x, -grad.y) * 0.0065 + vec2(vSlope.x, vSlope.y) * 0.022) * strength;
    distort += vSlope * (0.007 + 0.018 * activity);
    vec2 screenUv = gl_FragCoord.xy / uResolution;
    vec3 behind = texture2D(tScene, clamp(screenUv + distort, vec2(0.001), vec2(0.999))).rgb;
    vec3 col = behind * mix(vec3(1.0), uTint, 0.115);

    vec3 N = normalize(vec3(-grad.x * strength * 0.085, -grad.y * strength * 0.085, 1.0));
    vec3 L = normalize(vec3(-0.46, 0.58, 0.67));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float facing = clamp(N.z, 0.0, 1.0);
    float fresnel = pow(1.0 - facing, 2.7);
    float spec = pow(max(dot(N, H), 0.0), mix(30.0, 108.0, uGloss));
    col += uTint * (0.022 + fresnel * (0.19 + 0.07 * activity));
    col += vec3(1.0, 0.965, 0.88) * spec * (0.34 + uGloss * 0.72);

    // Heat-sealed border: dimpled OPP with a fine serrated outer edge.
    float band = smoothstep(-0.118, -0.070, d) * (1.0 - smoothstep(-0.032, -0.018, d));
    float knurl = pow(0.5 + 0.5 * sin(p.x * 174.0 + p.y * 13.0) * sin(p.y * 174.0 - p.x * 11.0), 2.0);
    float teeth = 0.5 + 0.5 * sin((p.x + p.y) * 430.0);
    float serratedEdge = (1.0 - smoothstep(-0.012, 0.0, d + (teeth - 0.5) * 0.006 * uSerration));
    float sealed = band * (0.54 + 0.22 * knurl + 0.16 * serratedEdge);
    col = mix(col, col * vec3(0.95, 1.0, 0.985) + uTint * (0.075 + 0.095 * knurl), sealed * 0.72);

    float rimLine = exp(-pow((d + 0.013) / 0.007, 2.0));
    float outerHaze = exp(-pow((d + 0.047) / 0.027, 2.0));
    col += vec3(1.0, 0.975, 0.90) * rimLine * (0.48 + uGloss * 0.22);
    col += uTint * outerHaze * 0.12;
    col *= mix(0.90, 1.02, smoothstep(-0.07, 0.0, d));

    gl_FragColor = vec4(col, coverage);
    #include <colorspace_fragment>
  }
`;

export const PRINT_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tPrint;
  varying vec2 vUv;
  void main() {
    vec4 ink = texture2D(tPrint, vUv);
    if (ink.a < 0.004) discard;
    gl_FragColor = ink;
    #include <colorspace_fragment>
  }
`;
