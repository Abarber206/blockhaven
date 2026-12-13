// Volumetric clouds: a layer of puffy cumulus raymarched through 3D noise, drawn on a dome around
// the eye after the terrain (so only sky pixels pay for it). Each sample is lit by a short march
// toward the sun, so tops glow, bellies go grey, and edges shine when you look toward the sun.
import * as THREE from 'three';

const N = 64; // noise texture size (tileable)

function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise with `period` lattice cells across the texture. */
function valueNoise(period, seed) {
  const r = mulberry(seed), lat = new Float32Array(period ** 3);
  for (let i = 0; i < lat.length; i++) lat[i] = r();
  const L = (x, y, z) => lat[((z % period) * period + (y % period)) * period + (x % period)];
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const fx = (x / N) * period, fy = (y / N) * period, fz = (z / N) * period;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const tx = s(fx - ix), ty = s(fy - iy), tz = s(fz - iz);
    const a = L(ix, iy, iz) + (L(ix + 1, iy, iz) - L(ix, iy, iz)) * tx;
    const b = L(ix, iy + 1, iz) + (L(ix + 1, iy + 1, iz) - L(ix, iy + 1, iz)) * tx;
    const c = L(ix, iy, iz + 1) + (L(ix + 1, iy, iz + 1) - L(ix, iy, iz + 1)) * tx;
    const d = L(ix, iy + 1, iz + 1) + (L(ix + 1, iy + 1, iz + 1) - L(ix, iy + 1, iz + 1)) * tx;
    const e = a + (b - a) * ty, f = c + (d - c) * ty;
    return e + (f - e) * tz;
  };
}

/** Tileable inverted Worley (cellular) noise: 1 at feature points, falling to 0 between them. */
function worley(cells, seed) {
  const r = mulberry(seed), pts = new Float32Array(cells ** 3 * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = r();
  return (x, y, z) => {
    const fx = (x / N) * cells, fy = (y / N) * cells, fz = (z / N) * cells;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let best = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx, cy = iy + dy, cz = iz + dz;
      const k = ((((cz + cells) % cells) * cells + ((cy + cells) % cells)) * cells + ((cx + cells) % cells)) * 3;
      const px = cx + pts[k] - fx, py = cy + pts[k + 1] - fy, pz = cz + pts[k + 2] - fz;
      const d = px * px + py * py + pz * pz;
      if (d < best) best = d;
    }
    return 1 - Math.min(1, Math.sqrt(best));
  };
}

/** R: billowy "perlin-worley" base shape. G: fine worley detail to erode the edges. */
function makeNoiseTexture() {
  const v1 = valueNoise(4, 11), v2 = valueNoise(8, 12), v3 = valueNoise(16, 13);
  const w4 = worley(4, 21), w8 = worley(8, 22), w16 = worley(16, 23), w32 = worley(32, 24);
  const data = new Uint8Array(N * N * N * 4);
  let i = 0;
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const perlin = v1(x, y, z) * 0.6 + v2(x, y, z) * 0.28 + v3(x, y, z) * 0.12;
    const a = w8(x, y, z), b = w16(x, y, z);
    const wBase = w4(x, y, z) * 0.625 + a * 0.25 + b * 0.125;
    const pw = Math.max(0, Math.min(1, (perlin - (wBase - 1)) / (2 - wBase)));
    const detail = a * 0.5 + b * 0.3 + w32(x, y, z) * 0.2;
    data[i++] = pw * 255; data[i++] = detail * 255; data[i++] = 0; data[i++] = 255;
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export const CLOUD_BOTTOM = 150, CLOUD_TOP = 215;

export function createClouds() {
  const uniforms = {
    uNoise: { value: makeNoiseTexture() },
    uEye: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(1, 1, 1) },
    uAmbTop: { value: new THREE.Color(0.6, 0.7, 0.9) },
    uAmbBottom: { value: new THREE.Color(0.4, 0.45, 0.5) },
    uHorizon: { value: new THREE.Color(0.7, 0.8, 0.9) },
    uTime: { value: 0 },
    uCoverage: { value: 0.5 },
    uDensity: { value: 1 },
    uMaxDist: { value: 2600 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position.z = gl_Position.w; // on the far plane: terrain in front hides it (and skips the work)
      }`,
    fragmentShader: /* glsl */`
      precision highp sampler3D;
      uniform sampler3D uNoise;
      uniform vec3 uEye, uSunDir, uSunCol, uAmbTop, uAmbBottom, uHorizon;
      uniform float uTime, uCoverage, uDensity, uMaxDist;
      varying vec3 vDir;
      const float BOTTOM = ${CLOUD_BOTTOM.toFixed(1)}, TOP = ${CLOUD_TOP.toFixed(1)};

      float remap(float v, float a, float b, float c, float d) { return c + (v - a) / (b - a) * (d - c); }

      float cloudDensity(vec3 p, bool detail) {
        float h = (p.y - BOTTOM) / (TOP - BOTTOM);
        if (h < 0.0 || h > 1.0) return 0.0;
        vec3 wind = vec3(uTime * 3.0, 0.0, uTime * 1.2);
        float base = texture(uNoise, (p + wind) / vec3(820.0, 560.0, 820.0)).r;
        // flat-ish bellies, rounded towers
        float profile = smoothstep(0.0, 0.1, h) * smoothstep(1.0, 0.45, h);
        float d = remap(base * mix(1.0, profile, 0.9), 1.0 - uCoverage, 1.0, 0.0, 1.0);
        if (d <= 0.0) return 0.0;
        if (detail) {
          float n = texture(uNoise, (p + wind * 1.6) / 140.0).g;
          d = remap(d, (1.0 - n) * 0.32 * (1.0 - h * 0.4), 1.0, 0.0, 1.0);
        }
        return clamp(d, 0.0, 1.0) * uDensity;
      }

      void main() {
        vec3 rd = normalize(vDir);
        vec3 ro = uEye;
        float tA, tB;
        if (abs(rd.y) < 1e-4) {
          if (ro.y < BOTTOM || ro.y > TOP) discard;
          tA = 0.0; tB = uMaxDist;
        } else {
          float t0 = (BOTTOM - ro.y) / rd.y, t1 = (TOP - ro.y) / rd.y;
          tA = max(min(t0, t1), 0.0); tB = max(t0, t1);
        }
        tB = min(tB, uMaxDist);
        if (tB <= tA) discard;

        const int STEPS = 44;
        float stepL = clamp((tB - tA) / float(STEPS), 2.5, 70.0);
        // a stable dither on the start point hides banding between steps
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float t = tA + stepL * jitter;

        float mu = dot(rd, uSunDir);
        float phase = 0.62 + 0.55 * pow(max(mu, 0.0), 6.0) + 0.35 * pow(max(mu, 0.0), 48.0);
        float T = 1.0, firstHit = -1.0;
        vec3 col = vec3(0.0);
        for (int i = 0; i < STEPS; i++) {
          if (t > tB) break;
          vec3 p = ro + rd * t;
          float d = cloudDensity(p, true);
          if (d > 0.003) {
            if (firstHit < 0.0) firstHit = t;
            // how much cloud lies between this point and the sun
            float ld = 0.0;
            for (int j = 0; j < 4; j++) ld += cloudDensity(p + uSunDir * (float(j) * 11.0 + 6.0), false);
            float lightT = exp(-ld * 1.8);
            float powder = 1.0 - exp(-d * 4.0);
            float h = (p.y - BOTTOM) / (TOP - BOTTOM);
            vec3 S = uSunCol * lightT * phase * mix(0.55, 1.0, powder) + mix(uAmbBottom, uAmbTop, h);
            S = mix(S, uHorizon, 1.0 - exp(-t / 1500.0)); // aerial haze with distance
            float a = exp(-d * stepL * 0.085);
            col += T * (1.0 - a) * S;
            T *= a;
            if (T < 0.02) break;
          }
          t += stepL;
        }
        float alpha = 1.0 - T;
        if (alpha < 0.004) discard;
        float fade = 1.0 - smoothstep(uMaxDist * 0.55, uMaxDist, firstHit);
        // straight (not premultiplied) colour: the sRGB conversion below would brighten faint edges
        gl_FragColor = vec4(col / alpha, alpha * fade);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(450, 32, 16), mat);
  mesh.renderOrder = -7; // after the sky, stars, sun and moon; before water and glass
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
