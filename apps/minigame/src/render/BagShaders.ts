/**
 * GLSL for the plump oval egg, its celadon shell, glossy filling, pearl
 * garnish and heat-sealed OPP pouch. Every colour and response comes from a
 * manifest or live physics attributes; no shader knows a concrete SKU id.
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
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float ell = length(p * vec2(1.0, 0.96));
    float outer = 1.0 - smoothstep(0.52, 1.0, ell);
    float contact = 1.0 - smoothstep(0.16, 0.66, ell);
    float alpha = outer * outer * 0.17 + contact * contact * 0.21;
    gl_FragColor = vec4(vec3(0.14, 0.095, 0.06), alpha);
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
  varying vec3 vNormal;
  varying vec2 vRest;
  varying float vMix;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vRest = uv;
    vMix = aMix;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Layer 2 liquid visible through detached shell apertures. The yolk front is
 * advected by the solver's colour-mixing field, over a milky albumen base.
 */
export const BODY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uAlbumen;
  uniform vec3 uYolk;
  uniform float uGloss;
  uniform float uTime;
  varying vec3 vNormal;
  varying vec2 vRest;
  varying float vMix;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.45);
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
  float fbm3(vec2 p) {
    float sum = 0.0;
    float amp = 0.54;
    for (int i = 0; i < 3; i++) {
      sum += amp * vnoise(p);
      p = mat2(0.82, 0.57, -0.57, 0.82) * p * 2.03 + vec2(7.3, 3.1);
      amp *= 0.5;
    }
    return sum;
  }

  void main() {
    float t = uTime * 0.085;
    vec2 q = vec2(vRest.x * 0.86 - vRest.y * 0.34, vRest.y * 0.96 + vRest.x * 0.21);
    float warp = fbm3(q * 2.15 + vec2(t, -t * 0.57) + vec2(vMix * 0.65, 0.0));
    float streak = fbm3(q * 3.35 + vec2(warp * 1.75 - t * 0.45, warp * 0.8 + 3.2));
    float ribbon = smoothstep(0.42, 0.72, streak);
    float yolkFront = smoothstep(0.018, 0.255, vMix + (warp - 0.5) * 0.34 + (ribbon - 0.5) * 0.27);

    vec3 honeyCream = mix(uAlbumen, vec3(1.0, 0.975, 0.88), 0.18);
    vec3 albedo = mix(honeyCream, uYolk, yolkFront);
    // Hotter orange rosettes ride the primary flow streak; milky ribbons
    // remain where the two phases have not yet been worked together.
    vec3 hotCore = mix(uYolk, vec3(1.0, 0.31, 0.045), 0.48);
    albedo = mix(albedo, hotCore, smoothstep(0.46, 0.78, streak) * yolkFront * 0.62);
    albedo = mix(albedo, honeyCream * 1.08, (1.0 - yolkFront) * smoothstep(0.52, 0.81, warp) * 0.55);

    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 L = normalize(vec3(-0.38, 0.54, 0.75));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float ndl = max(dot(N, L), 0.0);
    vec3 colour = albedo * (0.67 + 0.40 * ndl);
    colour += uYolk * (0.07 * (1.0 - ndl) * (0.45 + yolkFront));
    float spec = pow(max(dot(N, H), 0.0), 64.0);
    float sheen = pow(1.0 - max(dot(N, vec3(0.0, 0.0, 1.0)), 0.0), 2.5);
    colour += vec3(1.0, 0.94, 0.82) * spec * (0.22 + uGloss * 0.55);
    colour += vec3(1.0, 0.72, 0.38) * sheen * 0.08;
    gl_FragColor = vec4(colour, 1.0);
  }
`;

export const CRUST_VERTEX = /* glsl */ `
  attribute float aStress;
  attribute float aShade;
  attribute float aDetached;
  varying vec3 vNormal;
  varying float vStress;
  varying float vShade;
  varying float vDetached;
  varying vec2 vLocal;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vStress = aStress;
    vShade = aShade;
    vDetached = aDetached;
    vLocal = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Satin celadon shell with natural mottling. Each Voronoi plate carries its
 * own tonal seed, so real fracture boundaries read without painted crack lines.
 */
export const CRUST_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uCrust;
  uniform vec3 uCrustShade;
  uniform float uGloss;
  varying vec3 vNormal;
  varying float vStress;
  varying float vShade;
  varying float vDetached;
  varying vec2 vLocal;
  void main() {
    vec3 N = normalize(vNormal);
    vec3 L = normalize(vec3(-0.42, 0.58, 0.70));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float ndl = clamp(dot(N, L), 0.0, 1.0);
    float rim = pow(clamp(1.0 - max(N.z, 0.0), 0.0, 1.0), 2.1);
    vec3 colour = uCrust * (0.67 + 0.40 * ndl);
    // Unbroken cells share one neutral seed so the intact shell reads as one
    // continuous satin surface; the per-cell tonal seed only switches on once
    // a plate actually detaches from the bag.
    float loose = clamp(vDetached, 0.0, 1.0);
    float seed = mix(0.5, vShade, loose);
    // Analytic mineral clouds and sparse pores: satin detail without a
    // full-screen value-noise lookup on the fragment hot path.
    float mottling = 0.50 + 0.28 * sin(vLocal.x * 9.7 + sin(vLocal.y * 8.1 + seed * 4.2) * 1.9)
                          + 0.22 * sin(vLocal.y * 19.4 + vLocal.x * 6.3 + seed * 7.6);
    colour *= mix(0.84, 1.09, clamp(mottling * 0.86 + seed * 0.14, 0.0, 1.0));
    colour *= mix(0.945, 1.055, seed);
    float poreWave = sin(vLocal.x * 96.0 + sin(vLocal.y * 83.0) * 1.6) * sin(vLocal.y * 113.0 + vLocal.x * 13.0);
    float pores = smoothstep(0.78, 0.985, poreWave);
    float stressed = clamp(vStress, 0.0, 1.0);
    colour = mix(colour, uCrustShade, rim * 0.34 + pores * 0.13 + stressed * 0.10);
    colour += vec3(0.96, 0.83, 0.58) * stressed * 0.055 * ndl;
    // A very soft satin lobe, kept low so the natural shell stays matte.
    float spec = pow(max(dot(N, H), 0.0), 34.0);
    colour += vec3(0.78, 0.92, 0.86) * spec * (0.055 + uGloss * 0.075);
    gl_FragColor = vec4(colour, 1.0);
  }
`;

export const PARTICLE_VERTEX = /* glsl */ `
  attribute float aKind;
  varying vec3 vColor;
  varying vec2 vUv;
  varying float vKind;
  void main() {
    vUv = uv;
    vColor = instanceColor;
    vKind = aKind;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

/** One draw call renders both round pearl beads and four-point gold flakes. */
export const PARTICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uGloss;
  varying vec3 vColor;
  varying vec2 vUv;
  varying float vKind;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float radius = length(p);
    float beadAlpha = 1.0 - smoothstep(0.80, 0.985, radius);
    float angle = atan(p.y, p.x);
    float arms = abs(cos(angle * 2.0));
    float starRadius = 0.24 + 0.70 * pow(arms, 2.8);
    float starEdge = starRadius - radius;
    float starAlpha = smoothstep(0.0, 0.13, starEdge);
    float star = step(0.51, vKind);
    float mask = mix(beadAlpha, starAlpha, star);
    if (mask < 0.02) discard;

    vec3 N = star < 0.5
      ? normalize(vec3(p, sqrt(max(0.015, 1.0 - radius * radius))))
      : normalize(vec3(p * 0.34, 0.92));
    vec3 L = normalize(vec3(-0.40, 0.58, 0.71));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float diffuse = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), mix(26.0, 58.0, star));
    float twinkle = 0.5 + 0.5 * sin(uTime * 1.45 + p.x * 3.2 + vColor.r * 8.0);
    vec3 pearl = vColor * (0.70 + 0.36 * diffuse);
    vec3 flake = vColor * (0.68 + 0.43 * diffuse);
    vec3 colour = mix(pearl, flake, star);
    colour += vec3(1.0, 0.97, 0.88) * spec * mix(0.30 + uGloss * 0.24, 0.66 + uGloss * 0.25, star);
    colour += vec3(1.0, 0.96, 0.86) * star * twinkle * 0.07;
    float alpha = mask * mix(0.79 + 0.12 * diffuse, 0.86, star);
    gl_FragColor = vec4(colour, clamp(alpha, 0.0, 1.0));
  }
`;

export const FILM_VERTEX = /* glsl */ `
  attribute float aStrain;
  varying vec2 vUv;
  varying float vEnergy;
  void main() {
    vUv = uv;
    vEnergy = aStrain;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Clear OPP front web. It samples the offscreen beauty pass with a small
 * refraction, adds Fresnel creases driven by live strain, then paints the
 * frosted, crimp-embossed heat-seal border. Interior haze is deliberately low.
 */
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
  uniform float uSealWidth;
  varying vec2 vUv;
  varying float vEnergy;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.45);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm3(vec2 p) {
    float sum = 0.0;
    float amp = 0.53;
    for (int i = 0; i < 3; i++) {
      sum += amp * vnoise(p);
      p = mat2(0.82, 0.57, -0.57, 0.82) * p * 2.07 + vec2(3.7, 8.1);
      amp *= 0.5;
    }
    return sum;
  }
  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  float creaseField(vec2 p) {
    float w1 = fbm3(p * vec2(1.45, 1.72) + vec2(2.4, 5.1));
    float w2 = vnoise(p * vec2(3.5, 2.8) + w1 * 2.2);
    float a = sin((p.x * 0.82 + p.y) * 11.5 + w1 * 5.6 + w2 * 1.6);
    float ridgeA = 1.0 - abs(a);
    float b = sin((p.x * 0.32 - p.y) * 16.5 + w1 * 4.3);
    float ridgeB = 1.0 - abs(b);
    return ridgeA * 0.62 + ridgeB * 0.30 + w2 * 0.36;
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0 * uFilmHalf;
    float d = sdRoundBox(p, uFilmHalf, uFilmRadius);
    float aa = max(fwidth(d), 0.0012);
    float coverage = 1.0 - smoothstep(-aa, aa, d);
    if (coverage < 0.004) discard;

    vec3 tint = mix(vec3(1.0), uTint, 0.30);
    float activity = clamp(uEnergy * 0.62 + vEnergy * 0.95 + uGloss * 0.12, 0.0, 1.25);
    float strength = uWrinkle * (0.36 + activity * 0.82);

    // Slack gathers around the supported egg and toward the flat corners.
    float oval = length(vec2(p.x / 0.86, p.y / 0.985));
    float rim = smoothstep(0.84, 0.99, oval) * (1.0 - smoothstep(1.02, 1.34, oval));
    float corners = smoothstep(0.48, 0.91, abs(p.x) / uFilmHalf.x) * smoothstep(0.66, 0.985, abs(p.y) / uFilmHalf.y);
    float slack = clamp(rim * 0.82 + corners * 0.72 + 0.09, 0.0, 1.0);

    // Fine optical wrinkles: their gradient bends the scene and forms gloss.
    float eps = 0.008;
    float c = creaseField(p);
    float gx = (creaseField(p + vec2(eps, 0.0)) - c) / eps;
    float gy = (creaseField(p + vec2(0.0, eps)) - c) / eps;
    vec2 grad = vec2(gx, gy);
    float glen = min(length(grad), 8.0);
    grad = glen > 1e-5 ? grad * (glen / max(length(grad), 1e-6)) : vec2(0.0);
    vec3 N = normalize(vec3(-grad * 0.115 * strength, 1.0));
    vec3 L = normalize(vec3(-0.42, 0.58, 0.70));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 34.0);
    float fresnel = pow(clamp(1.0 - max(N.z, 0.0), 0.0, 1.0), 1.65);
    float ridgeCrest = clamp((c - 0.69) / 0.45, 0.0, 1.0);
    float creaseGlint = pow(ridgeCrest, 2.4) * slack * (0.30 + 0.62 * spec);

    vec2 screenUV = gl_FragCoord.xy / uResolution;
    vec2 bend = grad * vec2(1.0, -1.0);
    vec2 refractUV = screenUV + bend * 0.0022 * strength * slack * (0.42 + activity * 0.72);
    vec3 sampled = texture2D(tScene, clamp(refractUV, vec2(0.001), vec2(0.999))).rgb;
    vec3 colour = sampled * mix(vec3(1.0), tint, 0.34);

    // Wide, soft plastic reflection plus sharper ridge glints.
    float broad = smoothstep(0.35, 0.98, spec) * slack * (0.22 + 0.22 * activity);
    float glint = clamp(broad + creaseGlint * (0.48 + 0.58 * strength), 0.0, 1.0);
    vec3 light = vec3(1.0, 0.992, 0.958);
    vec3 glossColour = light * glint * 0.86;

    // Embossed, frosted heat-seal band following the rounded-square seam.
    float inside = -d;
    float seal = 1.0 - smoothstep(uSealWidth - 0.012, uSealWidth + 0.017, inside);
    float topBottom = step(abs(p.x) / uFilmHalf.x, abs(p.y) / uFilmHalf.y);
    float ribCoord = mix(p.y, p.x, topBottom);
    float ribWave = sin(ribCoord * (162.0 + 74.0 * uSerration) + sin(ribCoord * 31.0) * 0.8);
    float rib = 0.5 + 0.5 * ribWave;
    rib = mix(0.5, smoothstep(0.24, 0.78, rib), clamp(uSerration * 1.35, 0.0, 1.0));
    float teeth = 1.0 - smoothstep(uSealWidth + 0.004, uSealWidth + 0.026, inside);

    // Edge line and inner seam lip: slim, clean, no drawn cartoon outline.
    float outerRim = 1.0 - smoothstep(0.002, 0.022, inside);
    float seamLip = 1.0 - smoothstep(0.0, 0.017, abs(inside - uSealWidth - 0.012));

    // Frosted seal replaces a little of the scene with milky OPP.
    float frost = seal * (0.24 + 0.17 * rib + 0.10 * teeth);
    colour = mix(colour, colour * vec3(0.93, 0.975, 0.955) + tint * (0.085 + 0.15 * rib), seal * 0.74);
    colour += tint * (rib * seal * teeth * 0.105 + seamLip * seal * 0.12);
    colour += glossColour * (1.0 - seal * 0.70);
    colour += light * (outerRim * 0.40 + seamLip * seal * 0.105);

    float interiorHaze = 0.052 + 0.046 * fresnel * slack;
    float alpha = interiorHaze + seal * frost + glint * 0.64;
    alpha = max(alpha, outerRim * 0.64);
    alpha = max(alpha, seamLip * seal * 0.20);
    alpha = clamp(alpha, 0.0, 0.96) * coverage;
    gl_FragColor = vec4(colour, alpha);
    #include <colorspace_fragment>
  }
`;

export const PRINT_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tPrint;
  uniform sampler2D tScene;
  uniform vec2 uResolution;
  uniform float uPrintOpacity;
  varying vec2 vUv;
  varying float vEnergy;
  void main() {
    vec4 ink = texture2D(tPrint, vUv);
    if (ink.a < 0.004) discard;
    // Ink sits in the same OPP layer as the highlights: take a gentle colour
    // contribution from underlying refraction at a very small scale.
    vec2 px = vec2(0.0014, 0.0010) * (0.4 + vEnergy);
    vec3 scene = texture2D(tScene, gl_FragCoord.xy / uResolution + px).rgb;
    vec3 inkColour = ink.rgb * (0.94 + 0.08 * (scene.g + scene.r));
    gl_FragColor = vec4(inkColour, ink.a * uPrintOpacity);
    #include <colorspace_fragment>
  }
`;
