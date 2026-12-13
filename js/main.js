// Blockhaven: sessions (title panorama / singleplayer / multiplayer), rendering, day/night,
// first-person viewmodel, input, survival & creative rules, chat commands and the game loop.
import * as THREE from 'three';
import { hashString } from './noise.js';
import { createTextures, TILE_UV, TILE, makeBlockIcon, itemGeometry } from './textures.js';
import { World, B, BLOCKS, SOLID, RENDER, SEA_LEVEL, CHUNK_HEIGHT, FLAT_HEIGHT, BIOME_NAMES, BIOME, canSupportPlant, OPAQUE, wallTorchFor, torchFlame, torchPoint, IS_WATER, waterCanEnter } from './world.js';
import { Player, raycast, AABB } from './physics.js';
import { ParticleSystem } from './particles.js';
import { SoundEngine } from './audio.js';
import { Music } from './music.js';
import { createClouds } from './clouds.js';
import { ITEMS, I, Inventory, blockDrops, itemName, isBlockItem, MAX_STACK, mining as miningInfo } from './items.js';
import { EntityManager, SPECIES, SPECIES_NAMES } from './entities.js';
import { NetClient, RemotePlayers, Avatar } from './net.js';
import { Vitals, fallDamage } from './survival.js';
import { Weather } from './weather.js';
import { Hud } from './hud.js';
import { Menu } from './menu.js';
import { Packs } from './packs.js';
import { PackEditor } from './packeditor.js';
import { SkinEditor } from './skineditor.js';
import { defaultSkin, makeSkinTexture, loadSkinCanvas, buildFirstPersonArm, SKIN_W, SKIN_H } from './skin.js';
import * as store from './storage.js';
import { HostServer, Presence, checkFriend, inviteLink, cleanCode, sameFriend } from './p2p.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;
const seedFromText = (t) => (/^\d+$/.test(String(t)) ? Number(t) >>> 0 : hashString(String(t)));

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const JOIN_CODE = params.get('join') ? cleanCode(params.get('join')) : null;
const SESSION = params.get('world') ? 'local' : params.get('server') || JOIN_CODE ? 'remote' : 'title';
const settings = store.loadSettings();
const profile = store.loadProfile();
let meta = null;          // local world metadata
let net = null;           // multiplayer connection (a NetClient, or the HostServer's client when hosting)
let host = null;          // HostServer while this singleplayer world is open to friends
let worldName = '';
let gameMode = 'survival';
let difficulty = 'normal';

// ---------------------------------------------------------------------------
// Renderer, scenes, cameras
// ---------------------------------------------------------------------------
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(settings.fov, window.innerWidth / window.innerHeight, 0.05, 1200);
camera.rotation.order = 'YXZ';
scene.add(camera);
const handScene = new THREE.Scene();
const handCam = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 10);

// Linear fog that is complete just inside the edge of the loaded world, so distant terrain melts
// into the sky instead of ending in a visible line of pale blocks. (Both fogs are the same kind so
// diving in and out of water doesn't make every material recompile.)
const airFog = new THREE.Fog(0xbcd8f5, 30, 86);
const waterFog = new THREE.Fog(0x0d2a5c, 0, 16);
scene.fog = airFog;

const tex = createTextures();
const materials = {
  opaque: new THREE.MeshLambertMaterial({ map: tex.atlas, vertexColors: true, alphaTest: 0.5 }),
  glass: new THREE.MeshLambertMaterial({ map: tex.atlas, vertexColors: true, transparent: true, depthWrite: false }),
  water: new THREE.MeshLambertMaterial({ map: tex.water, vertexColors: true, transparent: true, opacity: 0.82, depthWrite: false, side: THREE.DoubleSide }),
};

// World shader additions. Chunk vertex colours carry skylight (r), torch light (g) and a wind
// weight (b). Skylight scales the usual lighting; torch light is added as warm light that doesn't
// fade at night, and so is the light of a torch in the player's hand. Plants and leaves sway in the
// wind and the water surface bobs, all from world position so neighbouring blocks move together.
const worldUniforms = {
  uTime: { value: 0 }, uWind: { value: 1 },
  uTorch: { value: new THREE.Color(1, 0.8, 0.52) }, uHeld: { value: new THREE.Vector4(0, -999, 0, 0) },
};
// Every block face samples one tile of the shared texture atlas. With antialiasing on, pixels along
// a face's edge are shaded from the pixel centre, which can lie just outside the face, so the
// texture coordinate overshoots into the neighbouring tile. Far away one pixel spans several
// texels, so that shows as faint light lines along block edges. "centroid" sampling keeps the
// coordinate inside the face.
const CENTROID_UV_VERT = THREE.ShaderChunk.uv_pars_vertex.replace('varying vec2 vMapUv;', 'centroid varying vec2 vMapUv;');
const CENTROID_UV_FRAG = THREE.ShaderChunk.uv_pars_fragment.replace('varying vec2 vMapUv;', 'centroid varying vec2 vMapUv;');
if (!CENTROID_UV_VERT.includes('centroid') || !CENTROID_UV_FRAG.includes('centroid')) console.warn('centroid UV patch did not apply');
function centroidUV(sh) {
  sh.vertexShader = sh.vertexShader.replace('#include <uv_pars_vertex>', CENTROID_UV_VERT);
  sh.fragmentShader = sh.fragmentShader.replace('#include <uv_pars_fragment>', CENTROID_UV_FRAG);
}

function patchWorldMaterial(mat, waves) {
  // The patch source is the same for every material, so give water its own program cache entry.
  mat.customProgramCacheKey = () => (waves ? 'bh-world-waves' : 'bh-world');
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, worldUniforms);
    centroidUV(sh);
    sh.vertexShader = 'uniform float uTime;\nuniform float uWind;\nvarying vec3 vBhWorld;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec4 bhW = modelMatrix * vec4(transformed, 1.0);
      float bhS = color.b;
      if (bhS > 0.001) {
        ${waves ? `
        transformed.y += ((sin(uTime * 1.4 + bhW.x * 0.9 + bhW.z * 0.4) * 0.6 + sin(uTime * 1.1 - bhW.z * 1.1 + bhW.x * 0.3) * 0.4) * 0.035 - 0.04) * bhS;` : `
        float ph = bhW.x * 0.71 + bhW.z * 0.53 + bhW.y * 0.37;
        float gust = 0.6 + 0.4 * sin(uTime * 0.43 + bhW.x * 0.031 + bhW.z * 0.027);
        float k = bhS * uWind * gust;
        transformed.x += (sin(uTime * 1.9 + ph) * 0.65 + sin(uTime * 3.3 + ph * 1.9) * 0.2) * 0.075 * k;
        transformed.z += (cos(uTime * 1.6 + ph * 1.3) * 0.65 + sin(uTime * 2.9 + ph) * 0.2) * 0.06 * k;`}
      }
      vBhWorld = bhW.xyz;`);
    sh.fragmentShader = 'uniform vec3 uTorch;\nuniform vec4 uHeld;\nvarying vec3 vBhWorld;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', 'vec3 bhAlbedo = diffuseColor.rgb;\ndiffuseColor.rgb *= vColor.r;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // Torch light: a bright warm pool that fades out quickly (squared, so it reads as a pool).
        float bhL = vColor.g * vColor.g;
        float bhD = distance(vBhWorld, uHeld.xyz);
        bhL = max(bhL, uHeld.w * pow(clamp(1.0 - bhD / 9.0, 0.0, 1.0), 2.2));
        totalEmissiveRadiance += bhAlbedo * uTorch * bhL * 1.25;`);
  };
}
patchWorldMaterial(materials.opaque, false);
patchWorldMaterial(materials.glass, false);
patchWorldMaterial(materials.water, true);

const audio = new SoundEngine();
const music = new Music(audio);
audio.onInit = () => music.attach();
const applyAudio = () => {
  audio.setVolume(settings.volume);
  audio.setLevel('sfx', settings.sfx); audio.setLevel('creature', settings.creature); audio.setLevel('ambient', settings.ambient);
  audio.setLevel('music', settings.music ?? 0.5);
};
audio.volume = settings.volume;
Object.assign(audio.levels, { sfx: settings.sfx, creature: settings.creature, ambient: settings.ambient, music: settings.music ?? 0.5 });
// Browsers only allow sound after the first click or key press, so start the engine then (the title
// screen's music begins on that first touch).
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => audio.init(), { capture: true });

/** What the music should feel like here: title, cave, snow, rain, night or day. */
let musicInfo = null;
function musicMood() {
  if (state === 'title' || state === 'loading' || !player || !world) return 'title';
  const a = musicInfo || {};
  if (a.cave > 0.5) return 'cave';
  if (lastBiomeId === BIOME.SNOWY || (a.snow || 0) > 0.3) return 'snow';
  if ((a.rain || 0) > 0.5) return 'rain';
  if (dayLevel < 0.3) return 'night';
  return 'day';
}
setInterval(() => { if (audio.ready) music.update(musicMood(), state !== 'title' && state !== 'loading'); }, 1000);

const hud = new Hud(tex.atlasCanvas, audio);

// World-bound objects are created once the seed is known (after connecting in multiplayer).
let world = null, player = null, particles = null, entities = null, remotes = null, selfAvatar = null, weather = null;
const inventory = new Inventory(36);
const vitals = new Vitals();

// ---------------------------------------------------------------------------
// Sky: gradient dome, sun, moon, stars, clouds + lights
// ---------------------------------------------------------------------------
const DAY_LENGTH = 720;
let timeOfDay = 0.07;

const C = (hex) => new THREE.Color(hex);
const DAY_ZENITH = C(0x4f8fe8), DAY_HORIZON = C(0xb8d6f4);
const NIGHT_ZENITH = C(0x02040b), NIGHT_HORIZON = C(0x0c1226);
const SUNSET = C(0xff8448);

const skyUniforms = {
  uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGround: { value: new THREE.Color() },
  uSunset: { value: SUNSET.clone() }, uSunDir: { value: new THREE.Vector3(1, 0, 0) }, uSunsetAmt: { value: 0 },
};
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), new THREE.ShaderMaterial({
  uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false,
  vertexShader: /* glsl */`
    varying vec3 vDir;
    void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform vec3 uZenith, uHorizon, uGround, uSunset, uSunDir;
    uniform float uSunsetAmt;
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      float h = d.y;
      vec3 col = h >= 0.0 ? mix(uHorizon, uZenith, pow(h, 0.55)) : mix(uHorizon, uGround, clamp(-h * 4.0, 0.0, 1.0));
      float sd = max(dot(d, uSunDir), 0.0);
      float band = 1.0 - clamp(abs(h) * 2.2, 0.0, 1.0);
      col = mix(col, uSunset, uSunsetAmt * band * (0.25 + 0.75 * pow(sd, 3.0)));
      col += uSunset * uSunsetAmt * pow(sd, 40.0) * 0.35;
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}));
skyDome.renderOrder = -10;
skyDome.frustumCulled = false;
scene.add(skyDome);

const mkCelestial = (map, size) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
  m.renderOrder = -8; m.frustumCulled = false; scene.add(m);
  return m;
};
const sunMesh = mkCelestial(tex.sun, 90);
const moonMesh = mkCelestial(tex.moon, 70);

const stars = (() => {
  const n = 1400, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x, y, z, l;
    do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 0.01);
    l = 440 / Math.sqrt(l);
    p.set([x * l, y * l, z * l], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const s = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  s.renderOrder = -9; s.frustumCulled = false; scene.add(s);
  return s;
})();

// Volumetric clouds (js/clouds.js): raymarched cumulus that drift with the wind.
const { mesh: clouds, uniforms: cloudU } = createClouds();
scene.add(clouds);

const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.castShadow = settings.shadows;
sun.shadow.mapSize.set(2048, 2048);
const SHADOW_EXTENT = 56;
Object.assign(sun.shadow.camera, { left: -SHADOW_EXTENT, right: SHADOW_EXTENT, top: SHADOW_EXTENT, bottom: -SHADOW_EXTENT, near: 1, far: 500 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.035;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x6b5a45, 0.5);
const ambient = new THREE.AmbientLight(0xffffff, 0.08);
scene.add(hemi, ambient);

const sunDir = new THREE.Vector3(), lightDir = new THREE.Vector3(), fogColor = new THREE.Color(), tmpColor = new THREE.Color();
const shadowBasis = new THREE.Matrix4(), shadowInv = new THREE.Matrix4(), shadowCenter = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0), ORIGIN = new THREE.Vector3();
let dayLevel = 1;

const OVERCAST = C(0x7d8794), OVERCAST_HORIZON = C(0x9aa3ad), FLASH = C(0xdfe6ff);

function updateSky(eye, now) {
  const theta = timeOfDay * Math.PI * 2;
  sunDir.set(Math.cos(theta), Math.sin(theta), 0.32).normalize();
  const e = sunDir.y;
  dayLevel = smoothstep(-0.18, 0.22, e);
  const rain = weather ? weather.rain : 0, flash = weather ? weather.flash : 0;
  const sunset = Math.max(0, 1 - Math.abs(e + 0.03) / 0.3) * (1 - rain * 0.8);
  skyUniforms.uZenith.value.lerpColors(NIGHT_ZENITH, DAY_ZENITH, dayLevel);
  const hor = skyUniforms.uHorizon.value.lerpColors(NIGHT_HORIZON, DAY_HORIZON, dayLevel);
  // Rain greys the sky over; lightning lights it up for an instant.
  if (rain > 0.001) {
    skyUniforms.uZenith.value.lerp(tmpColor.copy(OVERCAST).multiplyScalar(0.12 + 0.62 * dayLevel), rain * 0.85);
    hor.lerp(tmpColor.copy(OVERCAST_HORIZON).multiplyScalar(0.12 + 0.7 * dayLevel), rain * 0.85);
  }
  if (flash > 0.001) { skyUniforms.uZenith.value.lerp(FLASH, flash * 0.6); hor.lerp(FLASH, flash * 0.5); }
  // (uGround is set to the fog colour below, so the sky under the horizon matches fogged terrain.)
  skyUniforms.uSunDir.value.copy(sunDir);
  skyUniforms.uSunsetAmt.value = sunset;
  fogColor.copy(hor).lerp(SUNSET, sunset * 0.25);
  airFog.color.copy(fogColor);
  skyUniforms.uGround.value.copy(fogColor);
  // Chunks are drawn out to a circle about renderDistance chunks wide; the nearest gap at its edge
  // can be ~0.9 of that away, so the fog is total by then. Rain pulls it in.
  airFog.far = world.renderDistance * 16 * 0.88 * (1 - rain * 0.45);
  airFog.near = airFog.far * 0.35;
  waterFog.color.setRGB(0.03, 0.1, 0.26).multiplyScalar(0.25 + 0.75 * dayLevel);
  renderer.setClearColor(fogColor);

  skyDome.position.copy(eye);
  stars.position.copy(eye);
  stars.rotation.set(0, 0, theta);
  stars.material.opacity = Math.pow(1 - dayLevel, 2) * 0.9 * (1 - rain);
  sunMesh.position.copy(eye).addScaledVector(sunDir, 400); sunMesh.lookAt(eye);
  sunMesh.material.opacity = smoothstep(-0.12, 0.02, e) * (1 - rain * 0.92);
  moonMesh.position.copy(eye).addScaledVector(sunDir, -400); moonMesh.lookAt(eye);
  moonMesh.material.opacity = smoothstep(-0.12, 0.02, -e) * (1 - rain * 0.92);

  clouds.visible = settings.clouds;
  if (clouds.visible) {
    clouds.position.copy(eye);
    cloudU.uEye.value.copy(eye);
    cloudU.uTime.value = now / 1000;
    // Lit by the sun by day (warm when low), faintly by the moon at night; rain thickens and greys them.
    const moon = smoothstep(-0.05, -0.3, e);
    if (e > -0.05) cloudU.uSunDir.value.copy(sunDir); else cloudU.uSunDir.value.copy(sunDir).negate();
    cloudU.uSunCol.value.setRGB(1, 0.97, 0.92).lerp(SUNSET, sunset * 0.75)
      .multiplyScalar(1.15 * smoothstep(-0.06, 0.1, e) * (1 - rain * 0.75))
      .add(tmpColor.setRGB(0.12, 0.15, 0.24).multiplyScalar(moon * (1 - rain)));
    cloudU.uAmbTop.value.copy(skyUniforms.uZenith.value).lerp(hor, 0.4).multiplyScalar(1.25).addScalar(flash * 0.8);
    cloudU.uAmbBottom.value.copy(hor).multiplyScalar(0.62).lerp(tmpColor.copy(SUNSET).multiplyScalar(0.4), sunset * 0.3).addScalar(flash * 0.6);
    cloudU.uHorizon.value.copy(fogColor);
    cloudU.uCoverage.value = 0.36 + rain * 0.5;
    cloudU.uDensity.value = 1 + rain * 1.5;
  }

  if (e > -0.03) {
    lightDir.copy(sunDir);
    sun.intensity = 0.95 * smoothstep(-0.03, 0.14, e);
    sun.color.setRGB(1, 0.62, 0.38).lerp(tmpColor.setRGB(1, 0.95, 0.86), smoothstep(0.02, 0.35, e));
  } else {
    lightDir.copy(sunDir).negate();
    sun.intensity = 0.24 * smoothstep(0.03, 0.2, -e);
    sun.color.setRGB(0.6, 0.7, 1.0);
  }
  sun.intensity *= 1 - rain * 0.7;
  hemi.intensity = (0.12 + 0.5 * dayLevel) * (1 - rain * 0.3) + flash * 0.9;
  hemi.color.setRGB(0.3, 0.36, 0.6).lerp(tmpColor.setRGB(0.78, 0.87, 1.0), dayLevel);
  hemi.groundColor.setRGB(0.12, 0.1, 0.1).lerp(tmpColor.setRGB(0.45, 0.38, 0.3), dayLevel);
  ambient.intensity = 0.05 + 0.06 * dayLevel;

  const texel = (2 * SHADOW_EXTENT) / sun.shadow.mapSize.x;
  shadowBasis.lookAt(lightDir, ORIGIN, UP);
  shadowInv.copy(shadowBasis).transpose();
  shadowCenter.copy(eye).applyMatrix4(shadowInv);
  shadowCenter.x = Math.round(shadowCenter.x / texel) * texel;
  shadowCenter.y = Math.round(shadowCenter.y / texel) * texel;
  shadowCenter.applyMatrix4(shadowBasis);
  sun.target.position.copy(shadowCenter);
  sun.position.copy(shadowCenter).addScaledVector(lightDir, 220);
  sun.target.updateMatrixWorld();
}

// ---------------------------------------------------------------------------
// Selection outline & crack overlay
// ---------------------------------------------------------------------------
const selection = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6 }));
selection.visible = false;
scene.add(selection);
const crackMat = new THREE.MeshBasicMaterial({ map: tex.cracks[0], transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
const crackMesh = new THREE.Mesh(new THREE.BoxGeometry(1.002, 1.002, 1.002), crackMat);
crackMesh.visible = false;
crackMesh.renderOrder = 4;
scene.add(crackMesh);

// ---------------------------------------------------------------------------
// Viewmodel: arm + held block / flat item sprite
// ---------------------------------------------------------------------------
const handAmb = new THREE.AmbientLight(0xffffff, 0.6);
const handSun = new THREE.DirectionalLight(0xffffff, 0.9);
handSun.position.set(-0.5, 1, 0.7);
handScene.add(handAmb, handSun);
const viewmodel = new THREE.Group();
handScene.add(viewmodel);

const heldGeo = new THREE.BoxGeometry(1, 1, 1);
const heldBaseUV = heldGeo.attributes.uv.array.slice();
const heldMat = new THREE.MeshLambertMaterial({ map: tex.atlas, transparent: true, alphaTest: 0.08 });
const heldBlock = new THREE.Mesh(heldGeo, heldMat);

function setBlockUVs(geo, id) {
  const b = BLOCKS[id], uv = geo.attributes.uv;
  const tiles = [b.side, b.side, b.top, b.bottom, b.front ?? b.side, b.side];
  for (let f = 0; f < 6; f++) {
    const t = tiles[f];
    const u0 = TILE_UV[t * 4], v0 = TILE_UV[t * 4 + 1], u1 = TILE_UV[t * 4 + 2], v1 = TILE_UV[t * 4 + 3];
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      uv.setXY(k, lerp(u0, u1, heldBaseUV[k * 2]), lerp(v0, v1, heldBaseUV[k * 2 + 1]));
    }
  }
  uv.needsUpdate = true;
}

// The player's skin: one 64x64 canvas, shared by the first-person arm and the third-person model.
const mySkinCanvas = defaultSkin(profile.color);
const mySkinTex = makeSkinTexture(mySkinCanvas);
function refreshMySkin() { mySkinTex.needsUpdate = true; if (selfAvatar) selfAvatar.texture.needsUpdate = true; }
/** Puts on the skin the profile says to wear (or the default outfit in the player's colour). */
async function applyMySkin() {
  const c = profile.skinId && profile.skin ? await loadSkinCanvas(profile.skin) : null;
  const g = mySkinCanvas.getContext('2d');
  g.clearRect(0, 0, SKIN_W, SKIN_H);
  g.drawImage(c || defaultSkin(profile.color), 0, 0);
  refreshMySkin();
}
applyMySkin();

// The arm is a 4x4x12 "pixel" limb (1 px = 0.05 units), painted with the right arm of the skin.
// Held things are sized against it (a tool's 2 px handle is about half the fist's width) and hang
// from `hand`, a point inside the fist.
const PX = 0.05;
const arm = new THREE.Group();
const armMesh = buildFirstPersonArm(mySkinTex, PX);
armMesh.position.z = -0.41 + 6 * PX; // the fist ends where the old hand did
arm.add(armMesh);
const ARM_POS = [0.2, -0.36, 0.34];
arm.position.set(...ARM_POS);
arm.rotation.set(0.32, 0.42, 0);
viewmodel.add(arm);
const hand = new THREE.Group();
hand.position.set(0, 0.02, -0.33);
arm.add(hand);

// Held 3D sprite (tools, food, eggs, plants): pivot -> tilt -> offset -> mesh.
const itemMat = new THREE.MeshLambertMaterial({ map: tex.atlas, alphaTest: 0.5, vertexColors: true });
const heldItem = new THREE.Mesh(itemGeometry(tex.atlasCanvas, 0), itemMat);
const itemOffset = new THREE.Group(); itemOffset.add(heldItem);
const itemTilt = new THREE.Group(); itemTilt.add(itemOffset);
const itemPivot = new THREE.Group(); itemPivot.add(itemTilt);
// The wrist: tools hang from it so a swing can snap the head forward like a real chop. It turns
// in the tool's own plane (about the sprite's face normal), so the head arcs forward and down
// toward the crosshair while its face stays in view; chopAxis is set whenever a tool is equipped.
const wrist = new THREE.Group();
hand.add(wrist, heldBlock);
wrist.add(itemPivot);
const chopAxis = new THREE.Vector3(0, 0, 1);

/**
 * How each kind of item is held. Tools are gripped by the handle in the fist (the arm comes in a
 * little toward the centre so the whole tool is in view): the handle leans up and away, the head
 * arches across the top with its blade turned toward you, and the sprite is angled so its pixel
 * edges show it is solid. Food, eggs and plants sit up in front of the fist.
 */
const HOLD = {
  tool: { mount: 'hand', arm: true, armPos: [0.14, -0.32, 0.3], grip: [3, 12], tilt: 0, rot: [0.652, 1.512, 0.147], pos: [-0.04, 0.06, 0], scale: 0.52 },
  item: { mount: 'hand', arm: true, grip: [8, 14], tilt: 0, rot: [-0.35, -0.45, 0.1], pos: [0, 0.07, -0.04], scale: 7 * PX },
};
let lagYaw = 0, lagPitch = 0;
let heldId = -1, heldTool = false;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const AXE_TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 1, 0).normalize(), Math.PI);

function refreshHeld() {
  const s = inventory.slots[selected];
  const id = s ? s.id : 0;
  if (id === heldId) return;
  heldId = id;
  heldBlock.visible = itemPivot.visible = false;
  arm.visible = true;
  arm.position.set(...ARM_POS);
  heldTool = false;
  if (!id) return;
  const it = ITEMS[id];
  if (it.flat) {
    const h = it.tool || id === I.STICK ? HOLD.tool : HOLD.item;
    (h.mount === 'view' ? viewmodel : wrist).add(itemPivot);
    heldTool = h === HOLD.tool;
    arm.visible = h.arm;
    if (h.armPos) arm.position.set(...h.armPos);
    heldItem.geometry = itemGeometry(tex.atlasCanvas, it.tile);
    itemOffset.position.set(0.5 - (h.grip[0] + 0.5) / 16, (h.grip[1] + 0.5) / 16 - 0.5, 0);
    itemTilt.quaternion.setFromAxisAngle(Z_AXIS, h.tilt);
    // Tools are held with the pick's crescent toward you; an axe turns over so its cutting edge
    // faces away, toward what it chops (a half turn about the handle mirrors the head across it).
    if (it.tool && it.tool.type === 'axe') itemTilt.quaternion.multiply(AXE_TURN);
    itemPivot.rotation.set(h.rot[0], h.rot[1], h.rot[2], 'YXZ');
    itemPivot.position.set(...h.pos);
    itemPivot.scale.setScalar(h.scale);
    itemPivot.visible = true;
    if (heldTool) {
      // Pick the turning direction that sends the head away from the camera (forward).
      chopAxis.set(0, 0, 1).applyQuaternion(itemPivot.quaternion);
      const head = new THREE.Vector3(1, 1, 0).normalize().applyAxisAngle(new THREE.Vector3(0, 0, 1), h.tilt).applyQuaternion(itemPivot.quaternion);
      const fwd = head.clone().applyAxisAngle(chopAxis, 0.2).applyQuaternion(arm.quaternion).z;
      if (fwd > head.clone().applyQuaternion(arm.quaternion).z) chopAxis.negate();
    }
  } else {
    setBlockUVs(heldGeo, id);
    // A block rests on top of the fist, turned so two faces show.
    heldBlock.scale.setScalar(4.4 * PX);
    heldBlock.position.set(0, 0.17, -0.03);
    heldBlock.rotation.set(-0.32, -0.42 + Math.PI / 4, 0, 'YXZ');
    heldBlock.visible = true;
  }
}

// Held items on player models (third person and other players): tools gripped by the handle and
// pointing forward, food and plants held up in the palm, blocks carried in the hand.
const avatarItemMat = new THREE.MeshLambertMaterial({ map: tex.atlas, alphaTest: 0.5, side: THREE.DoubleSide, vertexColors: true });
Avatar.makeHeld = (id) => {
  const it = ITEMS[id];
  if (!it) return null;
  const outer = new THREE.Group();
  if (it.flat) {
    const tool = !!it.tool || id === I.STICK;
    const mesh = new THREE.Mesh(itemGeometry(tex.atlasCanvas, it.tile), avatarItemMat.clone());
    mesh.castShadow = true;
    const grip = tool ? [3, 12] : [8, 14];
    mesh.position.set(0.5 - (grip[0] + 0.5) / 16, (grip[1] + 0.5) / 16 - 0.5, 0);
    const tilt = new THREE.Group();
    if (it.tool && it.tool.type === 'axe') {
      // Turn the axe over its handle so the cutting edge leads (forward and down), as in first person.
      const turn = new THREE.Group(); turn.quaternion.copy(AXE_TURN); turn.add(mesh); tilt.add(turn);
    } else tilt.add(mesh);
    // The sprite stands in the arm's side plane; its handle-to-head diagonal points forward and up.
    tilt.rotation.set(0, -Math.PI / 2, 0);
    outer.add(tilt);
    outer.scale.setScalar(tool ? 0.78 : 0.45);
    outer.rotation.x = tool ? 0.55 : 0.2; // tip the head forward, like a real grip
  } else {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    setBlockUVs(geo, id);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex.atlas, alphaTest: 0.1, transparent: true }));
    mesh.castShadow = true;
    mesh.scale.setScalar(0.26);
    mesh.position.set(0, -0.05, 0.12);
    mesh.rotation.y = Math.PI / 4;
    outer.add(mesh);
  }
  return outer;
};

// ---------------------------------------------------------------------------
// State & inventory
// ---------------------------------------------------------------------------
let state = 'loading'; // loading | title | playing | paused | inventory | chat | dead
let selected = 0;
let equipProg = 1, prevEquip = 1;
let hudHidden = false, showDebug = false, thirdPerson = 0, showList = false; // thirdPerson: 0 first person, 1 behind, 2 facing
let spawn = { x: 0.5, y: 80, z: 0.5 };
const creative = () => gameMode === 'creative';
const holdingTorch = () => inventory.slots[selected]?.id === B.TORCH;

inventory.onChange = () => { if (player) { refreshHeld(); renderHotbar(); } };

function renderHotbar() {
  const use = eating ? eating.ticks / EAT_TICKS : 0;
  hud.renderHotbar(inventory, selected, creative(), use);
}

function selectSlot(i) {
  i = ((i % 9) + 9) % 9;
  if (i !== selected) { equipProg = 0; prevEquip = 0; eating = null; }
  selected = i;
  refreshHeld();
  renderHotbar();
  const s = inventory.slots[selected];
  hud.showItemName(s ? itemName(s.id) : '');
}

function updateModeLabel() {
  const parts = [];
  if (net) parts.push(`${worldName}`);
  parts.push(creative() ? (player?.flying ? 'Creative · Flying' : 'Creative') : 'Survival');
  if (difficulty === 'peaceful') parts.push('Peaceful');
  hud.setMode(parts.join('\n'));
  $('mode').style.whiteSpace = 'pre';
}

const STARTER_CREATIVE = [B.GRASS, B.STONE_BRICKS, B.PLANKS, B.GLASS, B.WOOL_RED, B.POPPY, B.LOG, I.EGG_COW, I.EGG_PIG];

function setGameMode(mode, announce = true) {
  gameMode = mode === 'creative' ? 'creative' : 'survival';
  if (!creative() && player) player.flying = false;
  if (creative() && !inventory.slots.some(Boolean)) STARTER_CREATIVE.forEach((id, i) => { inventory.slots[i] = { id, count: ITEMS[id].stack }; });
  mining = null; eating = null;
  if (entities) entities.creative = creative();
  if (meta) store.updateWorldMeta(meta.id, { mode: gameMode });
  updateModeLabel();
  renderHotbar();
  hud.renderVitals(vitals, creative(), false);
  if (announce) hud.chat(`Game mode set to ${creative() ? 'Creative' : 'Survival'}`, 'sys');
}

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------
const menu = new Menu({
  audio, settings, profile,
  multiplayer: SESSION === 'remote',
  joinCode: JOIN_CODE,
  get worldName() { return worldName; },
  onSettings: () => applySettings(),
  onProfile: () => {
    if (!profile.skinId) applyMySkin();
    if (presenceKey !== `${profile.name}#${profile.tag}`) { presenceKey = `${profile.name}#${profile.tag}`; presence.start(); }
  },
  // Opening this world to friends (pause menu).
  hosting: {
    get active() { return !!host; },
    get code() { return host?.code || ''; },
    get link() { return host ? inviteLink(host.code) : ''; },
    get players() { return host ? host.online.map((p) => p.name) : []; },
    start: () => startHosting(),
    stop: () => stopHosting(),
  },
  friends: {
    me: () => ({ name: profile.name, tag: profile.tag, color: profile.color }),
    check: (f) => checkFriend(f, { name: profile.name, tag: profile.tag, color: profile.color }),
    get online() { return presence.state; },
  },
  onResume: () => resume(),
  onQuit: () => quitToTitle(),
  onRespawn: () => respawn(),
  worldIcon: (w) => worldIcon(w),
});

const ICON_CACHE = {};
function worldIcon(w) {
  const id = w.type === 'flat' ? B.GRASS : [B.GRASS, B.LOG, B.STONE, B.SAND, B.SNOWY_GRASS, B.BIRCH_LOG, B.PUMPKIN][seedFromText(w.seed) % 7];
  return (ICON_CACHE[id] ||= makeBlockIcon(tex.atlasCanvas, BLOCKS[id], 40).toDataURL());
}

// Resource packs (js/packs.js) repaint textures live; the editor (js/packeditor.js) makes them.
const packs = new Packs(tex, () => {
  for (const k of Object.keys(ICON_CACHE)) delete ICON_CACHE[k];
  entities?.itemGeoCache.clear();
  heldId = -1; refreshHeld();
  if (world) renderHotbar();
  if (hud.invOpen) hud.renderInventory();
});
packs.applyAll();
const packEditor = new PackEditor(packs, { audio });
const skinEditor = new SkinEditor({
  audio, profile,
  // Painting the skin you wear shows on your arm and model straight away.
  onPaint: (id, canvas) => {
    if (id !== profile.skinId) return;
    const g = mySkinCanvas.getContext('2d');
    g.clearRect(0, 0, SKIN_W, SKIN_H); g.drawImage(canvas, 0, 0);
    refreshMySkin();
  },
  // Wearing a different skin (or finishing an edit of the worn one) tells the server, too.
  onWear: () => { store.saveProfile(profile); applyMySkin(); if (net) net.send({ t: 'skin', skin: profile.skinId ? profile.skin : null }); },
});
menu.cfg.editSkin = (onClose) => skinEditor.open(onClose);
menu.cfg.packs = packs;
menu.cfg.editPack = (id, onClose) => packEditor.open(id, onClose);

function applySettings() {
  if (world) world.renderDistance = settings.renderDistance;
  sun.castShadow = settings.shadows;
  applyAudio();
  document.documentElement.style.setProperty('--ui-scale', settings.guiScale);
}

// ---------------------------------------------------------------------------
// Pointer lock & state transitions
// ---------------------------------------------------------------------------
const keys = new Set();
const mouse = { left: false, right: false };
let yaw = 0, pitch = 0;
let sprintTap = false, lastWTap = 0, lastSpaceTap = 0, flyTogglePending = false;
let expectUnlock = false;

function setState(s) {
  state = s;
  const inGame = s === 'playing' || s === 'paused' || s === 'inventory' || s === 'chat' || s === 'dead';
  $('hud').classList.toggle('hidden', !inGame || hudHidden);
  $('loading').classList.toggle('hidden', s !== 'loading');
  if (s !== 'playing') { keys.clear(); mouse.left = mouse.right = false; sprintTap = false; mining = null; eating = null; }
  if (s === 'playing') menu.hide();
}

function requestLock() {
  try {
    const p = canvas.requestPointerLock({ unadjustedMovement: true });
    if (p && p.catch) p.catch(() => {
      const p2 = canvas.requestPointerLock();
      if (p2 && p2.catch) p2.catch(() => pause());
    });
  } catch { canvas.requestPointerLock(); }
}

function unlock() {
  if (document.pointerLockElement) { expectUnlock = true; document.exitPointerLock(); }
}

function resume() {
  audio.init();
  menu.hide();
  requestLock();
}

function pause(extra) {
  if (state === 'dead' || state === 'title' || state === 'loading') return;
  unlock();
  setState('paused');
  menu.show('pause', extra);
}

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) { setState('playing'); return; }
  if (expectUnlock) { expectUnlock = false; return; }
  if (state === 'playing') pause();
});
document.addEventListener('pointerlockerror', () => { if (state === 'playing' || state === 'paused') pause(); });
canvas.addEventListener('click', () => { if (state === 'paused' && !menu.visible) resume(); });

function openInventory(station = null) {
  if (state !== 'playing') return;
  unlock();
  setState('inventory');
  hud.openInventory({
    inv: inventory, creative: creative(), station: station || (nearCraftingTable() ? 'table' : null),
    selected: () => selected,
    onCraft: (r, n) => { if (n) hud.notify(`Crafted <b>${n * r.n}× ${itemName(r.out)}</b>`, 2000); },
  });
}
function closeInventory() {
  const left = hud.closeInventory();
  for (const s of left) dropStack(s.id, s.count, false, s.dmg);
  setState('paused');
  resume();
}

function openChat(prefix = '') {
  if (state !== 'playing') return;
  unlock();
  setState('chat');
  hud.openChat(prefix);
}
hud.onChatClose = () => { if (state === 'chat') { setState('paused'); resume(); } };
hud.onChatSubmit = (text) => {
  if (text.startsWith('/')) runCommand(text.slice(1));
  else if (net) net.send({ t: 'chat', text });
  else hud.chat([{ text: `<${profile.name}> `, color: profile.color }, { text }]);
};

function nearCraftingTable() {
  if (!player) return false;
  const px = Math.floor(player.pos.x), py = Math.floor(player.pos.y), pz = Math.floor(player.pos.z);
  for (let y = -2; y <= 3; y++) for (let z = -4; z <= 4; z++) for (let x = -4; x <= 4; x++) {
    if (world.getBlock(px + x, py + y, pz + z) === B.CRAFTING_TABLE) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
document.addEventListener('mousemove', (e) => {
  if (state !== 'playing') return;
  if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
  const s = 0.0022 * settings.sensitivity;
  yaw -= e.movementX * s;
  pitch = clamp(pitch - e.movementY * s * (settings.invertY ? -1 : 1), -Math.PI / 2 + 0.001, Math.PI / 2 - 0.001);
});

const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'KeyE', 'KeyQ', 'KeyT', 'Slash', 'Enter', 'F1', 'F3', 'F5', 'Tab']);

document.addEventListener('keydown', (e) => {
  if (state === 'inventory') {
    if (e.code === 'KeyE' || e.code === 'Escape') { e.preventDefault(); closeInventory(); }
    else if (/^Digit[1-9]$/.test(e.code)) { const n = Number(e.code.slice(5)) - 1; if (!hud.hotkey(n)) selectSlot(n); }
    return;
  }
  if (state === 'paused' && e.code === 'Escape' && menu.current === 'pause') { e.preventDefault(); resume(); return; }
  if (state !== 'playing') return;
  if (GAME_KEYS.has(e.code) || /^Digit[1-9]$/.test(e.code) || e.ctrlKey) e.preventDefault();
  if (e.repeat) { keys.add(e.code); return; }
  keys.add(e.code);
  const now = performance.now();
  switch (e.code) {
    case 'KeyW': if (now - lastWTap < 300) sprintTap = true; lastWTap = now; break;
    case 'Space':
      if (creative() && now - lastSpaceTap < 300) { flyTogglePending = true; lastSpaceTap = 0; } else lastSpaceTap = now;
      break;
    case 'KeyE': openInventory(); break;
    case 'KeyQ': dropSelected(e.ctrlKey); break;
    case 'KeyT': case 'Enter': openChat(); break;
    case 'Slash': openChat('/'); break;
    case 'Tab': showList = true; break;
    case 'F1': hudHidden = !hudHidden; $('hud').classList.toggle('hidden', hudHidden); break;
    case 'F3': showDebug = !showDebug; $('debug').style.display = showDebug ? 'block' : 'none'; break;
    case 'F5': thirdPerson = (thirdPerson + 1) % 3; break;
    default: if (/^Digit[1-9]$/.test(e.code)) selectSlot(Number(e.code.slice(5)) - 1);
  }
});
document.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyW') sprintTap = false;
  if (e.code === 'Tab') showList = false;
});
window.addEventListener('blur', () => { keys.clear(); mouse.left = mouse.right = false; showList = false; });
document.addEventListener('wheel', (e) => { if (state === 'playing' && e.deltaY !== 0) selectSlot(selected + (e.deltaY > 0 ? 1 : -1)); }, { passive: true });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

document.addEventListener('mousedown', (e) => {
  if (state !== 'playing') return;
  e.preventDefault();
  const t = pickTarget(false);
  if (e.button === 0) {
    mouse.left = true;
    swing();
    if (t && t.mob) { attack(t.mob); return; }
    if (creative()) { if (t && t.block) breakBlock(t.block); creativeBreakTimer = 5; }
  } else if (e.button === 2) {
    mouse.right = true;
    useItem(t, true);
    placeTimer = 4;
  } else if (e.button === 1) {
    if (t && t.block) pickBlock(BLOCKS[t.block.id].item ?? t.block.id);
  }
});
document.addEventListener('mouseup', (e) => {
  if (e.button === 0) mouse.left = false;
  if (e.button === 2) { mouse.right = false; eating = null; }
});

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------
let mining = null;
let breakCooldown = 0, creativeBreakTimer = 0, placeTimer = 0;
let swinging = false, swingInt = 0, swingProg = 0, prevSwingProg = 0;
let eating = null;
const EAT_TICKS = 32;
let localAction = false;
let harvesting = true; // false while breaking a block the held item can't collect
let hurtTilt = 0, prevHurtTilt = 0;
const camBase = new THREE.Vector3();

function lookDir() {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}
const reach = () => (creative() ? 5 : 4.5);

/** { block, mob } with whichever is nearer (the other null). */
function pickTarget(interpolated) {
  const [dx, dy, dz] = lookDir();
  const o = interpolated ? camBase : { x: player.pos.x, y: player.pos.y + player.eyeHeight, z: player.pos.z };
  const b = raycast(world, o.x, o.y, o.z, dx, dy, dz, reach());
  const m = entities.raycast(o.x, o.y, o.z, dx, dy, dz, Math.min(reach(), creative() ? 5 : 3.5));
  if (m && (!b || m.dist < b.dist)) return { block: null, mob: m.mob };
  return b ? { block: b, mob: null } : null;
}

function swing() {
  if (!swinging || swingInt >= 3 || swingInt < 0) {
    swingInt = -1; swinging = true;
    if (net) net.send({ t: 'swing' });
  }
}

function attack(mob) {
  const tool = ITEMS[inventory.slots[selected]?.id]?.tool;
  const dmg = (tool ? tool.dmg : 2) + (player.sprinting ? 1 : 0) + (player.vel.y < -0.1 ? 1 : 0);
  if (entities.hurt(mob, creative() ? 100 : dmg, player.pos.x, player.pos.z)) {
    audio.whoosh();
    if (tool && !creative()) useTool(tool.type === 'sword' ? 1 : 2);
    vitals.exhaust(0.1);
    if (player.sprinting) { player.sprinting = false; sprintTap = false; }
  }
}

/** Breaks a block as the local player: particles, sound, drops (Survival), network sync. */
function breakBlock(t) {
  const id = world.getBlock(t.x, t.y, t.z);
  if (id === B.AIR || IS_WATER[id]) return;
  if (!creative() && !Number.isFinite(BLOCKS[id].hardness)) return;
  const fill = B.AIR; // water beside the gap flows in by itself
  const held = inventory.slots[selected]?.id || 0;
  harvesting = miningInfo(id, held).drops;
  localAction = true;
  const ok = world.setBlock(t.x, t.y, t.z, fill, 'player');
  localAction = false;
  if (!ok) { harvesting = true; return; }
  afterBreak(t.x, t.y, t.z, id);
  harvesting = true;
  vitals.exhaust(0.005);
  // Tools wear by one use per block that takes any effort; swords by two.
  if (!creative() && ITEMS[held]?.tool && BLOCKS[id].hardness > 0) useTool(ITEMS[held].tool.type === 'sword' ? 2 : 1);
}

/** Wears the held tool; plays a snap and tells the player when it breaks. */
function useTool(n) {
  const s = inventory.slots[selected];
  if (!s || !ITEMS[s.id]?.tool) return;
  const name = itemName(s.id);
  if (inventory.wear(selected, n)) {
    audio.breakBlock('wood', null);
    particles.spawnItemCrumbs(player.pos.x, player.pos.y + player.eyeHeight - 0.3, player.pos.z, ITEMS[s.id].tile, 1);
    hud.notify(`Your <b>${name}</b> broke`, 2500);
  }
}

function afterBreak(x, y, z, id) {
  particles.spawnBreak(x, y, z, id, world.lightAt(x + 0.5, y + 1.5, z + 0.5));
  audio.breakBlock(BLOCKS[id].sound, { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
  if (!creative() && harvesting) for (const [did, n] of blockDrops(id)) entities.dropItem(did, n, x + 0.5, y + 0.4, z + 0.5);
}

function blockedByEntity(x, y, z) {
  const box = new AABB(x, y, z, x + 1, y + 1, z + 1);
  if (box.intersects(player.box())) return true;
  for (const m of entities.mobs) if (!m.dead && !m.spec.flying && box.intersects(m.box())) return true;
  if (remotes) for (const a of remotes.map.values()) {
    if (box.intersects(new AABB(a.target.x - 0.3, a.target.y, a.target.z - 0.3, a.target.x + 0.3, a.target.y + 1.8, a.target.z + 0.3))) return true;
  }
  return false;
}

/** Right click: open crafting table, eat, spawn egg, or place a block. */
function useItem(t, fresh) {
  const s = inventory.slots[selected];
  const tb = t && t.block;
  if (fresh && tb && tb.id === B.CRAFTING_TABLE && !player.crouched) { openInventory('table'); return; }
  if (fresh && tb && tb.id === B.FURNACE && !player.crouched) { openInventory('furnace'); return; }
  if (!s) return;
  // Offer food to an animal: calms bears, grows young, starts courtship.
  if (fresh && t && t.mob && entities.feed(t.mob, s.id)) {
    if (!creative()) inventory.consume(selected);
    swing();
    return;
  }
  const it = ITEMS[s.id];
  if (it.food) {
    if (fresh && (vitals.food < 20 || creative()) && !creative()) eating = { ticks: 0, slot: selected, id: s.id };
    return;
  }
  if (it.bucket) {
    if (fresh) useBucket(it.bucket, tb);
    return;
  }
  if (it.egg) {
    if (!fresh || !tb) return;
    entities.spawnFromEgg(it.egg, tb.x + tb.nx, tb.y + tb.ny, tb.z + tb.nz);
    if (!creative()) inventory.consume(selected);
    swing();
    return;
  }
  if (tb && isBlockItem(s.id)) placeBlock(tb, s.id);
}

/** The first still-water (source) cell along the line of sight, before any solid block. */
function sourceInSight() {
  const [dx, dy, dz] = lookDir();
  const o = { x: player.pos.x, y: player.pos.y + player.eyeHeight, z: player.pos.z };
  const hit = raycast(world, o.x, o.y, o.z, dx, dy, dz, reach());
  const max = hit ? hit.dist : reach();
  for (let d = 0; d <= max; d += 0.05) {
    const x = Math.floor(o.x + dx * d), y = Math.floor(o.y + dy * d), z = Math.floor(o.z + dz * d);
    if (world.getBlock(x, y, z) === B.WATER) return { x, y, z };
  }
  return null;
}

/** Buckets scoop up a source block of water, and pour one out where you aim. */
function useBucket(kind, tb) {
  const swap = (to) => {
    if (creative()) { if (to === I.WATER_BUCKET && inventory.count(to) === 0) inventory.add(to, 1); return; }
    const s = inventory.slots[selected];
    if (s.count > 1) { s.count--; const left = inventory.add(to, 1); if (left) dropStack(to, 1); }
    else inventory.slots[selected] = { id: to, count: 1 };
    inventory.changed();
  };
  if (kind === 'empty') {
    const w = sourceInSight();
    if (!w) return;
    localAction = true;
    const ok = world.setBlock(w.x, w.y, w.z, B.AIR, 'player');
    localAction = false;
    if (!ok) return;
    audio.play('splash', { pos: { x: w.x + 0.5, y: w.y + 0.8, z: w.z + 0.5 }, vol: 0.5 });
    swap(I.WATER_BUCKET);
    swing();
    return;
  }
  if (!tb) return;
  let x = tb.x + tb.nx, y = tb.y + tb.ny, z = tb.z + tb.nz;
  if (BLOCKS[tb.id].replaceable) { x = tb.x; y = tb.y; z = tb.z; }
  if (y < 0 || y >= CHUNK_HEIGHT) return;
  const existing = world.getBlock(x, y, z);
  if (existing === B.WATER || !(waterCanEnter(existing) || IS_WATER[existing])) return;
  localAction = true;
  const ok = world.setBlock(x, y, z, B.WATER, 'player');
  localAction = false;
  if (!ok) return;
  if (existing !== B.AIR && !IS_WATER[existing]) for (const [did, n] of blockDrops(existing)) entities.dropItem(did, n, x + 0.5, y + 0.4, z + 0.5);
  audio.play('splash', { pos: { x: x + 0.5, y: y + 0.5, z: z + 0.5 }, vol: 0.6 });
  swap(I.BUCKET);
  swing();
}

function placeBlock(t, id) {
  let x = t.x + t.nx, y = t.y + t.ny, z = t.z + t.nz;
  if (BLOCKS[t.id].replaceable) { x = t.x; y = t.y; z = t.z; }
  if (y < 0 || y >= CHUNK_HEIGHT) return;
  const existing = world.getBlock(x, y, z);
  if (existing !== B.AIR && !IS_WATER[existing] && !BLOCKS[existing].replaceable) return;
  // A torch put against the side of a solid block hangs on it as a wall torch.
  if (id === B.TORCH && !BLOCKS[t.id].replaceable && t.ny === 0 && OPAQUE[t.id] && !IS_WATER[existing]) id = wallTorchFor(t.nx, t.nz) || id;
  const b = BLOCKS[id];
  if ((b.plant || b.floor) && (IS_WATER[existing] || !canSupportPlant(id, world.getBlock(x, y - 1, z)))) return;
  if (SOLID[id] && blockedByEntity(x, y, z)) return;
  localAction = true;
  const ok = world.setBlock(x, y, z, id, 'player');
  localAction = false;
  if (!ok) return;
  audio.place(b.sound, { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
  swing();
  if (!creative()) inventory.consume(selected);
}

function pickBlock(id) {
  if (!id || !ITEMS[id]) return;
  const hot = inventory.slots.slice(0, 9).findIndex((s) => s && s.id === id);
  if (hot >= 0) { selectSlot(hot); return; }
  if (creative()) {
    inventory.set(selected, { id, count: ITEMS[id].stack });
  } else {
    const j = inventory.slots.findIndex((s, i) => i >= 9 && s && s.id === id);
    if (j < 0) return;
    const a = inventory.slots[selected];
    inventory.slots[selected] = inventory.slots[j];
    inventory.slots[j] = a;
    inventory.changed();
  }
  equipProg = 0; prevEquip = 0;
  hud.showItemName(itemName(id));
}

function dropStack(id, count, thrown = true, dmg = 0) {
  const [dx, dy, dz] = lookDir();
  const e = entities.dropItem(id, count, player.pos.x + dx * 0.3, player.pos.y + player.eyeHeight - 0.3, player.pos.z + dz * 0.3,
    thrown ? dx * 0.3 : 0, thrown ? dy * 0.3 + 0.1 : 0.1, thrown ? dz * 0.3 : 0);
  if (e) { e.pickupDelay = 40; if (dmg) e.dmg = dmg; }
}

function dropSelected(all) {
  const s = inventory.slots[selected];
  if (!s) return;
  const n = all ? s.count : 1;
  dropStack(s.id, n, true, s.dmg);
  if (!creative()) inventory.consume(selected, n);
  swing();
}

function handleInteraction(t) {
  if (breakCooldown > 0) breakCooldown--;
  const tb = t && t.block;
  if (state === 'playing' && mouse.left && !(t && t.mob)) {
    if (creative()) {
      mining = null;
      if (creativeBreakTimer > 0) creativeBreakTimer--;
      else if (tb) { breakBlock(tb); swing(); creativeBreakTimer = 5; }
    } else if (tb) {
      if (!mining || mining.x !== tb.x || mining.y !== tb.y || mining.z !== tb.z || mining.id !== tb.id) mining = { x: tb.x, y: tb.y, z: tb.z, id: tb.id, progress: 0 };
      swing();
      const held = inventory.slots[selected]?.id || 0;
      const mine = miningInfo(tb.id, held);
      if (breakCooldown === 0 && Number.isFinite(mine.time)) {
        let speed = 1;
        if (player.inWater && player.pointInWater(player.pos.x, player.pos.y + player.eyeHeight, player.pos.z)) speed /= 5;
        if (!player.onGround && !player.flying) speed /= 5;
        mining.progress += speed / (Math.max(0.05, mine.time) * 20);
        if (tickCount % 4 === 0) {
          audio.dig(BLOCKS[tb.id].sound, { x: tb.x + 0.5, y: tb.y + 0.5, z: tb.z + 0.5 });
          particles.spawnHit(tb, tb.id, world.lightAt(tb.x + 0.5 + tb.nx, tb.y + 0.5 + tb.ny, tb.z + 0.5 + tb.nz));
        }
        if (mining.progress >= 1) { breakBlock(tb); mining = null; breakCooldown = 5; }
      }
    } else mining = null;
  } else mining = null;

  if (state === 'playing' && mouse.right) {
    if (eating) tickEating();
    else if (placeTimer > 0) placeTimer--;
    else { useItem(t, false); placeTimer = 4; }
  }
}

function tickEating() {
  const s = inventory.slots[selected];
  if (!s || s.id !== eating.id) { eating = null; return; }
  eating.ticks++;
  if (eating.ticks % 4 === 0 && eating.ticks > 6) {
    audio.eat();
    const [dx, , dz] = lookDir();
    particles.spawnItemCrumbs(player.pos.x + dx * 0.4, player.pos.y + player.eyeHeight - 0.25, player.pos.z + dz * 0.4, ITEMS[s.id].tile, world.lightAt(player.pos.x, player.pos.y + 1.6, player.pos.z));
  }
  if (eating.ticks >= EAT_TICKS) {
    const it = ITEMS[s.id];
    vitals.eat(it.food, it.sat);
    inventory.consume(selected);
    audio.burp();
    eating = null;
    placeTimer = 6;
  }
  renderHotbar();
}

// ---------------------------------------------------------------------------
// Damage, death and respawn
// ---------------------------------------------------------------------------
let hurtCount = 0; // tells other players' games to show this player flinch
function onDamaged() {
  hurtCount = (hurtCount + 1) & 0xffff;
  if (selfAvatar) selfAvatar.hurt();
  audio.hurt();
  hud.hurtFlash();
  hurtTilt = 1;
  if (vitals.dead) die();
}

function hurtPlayer(n, cause, from) {
  if (creative() || vitals.dead || state === 'loading') return false;
  if (!vitals.damage(n, cause)) return false;
  if (from) player.knockback(player.pos.x - from.x, player.pos.z - from.z, 0.4);
  onDamaged();
  return true;
}

function die() {
  for (const s of inventory.drain()) {
    const e = entities.dropItem(s.id, s.count, player.pos.x, player.pos.y + 1, player.pos.z, (Math.random() - 0.5) * 0.4, 0.3, (Math.random() - 0.5) * 0.4);
    if (e && s.dmg) e.dmg = s.dmg;
  }
  const msg = `${profile.name} ${vitals.lastCause}`;
  hud.chat(msg, 'sys');
  if (net) net.send({ t: 'chat', text: `* ${vitals.lastCause}` });
  unlock();
  setState('dead');
  menu.show('death', { cause: msg });
}

function respawn() {
  vitals.reset();
  player.setPosition(spawn.x, spawn.y, spawn.z);
  player.flying = false;
  hud.renderVitals(vitals, creative(), false);
  resume();
}

// ---------------------------------------------------------------------------
// Chat commands
// ---------------------------------------------------------------------------
const TIME_NAMES = { day: 1000, noon: 6000, sunset: 12000, night: 13000, midnight: 18000, sunrise: 23000 };
const findItem = (q) => {
  q = q.toLowerCase().replace(/_/g, ' ');
  if (/^\d+$/.test(q)) return ITEMS[Number(q)] ? Number(q) : null;
  const exact = ITEMS.find((it) => it && it.name.toLowerCase() === q);
  if (exact) return exact.id;
  const part = ITEMS.find((it) => it && it.name.toLowerCase().includes(q));
  return part ? part.id : null;
};

function setTime(t, broadcast = true) {
  timeOfDay = ((t % 1) + 1) % 1;
  if (net && broadcast) net.send({ t: 'settime', time: timeOfDay });
}

function runCommand(line) {
  const [cmd, ...args] = line.trim().split(/\s+/);
  const ok = (m) => hud.chat(m, 'sys');
  const err = (m) => hud.chat(m, 'err');
  switch ((cmd || '').toLowerCase()) {
    case 'help':
      ok('Commands: /gamemode <survival|creative>, /time set <day|noon|night|midnight|0-24000>, /time query, /tp <x> <y> <z>, /spawn, /setspawn, /give <item> [count], /summon <creature> [variant], /weather <clear|rain|thunder> [seconds], /kill, /heal, /feed, /clear, /difficulty <peaceful|normal>, /seed, /list');
      break;
    case 'gamemode': case 'gm': {
      const m = (args[0] || '').toLowerCase();
      if (['c', 'creative', '1'].includes(m)) setGameMode('creative');
      else if (['s', 'survival', '0'].includes(m)) setGameMode('survival');
      else err('Usage: /gamemode <survival|creative>');
      break;
    }
    case 'time': {
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'query') { ok(`Time is ${Math.round(timeOfDay * 24000)} (${Math.floor((timeOfDay * 24 + 6) % 24)}:00)`); break; }
      const v = (args[1] || '').toLowerCase();
      const ticks = TIME_NAMES[v] ?? (Number.isFinite(Number(v)) && v !== '' ? Number(v) : null);
      if ((sub === 'set' || sub === 'add') && ticks !== null) {
        setTime(sub === 'add' ? timeOfDay + ticks / 24000 : ticks / 24000);
        ok(`Set the time to ${Math.round(timeOfDay * 24000)}`);
      } else err('Usage: /time set <day|noon|night|midnight|0-24000>');
      break;
    }
    case 'tp': case 'teleport': {
      if (args.length < 3) { err('Usage: /tp <x> <y> <z> (~ for relative)'); break; }
      const base = [player.pos.x, player.pos.y, player.pos.z];
      const v = args.slice(0, 3).map((a, i) => (a.startsWith('~') ? base[i] + (Number(a.slice(1)) || 0) : Number(a)));
      if (v.some((n) => !Number.isFinite(n))) { err('Coordinates must be numbers'); break; }
      player.setPosition(v[0], clamp(v[1], 1, 200), v[2]);
      ok(`Teleported to ${v.map((n) => n.toFixed(1)).join(' ')}`);
      break;
    }
    case 'spawn': player.setPosition(spawn.x, spawn.y, spawn.z); ok('Teleported to spawn'); break;
    case 'setspawn': spawn = { x: player.pos.x, y: player.pos.y, z: player.pos.z }; ok('Spawn point set'); break;
    case 'give': {
      const n = Number(args[args.length - 1]);
      const hasCount = args.length > 1 && Number.isFinite(n);
      const id = findItem((hasCount ? args.slice(0, -1) : args).join(' '));
      if (!id) { err('Unknown item. Try /give stone_bricks 64'); break; }
      const count = clamp(hasCount ? Math.floor(n) : 1, 1, 64 * 36);
      const left = inventory.add(id, count);
      if (left) dropStack(id, left, false);
      ok(`Gave ${count}× ${itemName(id)}`);
      break;
    }
    case 'summon': {
      const type = (args[0] || '').toLowerCase();
      if (!SPECIES[type]) { err(`Usage: /summon <${SPECIES_NAMES.join('|')}> [variant]`); break; }
      let v = null;
      if (args[1]) { const k = SPECIES[type].variants.findIndex((x) => x.name.toLowerCase().startsWith(args[1].toLowerCase())); if (k >= 0) v = k; }
      const [dx, , dz] = lookDir();
      const m = entities.spawn(type, player.pos.x + dx * 3, player.pos.y + (type === 'butterfly' ? 1.5 : 0.2), player.pos.z + dz * 3, v);
      if (m) m.home = { x: m.pos.x, y: m.pos.y, z: m.pos.z };
      if (m) ok(`Summoned a ${m.name}`);
      break;
    }
    case 'kill': if (creative()) err('You are in Creative mode'); else { vitals.damage(999, 'gave up', true); onDamaged(); } break;
    case 'heal': vitals.heal(20); ok('Healed'); break;
    case 'feed': vitals.food = 20; vitals.sat = 10; ok('Fed'); break;
    case 'clear': inventory.clear(); ok('Inventory cleared'); break;
    case 'difficulty': {
      const d = (args[0] || '').toLowerCase();
      if (d !== 'peaceful' && d !== 'normal') { err('Usage: /difficulty <peaceful|normal>'); break; }
      difficulty = d; entities.difficulty = d;
      if (meta) store.updateWorldMeta(meta.id, { difficulty: d });
      updateModeLabel();
      ok(`Difficulty set to ${d}`);
      break;
    }
    case 'weather': {
      const k = (args[0] || '').toLowerCase();
      if (!['clear', 'rain', 'thunder'].includes(k)) { err(`Usage: /weather <clear|rain|thunder> [seconds]. It is ${weather.kind === 'clear' ? 'clear' : weather.kind === 'rain' ? 'raining' : 'storming'} now.`); break; }
      const secs = clamp(Number(args[1]) || 300, 10, 86400);
      weather.set(k, secs);
      ok(`Weather set to ${k} for ${Math.round(secs / 60) || 1} minute${secs >= 120 ? 's' : ''}${net ? ' (just for you)' : ''}`);
      break;
    }
    case 'seed': ok(`Seed: ${meta ? meta.seed : welcomeSeed}`); break;
    case 'list': ok(`Online: ${[profile.name, ...(remotes ? remotes.list().map((p) => p.name) : [])].join(', ')}`); break;
    default: err(`Unknown command "/${cmd}". Type /help`);
  }
}

// ---------------------------------------------------------------------------
// Game tick (20 TPS)
// ---------------------------------------------------------------------------
const TICK = 1 / 20;
let tickCount = 0;
let voidTimer = 0;
let ambientTimer = 0;

/** What the ambience needs to know: daylight, height, nearby water and how enclosed the player is. */
function ambientInfo() {
  const px = Math.floor(player.pos.x), py = Math.floor(player.pos.y), pz = Math.floor(player.pos.z);
  let water = 0;
  for (let dx = -8; dx <= 8; dx += 2) for (let dz = -8; dz <= 8; dz += 2) for (let dy = -3; dy <= 1; dy += 2) {
    if (IS_WATER[world.getBlock(px + dx, py + dy, pz + dz)]) water++;
  }
  const light = world.lightAt(player.pos.x, player.pos.y + 1.6, player.pos.z);
  let roofed = false;
  for (let y = py + 2; y < Math.min(py + 32, 127); y++) if (world.isSolidAt(px, y, pz)) { roofed = true; break; }
  const cave = roofed ? Math.max(0, Math.min(1, (0.6 - light) / 0.35)) : 0;
  const wet = weather ? weather.rain : 0, snowing = weather ? weather.snowy : 0;
  // Leaves around and above: how wooded it is (for rustling canopies, owls and birdsong).
  let leaves = 0;
  for (let dx = -10; dx <= 10; dx += 3) for (let dz = -10; dz <= 10; dz += 3) for (let dy = 2; dy <= 10; dy += 2) {
    const id = world.getBlock(px + dx, py + dy, pz + dz);
    if (id === B.LEAVES || id === B.BIRCH_LEAVES || id === B.SPRUCE_LEAVES) leaves++;
  }
  const submerged = player.pointInWater(player.pos.x, player.pos.y + player.eyeHeight, player.pos.z) ? 1 : 0;
  return { day: dayLevel, altitude: player.pos.y, underground: light < 0.5 && roofed, water: Math.min(1, water / 25), cave,
    rain: wet * (1 - snowing), snow: wet * snowing, storm: weather ? weather.storm : 0, roofed, trees: Math.min(1, leaves / 30), submerged };
}

function gameTick() {
  tickCount++;
  const playing = state === 'playing';
  const k = (c) => playing && keys.has(c);
  const input = {
    forward: (k('KeyW') ? 1 : 0) - (k('KeyS') ? 1 : 0),
    strafe: (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0),
    jump: k('Space'),
    sneak: k('ShiftLeft') || k('ShiftRight'),
    sprint: k('ControlLeft') || k('ControlRight') || (playing && sprintTap),
    noSprint: !creative() && vitals.food <= 6 || !!eating,
    yaw, creative: creative(), autoJump: settings.autoJump, toggleFly: flyTogglePending,
  };
  if (eating) { input.forward *= 0.3; input.strafe *= 0.3; }
  flyTogglePending = false;
  const wasFlying = player.flying;
  const prevX = player.pos.x, prevZ = player.pos.z;
  const ev = state === 'dead' ? { steps: [] } : player.tick(input);
  if (wasFlying !== player.flying) updateModeLabel();

  for (const id of ev.steps) audio.step(BLOCKS[id]?.sound, 1);
  if (ev.land) audio.step(BLOCKS[ev.land.id]?.sound, Math.min(1.6, 0.8 + ev.land.dist * 0.15), 0.8);
  if (ev.splash) audio.splash(ev.splash);
  if (ev.swim) audio.swim();
  bodyEffects(ev);

  // --- survival
  const eyeInWater = player.pointInWater(player.pos.x, player.pos.y + player.eyeHeight, player.pos.z);
  audio.setUnderwater(eyeInWater && state !== 'dead' ? 1 : 0);
  if (!creative() && state !== 'dead') {
    const moved = Math.hypot(player.pos.x - prevX, player.pos.z - prevZ);
    if (player.sprinting) vitals.exhaust(0.1 * moved);
    if (player.inWater) vitals.exhaust(0.01 * moved);
    if (ev.jump) vitals.exhaust(player.sprinting ? 0.2 : 0.05);
    if (ev.land) {
      const d = fallDamage(ev.land.dist, ev.land.id === B.HAY);
      if (d > 0 && vitals.damage(d, ev.land.dist > 12 ? 'fell from a high place' : 'hit the ground too hard', true)) onDamaged();
    }
    const r = vitals.tick({ headInWater: eyeInWater, peaceful: difficulty === 'peaceful' });
    if (r.damaged) onDamaged();
    if (player.pos.y < -40 && ++voidTimer % 10 === 0 && vitals.damage(4, 'fell out of the world', true)) onDamaged();
  } else if (!creative()) { /* dead */ } else {
    vitals.air = vitals.maxAir;
    if (player.pos.y < -48) player.setPosition(spawn.x, spawn.y, spawn.z);
  }

  if (state !== 'dead') handleInteraction(pickTarget(false));
  worldEffects();

  // --- entities
  entities.player = {
    pos: player.pos, crouched: player.crouched, alive: state !== 'dead', sprinting: player.sprinting,
    eye: player.eyeHeight, held: inventory.slots[selected]?.id || 0,
  };
  entities.heldLight = holdingTorch() ? player.pos : null;
  entities.isNight = dayLevel < 0.25;
  entities.dayLevel = dayLevel;
  entities.rain = weather ? weather.rain : 0;
  entities.tick();
  world.tickFluids();

  prevSwingProg = swingProg;
  if (swinging) { swingInt++; if (swingInt >= 6) { swingInt = 0; swinging = false; } } else swingInt = 0;
  swingProg = swingInt / 6;
  prevEquip = equipProg;
  equipProg = Math.min(1, equipProg + 0.25);
  prevHurtTilt = hurtTilt;
  hurtTilt = Math.max(0, hurtTilt - 0.12);

  timeOfDay = (timeOfDay + TICK / DAY_LENGTH) % 1;
  if (++ambientTimer >= 20) {
    ambientTimer = 0;
    musicInfo = ambientInfo();
    audio.ambient(musicInfo);
  }

  if (net) net.sendPos({ x: +player.pos.x.toFixed(2), y: +player.pos.y.toFixed(2), z: +player.pos.z.toFixed(2), yaw: +yaw.toFixed(3), pitch: +pitch.toFixed(3), sneak: player.crouched, held: inventory.slots[selected]?.id || 0, swim: player.inWater && !player.onGround, hurt: hurtCount });
  if (tickCount % 600 === 0) saveGame();
}

// ---------------------------------------------------------------------------
// Little effects: dust, splashes, bubbles, torch flames, fireflies
// ---------------------------------------------------------------------------
let landT = 1, prevLandT = 1, landAmt = 0; // landing dip: progress 0..1 and depth

function bodyEffects(ev) {
  const p = player.pos, lt = () => Math.max(world.lightAt(p.x, p.y + 0.5, p.z), world.blockLightAt(p.x, p.y + 0.5, p.z));
  const below = () => world.getBlock(Math.floor(p.x), Math.floor(p.y - 0.2), Math.floor(p.z));
  // Sprinting kicks up the ground; a hard landing throws up a ring of it and dips the view.
  if (player.sprinting && player.onGround && !player.inWater && tickCount % 2 === 0) particles.spawnDust(p.x, p.y, p.z, below(), lt(), 1, 0.7);
  if (ev.land && ev.land.dist > 1.2 && !player.inWater) {
    particles.spawnDust(p.x, p.y, p.z, ev.land.id, lt(), Math.min(14, 3 + Math.floor(ev.land.dist * 1.5)), 1);
    landAmt = Math.min(1, ev.land.dist * 0.08); landT = prevLandT = 0;
  }
  if (ev.splash) {
    const sy = Math.floor(p.y) + 0.9;
    particles.spawnSplash(p.x, sy, p.z, lt(), Math.min(24, 6 + Math.floor(ev.splash * 8)), Math.min(1.6, 0.6 + ev.splash * 0.4));
  }
  // Breath bubbles while the head is under water.
  if (player.pointInWater(p.x, p.y + player.eyeHeight, p.z) && tickCount % 9 === 0) {
    const [dx, , dz] = lookDir();
    particles.spawnBubble(p.x + dx * 0.35, p.y + player.eyeHeight - 0.15, p.z + dz * 0.35, lt());
  }
  prevLandT = landT;
  landT = Math.min(1, landT + 0.13);
}

function worldEffects() {
  const p = player.pos;
  // Torches flicker and smoke.
  if (world.torches.size && tickCount % 2 === 0) {
    for (const t of world.lightsNear(Math.floor(p.x) >> 4, Math.floor(p.z) >> 4)) {
      if (Math.abs(t.x - p.x) > 24 || Math.abs(t.z - p.z) > 24 || Math.abs(t.y - p.y) > 16) continue;
      if (!BLOCKS[t.id].torch) {
        // Glowcaps and sunstone give off the odd drifting mote.
        if (Math.random() < 0.025) particles.spawnSmoke(t.x + Math.random(), t.y + 0.3 + Math.random() * 0.6, t.z + Math.random(), 1, 0.025);
        continue;
      }
      const f = torchFlame(t.id);
      if (Math.random() < 0.5) particles.spawnFlame(t.x + f[0], t.y + f[1], t.z + f[2]);
      if (Math.random() < 0.05) particles.spawnSmoke(t.x + f[0], t.y + f[1] + 0.2, t.z + f[2], 1, 0.04);
      // A torch close by crackles now and then.
      if (Math.random() < 0.02 && Math.abs(t.x - p.x) < 8 && Math.abs(t.z - p.z) < 8 && Math.abs(t.y - p.y) < 6) {
        audio.play('crackle', { pos: { x: t.x + f[0], y: t.y + f[1], z: t.z + f[2] }, vol: 0.35, vary: 0.1, ref: 1.5, bus: 'ambient' });
      }
    }
  }
  // Fireflies over grass on clear nights.
  if (dayLevel < 0.2 && (!weather || weather.rain < 0.2) && tickCount % 8 === 0 && particles.count(TILE.firefly) < 26) {
    const a = Math.random() * Math.PI * 2, d = 4 + Math.random() * 14;
    const x = Math.floor(p.x + Math.cos(a) * d), z = Math.floor(p.z + Math.sin(a) * d);
    const gy = world.topSolidY(x, z);
    const ground = world.getBlock(x, gy, z);
    const biome = world.biomeAt(x, z);
    if (gy > 0 && ground === B.GRASS && Math.abs(gy - p.y) < 12 && (biome === BIOME.PLAINS || biome === BIOME.FOREST)) {
      particles.spawnFirefly(x + Math.random(), gy + 1.3 + Math.random() * 1.8, z + Math.random());
    }
  }
}

// ---------------------------------------------------------------------------
// Spawn & saving
// ---------------------------------------------------------------------------
function findSpawn() {
  if (world.type === 'flat') { world.ensureChunk(0, 0); return { x: 0.5, y: FLAT_HEIGHT + 1, z: 0.5 }; }
  for (let r = 0; r < 600; r += 4) {
    for (let a = 0; a < 16; a++) {
      const x = Math.round(Math.cos((a / 16) * Math.PI * 2) * r), z = Math.round(Math.sin((a / 16) * Math.PI * 2) * r);
      const h = world.terrainHeight(x, z);
      if (h <= SEA_LEVEL + 2 || h > 80) continue;
      world.ensureChunk(x >> 4, z >> 4);
      let y = CHUNK_HEIGHT - 1;
      while (y > 0 && !SOLID[world.getBlock(x, y, z)]) y--;
      const top = world.getBlock(x, y, z);
      if (top !== B.GRASS && top !== B.SAND && top !== B.SNOWY_GRASS) continue;
      return { x: x + 0.5, y: y + 1, z: z + 0.5 };
    }
  }
  return { x: 0.5, y: CHUNK_HEIGHT - 20, z: 0.5 };
}

function saveGame() {
  if (!meta || !player) return false;
  return store.saveWorldData(meta.id, {
    edits: world.exportEdits(),
    player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw, pitch, flying: player.flying, selected },
    vitals: vitals.toJSON(),
    inventory: inventory.toJSON(),
    time: timeOfDay,
    spawn,
  });
}
window.addEventListener('beforeunload', () => saveGame());
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });

// ---------------------------------------------------------------------------
// Playing with friends without a server: the host's page runs the game server (js/p2p.js), guests
// join with a code, and friends see each other online by friend tag.
// ---------------------------------------------------------------------------
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Opens this singleplayer world to friends. Resolves with the join code (rejects with a reason). */
async function startHosting() {
  if (host) return host.code;
  if (SESSION !== 'local' || !world) throw new Error('Open a singleplayer world first');
  const server = new HostServer({
    host: { name: profile.name, color: profile.color, skin: profile.skinId ? profile.skin : null },
    getWorld: () => ({ seed: meta.seed, type: meta.type, mode: gameMode, time: timeOfDay, edits: world.exportEdits(), name: worldName }),
    onChange: () => menu.refreshHosting?.(),
  });
  const code = await server.start();
  if (host) { server.stop(); return host.code; }
  host = server;
  net = server.client;
  wireNet();
  hud.chat(`Your world is open to friends. Join code: ${code}`, 'sys');
  return code;
}

/** Closes the world to friends again: guests are sent back to their title screen. */
function stopHosting() {
  if (!host) return;
  host.stop();
  host = null;
  net = null;
  if (remotes) for (const id of [...remotes.map.keys()]) remotes.remove(id);
  hud.chat('Your world is closed to friends.', 'sys');
}

/** What friends see when they check on this player. */
const presence = new Presence({
  getMe: () => ({ name: profile.name, tag: profile.tag, color: profile.color }),
  getStatus: () => (world && SESSION !== 'title' && state !== 'title'
    ? { world: worldName, code: host?.code || JOIN_CODE || null, players: 1 + (remotes ? remotes.map.size : 0), mode: gameMode }
    : { world: null }),
  onRequest: (from) => onFriendRequest(from),
});
let presenceKey = `${profile.name}#${profile.tag}`;
presence.start();

/** Someone added this player as a friend: remember them so they can be added back. */
function onFriendRequest(from) {
  if (sameFriend(from, profile)) return;
  if (store.listFriends().some((f) => sameFriend(f, from))) return;
  const reqs = store.listFriendRequests();
  if (reqs.some((r) => sameFriend(r, from))) return;
  reqs.push({ ...from, at: Date.now() });
  store.saveFriendRequests(reqs);
  if (world && SESSION !== 'title') hud.notify(`<b>${escHtml(from.name)}</b> added you as a friend`);
  menu.refreshFriends?.();
}

/** Listens to the game: other players, their blocks, chat and the clock. */
function wireNet() {
  remotes = remotes || new RemotePlayers(scene, world);
  net.on('join', (m) => { remotes.add(m); hud.notify(`<b>${escHtml(m.name)}</b> joined`); audio.blip(); });
  net.on('leave', (m) => remotes.remove(m.id));
  net.on('skin', (m) => remotes.setSkin(m.id, m.skin));
  net.on('pos', (m) => remotes.setPos(m));
  net.on('swing', (m) => remotes.swing(m.id));
  net.on('block', (m) => world.setBlock(m.x, m.y, m.z, m.id, 'remote'));
  net.on('time', (m) => { if (Math.abs(m.time - timeOfDay) > 0.002) timeOfDay = m.time; });
  net.on('chat', (m) => {
    if (m.system) hud.chat(m.text, 'sys');
    else hud.chat([{ text: `<${m.from}> `, color: m.color }, { text: m.text }]);
    if (!m.system) audio.blip();
  });
  net.on('disconnect', () => {
    unlock();
    setState('paused');
    menu.show('message', { title: 'Disconnected', text: JOIN_CODE ? 'The game was closed, or the connection to it was lost.' : 'Lost connection to the server.' });
  });
  net.on('kick', (m) => {
    unlock();
    setState('paused');
    menu.show('message', { title: 'Kicked', text: m.reason || 'You were removed from the server.' });
  });
}

function quitToTitle() {
  saveGame();
  if (net) net.close();
  location.search = '';
}

// ---------------------------------------------------------------------------
// Per-frame updates
// ---------------------------------------------------------------------------
let fovCur = settings.fov;
const camOffset = new THREE.Vector3();

function updateCamera(a, dt) {
  const px = lerp(player.prev.x, player.pos.x, a);
  const py = lerp(player.prev.y, player.pos.y, a);
  const pz = lerp(player.prev.z, player.pos.z, a);
  const eye = lerp(player.prevEye, player.eyeHeight, a);
  // Knees give a little on a hard landing: down quickly, back up softly.
  const lt = lerp(prevLandT, landT, a);
  camBase.set(px, py + eye - Math.sin(Math.sqrt(lt) * Math.PI) * 0.24 * landAmt, pz);
  camera.position.copy(camBase);
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
  const tilt = lerp(prevHurtTilt, hurtTilt, a);
  if (tilt > 0) camera.rotation.z += Math.sin(tilt * Math.PI) * 8 * DEG;
  if (state === 'dead') camera.rotation.z += 40 * DEG;
  if (settings.bobbing && !thirdPerson) {
    const w = lerp(player.prevWalk, player.walkDist, a) * Math.PI;
    const b = lerp(player.prevBob, player.bob, a);
    camera.rotation.z += Math.sin(w) * b * 3 * DEG;
    camera.rotation.x -= Math.abs(Math.cos(w - 0.2) * b) * 5 * DEG;
    camera.translateX(Math.sin(w) * b * 0.5);
    camera.translateY(-Math.abs(Math.cos(w) * b));
  }
  if (thirdPerson) {
    // Behind the player, or in front looking back at them; pulled in when a wall is in the way.
    const [lx, ly, lz] = lookDir();
    const sgn = thirdPerson === 2 ? 1 : -1, dx = lx * sgn, dy = ly * sgn, dz = lz * sgn;
    let d = 4;
    for (let s = 0.2; s <= 4; s += 0.1) {
      if (world.isSolidAt(Math.floor(camBase.x + dx * s), Math.floor(camBase.y + dy * s), Math.floor(camBase.z + dz * s))) { d = Math.max(0.3, s - 0.3); break; }
    }
    camOffset.set(dx * d, dy * d, dz * d);
    camera.position.add(camOffset);
    if (thirdPerson === 2) camera.lookAt(camBase);
  }
  let target = settings.fov;
  if (player.sprinting) target *= 1.15;
  if (player.flying) target *= 1.1;
  if (eating) target *= 0.95;
  fovCur = lerp(fovCur, target, 1 - Math.exp(-dt * 12));
  if (Math.abs(camera.fov - fovCur) > 0.01) { camera.fov = fovCur; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  audio.setListener(camera.position.x, camera.position.y, camera.position.z, yaw, pitch);
}

let poseFreeze = null; // debug: { swing, equip } holds the hand at a point of its animation
function updateViewmodel(a, dt) {
  let sp = swingProg - prevSwingProg;
  if (sp < 0) sp += 1;
  sp = prevSwingProg + sp * a;
  let eq = lerp(prevEquip, equipProg, a);
  if (poseFreeze) { sp = poseFreeze.swing ?? sp; eq = poseFreeze.equip ?? eq; }
  const sq = Math.sqrt(sp);
  const s1 = Math.sin(sq * Math.PI), s2 = Math.sin(sp * Math.PI), s3 = Math.sin(sp * sp * Math.PI);
  const k = 1 - Math.exp(-dt * 14);
  lagYaw = lerp(lagYaw, yaw, k);
  lagPitch = lerp(lagPitch, pitch, k);
  // A tool swing is a chop: the arm sweeps in less and the wrist snaps the head down toward
  // the crosshair, then recovers. An empty hand, block or item keeps the plain punch.
  const reachIn = heldTool ? 0.18 : 0.3, turnIn = heldTool ? 0.25 : 0.45, lift = heldTool ? 0.35 : 0.6;
  viewmodel.position.set(0.4 - reachIn * s1, -0.36 + 0.14 * Math.sin(sq * Math.PI * 2) - (1 - eq) * 0.55, -0.9 - 0.22 * s2);
  viewmodel.rotation.set(-lift * s1 + (lagPitch - pitch) * 0.4, turnIn * s3 + (lagYaw - yaw) * 0.4, 0.3 * s1, 'YXZ');
  // The chop leads with the wrist (sqrt timing: fast strike, slower recovery); equipping a tool
  // brings it up with the head tipped back, settling as it rises.
  wrist.quaternion.setFromAxisAngle(chopAxis, heldTool ? 0.8 * s1 - (1 - eq) * 0.45 : 0);
  if (eating) {
    const e = Math.min(1, eating.ticks / 6);
    viewmodel.position.x = lerp(viewmodel.position.x, 0.12, e);
    viewmodel.position.y = lerp(viewmodel.position.y, -0.3 + Math.abs(Math.sin(performance.now() / 70)) * 0.04, e);
    viewmodel.position.z = lerp(viewmodel.position.z, -0.65, e);
    viewmodel.rotation.y = lerp(viewmodel.rotation.y, 0.6, e);
  }
  if (settings.bobbing) {
    const w = lerp(player.prevWalk, player.walkDist, a) * Math.PI;
    const b = lerp(player.prevBob, player.bob, a);
    viewmodel.position.x += Math.sin(w) * b * 0.5;
    viewmodel.position.y -= Math.abs(Math.cos(w) * b);
    viewmodel.rotation.z += Math.sin(w) * b * 3 * DEG;
    viewmodel.rotation.x += Math.abs(Math.cos(w - 0.2) * b) * 5 * DEG;
  }
  const local = Math.pow(world.lightAt(camBase.x, camBase.y, camBase.z), 2.2);
  const torchL = Math.max(world.blockLightAt(camBase.x, camBase.y, camBase.z) ** 2, holdingTorch() ? 1 : 0);
  const wet = 1 - weather.rain * 0.35;
  handAmb.intensity = (0.22 + 0.5 * dayLevel) * (0.25 + 0.75 * local) * wet + torchL * 0.6 + weather.flash * 0.5;
  handAmb.color.setRGB(1, 1, 1).lerp(tmpColor.setRGB(1, 0.78, 0.5), Math.min(0.7, torchL * 0.7));
  handSun.intensity = (0.15 + 0.85 * dayLevel) * local * wet;
  viewmodel.visible = !thirdPerson && state !== 'dead';
}

function updateSelection(t) {
  const b = t && t.block;
  if (b && !hudHidden) {
    selection.visible = true;
    selection.position.set(b.x + 0.5, b.y + 0.5, b.z + 0.5);
    const plant = BLOCKS[b.id].render === RENDER.CROSS, torch = BLOCKS[b.id].torch;
    selection.scale.set(plant ? 0.7 : torch ? 0.25 : 1, plant ? 0.85 : torch ? 0.65 : 1, plant ? 0.7 : torch ? 0.25 : 1);
    if (plant) selection.position.y = b.y + 0.425;
    if (torch) { const c = torchPoint(b.id, 0, 0.32, 0); selection.position.set(b.x + c[0], b.y + c[1], b.z + c[2]); }
  } else selection.visible = false;
  $('crosshair').classList.toggle('mob', !!(t && t.mob));
  if (mining && mining.progress > 0) {
    crackMesh.visible = true;
    crackMesh.position.set(mining.x + 0.5, mining.y + 0.5, mining.z + 0.5);
    crackMat.map = tex.cracks[Math.min(9, Math.floor(mining.progress * 10))];
  } else crackMesh.visible = false;
}

let fpsFrames = 0, fpsTime = 0, fps = 0, debugTimer = 0, infoTimer = 0;
const FACING = ['north (-Z)', 'east (+X)', 'south (+Z)', 'west (-X)'];
let lastBiome = '', biomeTimer = 0, lastBiomeId = 0;

function updateHudInfo(dt, t) {
  fpsFrames++; fpsTime += dt;
  if (fpsTime >= 0.5) { fps = Math.round(fpsFrames / fpsTime); fpsFrames = 0; fpsTime = 0; }
  const p = player.pos;
  if ((biomeTimer -= dt) <= 0) {
    biomeTimer = 0.5;
    lastBiomeId = world.type === 'flat' ? BIOME.PLAINS : world.biomeAt(Math.floor(p.x), Math.floor(p.z));
    lastBiome = world.type === 'flat' ? 'Superflat' : BIOME_NAMES[lastBiomeId];
  }
  const heading = ((Math.atan2(Math.sin(yaw), -Math.cos(yaw)) / DEG) + 360) % 360;
  hud.updateCompass(heading);
  if ((infoTimer += dt) > 0.1) {
    infoTimer = 0;
    hud.updateInfo({ pos: p, time: timeOfDay, biome: lastBiome, showCoords: settings.showCoords, fps, showFps: settings.showFps, players: net ? 1 + remotes.map.size : null });
  }
  const showAir = !creative() && (vitals.air < vitals.maxAir);
  hud.renderVitals(vitals, creative(), showAir);
  hud.showPlayerList(showList && state === 'playing', net ? `${worldName} — ${1 + remotes.map.size} online` : worldName,
    [{ name: profile.name, color: profile.color, you: true }, ...(remotes ? remotes.list() : [])]);

  if (!showDebug || (debugTimer += dt) < 0.2) return;
  debugTimer = 0;
  const deg = ((-yaw / DEG) % 360 + 360) % 360;
  const hours = Math.floor(((timeOfDay * 24 + 6) % 24)), mins = Math.floor((timeOfDay * 24 * 60) % 60);
  const es = entities.stats();
  const b = t && t.block;
  $('debug').textContent = [
    `Blockhaven 2.0  ${fps} fps   ${net ? `multiplayer (${net.url})` : meta ? 'singleplayer' : ''}`,
    `XYZ: ${p.x.toFixed(3)} / ${p.y.toFixed(3)} / ${p.z.toFixed(3)}`,
    `Block: ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}   Chunk: ${Math.floor(p.x) >> 4} ${Math.floor(p.z) >> 4}   Biome: ${lastBiome}`,
    `Facing: ${FACING[Math.round(deg / 90) % 4]}  yaw ${deg.toFixed(1)}°  pitch ${(-pitch / DEG).toFixed(1)}°`,
    `Velocity: ${(Math.hypot(p.x - player.prev.x, p.z - player.prev.z) * 20).toFixed(2)} b/s   ${player.onGround ? 'on ground' : 'airborne'}${player.inWater ? ', in water' : ''}${player.sprinting ? ', sprinting' : ''}${player.crouched ? ', sneaking' : ''}`,
    `HP ${vitals.hp.toFixed(1)}  Food ${vitals.food} Sat ${vitals.sat.toFixed(1)} Exh ${vitals.exhaustion.toFixed(2)}  Air ${vitals.air}`,
    `Light: ${world.lightAt(p.x, p.y + 0.5, p.z).toFixed(2)}   Time: ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`,
    `Chunks: ${world.stats.chunks} loaded, ${world.stats.meshed} meshed, ${world.stats.pending} pending   RD ${world.renderDistance}`,
    `Entities: ${entities.count} animals (${Object.entries(es).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}), ${entities.items.length} items`,
    `Draw calls: ${renderer.info.render.calls}  Triangles: ${renderer.info.render.triangles}`,
    t && t.mob ? `Target: ${t.mob.name} (${t.mob.hp}/${t.mob.spec.hp} HP, ${t.mob.state})` : b ? `Target: ${BLOCKS[b.id].name} @ ${b.x} ${b.y} ${b.z}` : 'Target: —',
    `Seed: ${meta ? meta.seed : welcomeSeed}`,
  ].join('\n');
}

function updateWorldUniforms(now) {
  const t = now / 1000;
  worldUniforms.uTime.value = t;
  worldUniforms.uWind.value = weather ? weather.wind : 1;
  // Torch light breathes a little, like a real flame.
  const fl = 0.9 + 0.06 * Math.sin(t * 13.1) + 0.04 * Math.sin(t * 31.7 + 1.3);
  worldUniforms.uTorch.value.setRGB(1, 0.8, 0.52).multiplyScalar(fl);
  const held = worldUniforms.uHeld.value;
  if (player && state !== 'dead' && state !== 'title' && holdingTorch()) held.set(camBase.x, camBase.y - 0.45, camBase.z, fl);
  else held.w = 0;
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let last = performance.now();
let acc = 0;
let loadingRadius = 3;
let loadCenter = { x: 0, z: 0 };
let onLoaded = null;
const pano = { x: 0, y: 80, z: 0, angle: 0 };

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!world) return;

  if (state === 'loading') {
    world.update(loadCenter.x, loadCenter.z, 40, 40);
    const { total, ready } = world.readyCount(loadCenter.x, loadCenter.z, loadingRadius);
    $('load-bar').firstElementChild.style.width = `${Math.round((ready / total) * 100)}%`;
    if (ready >= total && onLoaded) { const f = onLoaded; onLoaded = null; window.__gameStarted = true; f(); }
    return;
  }

  if (state === 'title') {
    pano.angle += dt * 0.035;
    camera.position.set(pano.x, pano.y, pano.z);
    camera.rotation.set(-0.12 + Math.sin(pano.angle * 0.7) * 0.05, pano.angle, 0, 'YXZ');
    camera.updateMatrixWorld();
    camBase.copy(camera.position);
    world.update(pano.x, pano.z, 3, 4);
    timeOfDay = (timeOfDay + dt / DAY_LENGTH) % 1;
    updateWorldUniforms(now);
    entities.player = null;
    acc += dt;
    while (acc >= TICK) { entities.tick(); acc -= TICK; }
    updateSky(camBase, now);
    entities.update(acc / TICK, now / 1000, 0.3 + 0.7 * dayLevel);
    tex.water.offset.set((now / 1000) * 0.03, (now / 1000) * 0.11);
    renderer.clear();
    renderer.render(scene, camera);
    return;
  }

  const simulate = state !== 'paused' || !!net;
  if (simulate) {
    acc += dt;
    let n = 0;
    while (acc >= TICK && n < 8) { gameTick(); acc -= TICK; n++; }
    if (n >= 8) acc = 0;
  }
  const a = simulate ? acc / TICK : 1;

  world.update(player.pos.x, player.pos.z, 4, 5);
  updateCamera(a, dt);
  weather.update(dt, camera.position, lastBiomeId);
  updateWorldUniforms(now);
  updateSky(camBase, now);

  const underwater = player.pointInWater(camera.position.x, camera.position.y, camera.position.z);
  scene.fog = underwater ? waterFog : airFog;
  $('underwater').style.display = underwater ? 'block' : 'none';

  const t = state === 'playing' || state === 'inventory' || state === 'chat' ? pickTarget(true) : null;
  updateSelection(t);
  const bright = (0.3 + 0.7 * dayLevel) * (1 - weather.rain * 0.3) + weather.flash * 0.5;
  particles.update(dt, camera, bright);
  entities.update(a, now / 1000, bright);
  if (remotes) remotes.update(dt);
  if (selfAvatar) {
    selfAvatar.root.visible = thirdPerson > 0;
    if (thirdPerson) {
      const px = lerp(player.prev.x, player.pos.x, a), py = lerp(player.prev.y, player.pos.y, a), pz = lerp(player.prev.z, player.pos.z, a);
      selfAvatar.set({ x: px, y: py, z: pz, yaw, pitch, sneak: player.crouched, swim: player.inWater && !player.onGround, held: inventory.slots[selected]?.id || 0 });
      selfAvatar.pos.copy(selfAvatar.target);
      selfAvatar.yaw = yaw; selfAvatar.pitch = pitch;
      if (swinging && swingInt === 0) selfAvatar.swing = 1;
      selfAvatar.update(dt, world.lightAt(px, py + 1.6, pz));
    }
  }
  tex.water.offset.set((now / 1000) * 0.03, (now / 1000) * 0.11);
  updateViewmodel(a, dt);

  renderer.clear();
  renderer.render(scene, camera);
  if (viewmodel.visible) { renderer.clearDepth(); renderer.render(handScene, handCam); }

  updateHudInfo(dt, t);
}

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  handCam.aspect = w / h; handCam.updateProjectionMatrix();
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
let welcomeSeed = '';

function createWorld(seedText, type, animals) {
  world = new World(seedFromText(seedText), materials, { type });
  world.renderDistance = settings.renderDistance;
  scene.add(world.group);
  player = new Player(world);
  particles = new ParticleSystem(scene, tex.atlas, world);
  entities = new EntityManager(scene, world, { atlas: tex.atlas, atlasCanvas: tex.atlasCanvas, particles, audio, animals });
  entities.difficulty = difficulty;
  weather = new Weather({ scene, world, tex, audio, particles });
  Avatar.lightAt = (pos, sky) => Math.max(sky, world.blockLightAt(pos.x, pos.y + 1.2, pos.z) * 0.9);
  world.onChunkGenerated = (c) => entities.chunkGenerated(c);
  world.onBlockChange = (x, y, z, old, id, cause) => {
    if (cause === 'player' && net) net.send({ t: 'block', x, y, z, id });
    // Water washing over a plant or torch knocks it loose (whoever's game the water moved in).
    if (cause === 'fluid' && IS_WATER[id] && old !== B.AIR && !IS_WATER[old]) {
      particles.spawnBreak(x, y, z, old, world.lightAt(x + 0.5, y + 1.5, z + 0.5));
      for (const [did, n] of blockDrops(old)) entities.dropItem(did, n, x + 0.5, y + 0.4, z + 0.5);
      return;
    }
    if (cause === 'pop' && localAction) afterBreak(x, y, z, old);
    else if (cause === 'pop' || cause === 'remote') {
      const pos = { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
      if (id === B.AIR && old !== B.AIR && !IS_WATER[old]) {
        particles.spawnBreak(x, y, z, old, world.lightAt(x + 0.5, y + 1.5, z + 0.5));
        audio.breakBlock(BLOCKS[old].sound, pos);
      } else if (cause === 'remote' && id !== B.AIR && BLOCKS[id]) audio.place(BLOCKS[id].sound, pos);
    }
  };
  entities.onPickup = (id, count, dmg) => {
    const left = inventory.add(id, count, false, dmg ? { dmg } : null);
    if (left < count) audio.pickup();
    return left;
  };
  entities.onAttackPlayer = (m, dmg) => {
    if (hurtPlayer(dmg, `${m.spec.verb || 'was mauled by'} a ${m.name}`, m.pos)) vitals.exhaust(0.1);
  };
  applySettings();
}

function startLoading(cx, cz, radius, done) {
  loadCenter = { x: cx, z: cz };
  loadingRadius = Math.min(radius, world.renderDistance);
  onLoaded = done;
  setState('loading');
}

function enterGame() {
  remotes = remotes || new RemotePlayers(scene, world);
  selfAvatar = new Avatar({ id: -1, name: profile.name, color: profile.color }, { canvas: mySkinCanvas });
  selfAvatar.tag.visible = false;
  selfAvatar.root.visible = false;
  scene.add(selfAvatar.root);
  document.title = `${worldName} — Blockhaven`;
  updateModeLabel();
  refreshHeld();
  renderHotbar();
  hud.renderVitals(vitals, creative(), false);
  setState('paused');
  menu.show('message', { title: worldName, text: net ? 'Connected. Click Play to join the game.' : 'World ready.', button: 'Play', action: () => resume() });
  hud.chat(net ? `Connected to ${worldName}. Press T to chat, Tab for players.` : 'Press E for inventory & crafting, T to chat. Type /help for commands.', 'sys');
}

async function boot() {
  applySettings();
  $('load-tip').textContent = ['Tip: sneak to get close to deer and squirrels.', 'Tip: right-click a crafting table for more recipes.', 'Tip: hay bales soften falls.', 'Tip: bears get grumpy at night.', 'Tip: hold right-click to eat.', 'Tip: stone needs a pickaxe; iron ore needs a stone one.', 'Tip: cook meat in a furnace for far more food.', 'Tip: two planks make four sticks.', 'Tip: feed two cows tall grass and a calf follows.', 'Tip: sneak to get close to deer.', 'Tip: a bear standing up is a warning. Back off.', 'Tip: coal and a stick make four torches.', 'Tip: hold a torch to light your way at night.', 'Tip: sneak up on birds, or the flock takes off.', 'Tip: press F5 to see yourself from behind or in front.', 'Tip: rain stops under a roof.', 'Tip: zombies burn up in the sun.', 'Tip: spiders climb walls. A roof won\'t always save you.', 'Tip: carry a torch in caves and dripfangs stay on the ceiling.', 'Tip: gillbacks dry out on land. Run uphill.', 'Tip: break old pots for buried treasure.', 'Tip: a sword cuts cobwebs fast.'].sort(() => Math.random() - 0.5)[0];

  if (SESSION === 'title') {
    createWorld('blockhaven-panorama-3', 'default', true);
    weather.set('clear', 1e7); // the title screen is always fine
    timeOfDay = 0.12;
    const s = findSpawn();
    let top = s.y;
    for (let dz = -24; dz <= 24; dz += 4) for (let dx = -24; dx <= 24; dx += 4) top = Math.max(top, world.terrainHeight(Math.floor(s.x) + dx, Math.floor(s.z) + dz));
    pano.x = s.x; pano.y = Math.max(s.y + 10, top + 7); pano.z = s.z;
    startLoading(s.x, s.z, 3, () => {
      state = 'title';
      $('loading').classList.add('hidden');
      menu.show('title');
    });
    return;
  }

  if (SESSION === 'local') {
    meta = store.getWorldMeta(params.get('world'));
    if (!meta) {
      createWorld('void', 'flat', false);
      $('loading').classList.add('hidden');
      state = 'title';
      menu.show('message', { title: 'World not found', text: 'That world does not exist in this browser.' });
      return;
    }
    worldName = meta.name;
    difficulty = meta.difficulty || 'normal';
    const data = store.loadWorldData(meta.id);
    createWorld(meta.seed, meta.type, meta.animals !== false);
    if (data?.edits) world.importEdits(data.edits);
    if (data?.inventory) inventory.load(data.inventory);
    if (data?.vitals) vitals.load(data.vitals);
    if (typeof data?.time === 'number') timeOfDay = data.time;
    spawn = data?.spawn || findSpawn();
    setGameMode(meta.mode, false);
    const p = data?.player;
    if (p) {
      player.setPosition(p.x, p.y, p.z);
      yaw = p.yaw || 0; pitch = p.pitch || 0;
      player.flying = !!p.flying && creative();
      selected = p.selected || 0;
    } else player.setPosition(spawn.x, spawn.y, spawn.z);
    if (vitals.dead) vitals.reset();
    store.updateWorldMeta(meta.id, { lastPlayed: Date.now() });
    startLoading(player.pos.x, player.pos.z, 3, enterGame);
    return;
  }

  // Multiplayer: a server (server.py) by address, or a game hosted in a friend's browser by code.
  const address = JOIN_CODE ? `code:${JOIN_CODE}` : params.get('server');
  $('loading').querySelector('.title').textContent = JOIN_CODE ? `Joining game ${JOIN_CODE}…` : `Connecting to ${address}…`;
  net = new NetClient(address);
  let welcome;
  try {
    welcome = await net.connect({ name: profile.name, color: profile.color, version: '2.0', skin: profile.skinId ? profile.skin : undefined });
  } catch (e) {
    createWorld('void', 'flat', false);
    $('loading').classList.add('hidden');
    state = 'title';
    menu.show('message', {
      title: JOIN_CODE ? 'Could not join' : 'Connection failed',
      text: JOIN_CODE ? `${e.message}. Check the code (${JOIN_CODE}) and that your friend still has their world open to friends.`
        : `${e.message}. Check the address (${address}) and that the host is running python server.py.`,
    });
    return;
  }
  worldName = welcome.world || JOIN_CODE || address;
  welcomeSeed = welcome.seed;
  createWorld(welcome.seed, welcome.type, true);
  world.importEdits(welcome.edits);
  timeOfDay = welcome.time ?? timeOfDay;
  remotes = new RemotePlayers(scene, world);
  for (const p of welcome.players) remotes.add(p);
  wireNet();
  if (welcome.name !== profile.name) hud.notify(`Joined as <b>${welcome.name}</b> (name was taken)`);
  setGameMode(welcome.mode, false);
  spawn = findSpawn();
  player.setPosition(spawn.x, spawn.y, spawn.z);
  startLoading(player.pos.x, player.pos.z, 3, enterGame);
}

// Console API for tinkering and automated tests.
window.blockhaven = {
  get world() { return world; }, get player() { return player; }, get entities() { return entities; },
  get state() { return state; }, get vitals() { return vitals; }, get net() { return net; }, get host() { return host; }, startHosting, stopHosting, presence, get weather() { return weather; },
  inventory, settings, keys, mouse, menu, hud, audio, music,
  play() { menu.hide(); setState('playing'); },
  look(y, p) { yaw = y; pitch = p; },
  set thirdPerson(v) { thirdPerson = +v; }, get thirdPerson() { return thirdPerson; },
  setTime(t) { setTime(t); },
  teleport(x, y, z) { player.setPosition(x, y, z); },
  command: (c) => runCommand(c.replace(/^\//, '')),
  setGameMode, selectSlot, openInventory, closeInventory,
  target: () => pickTarget(false),
  save: saveGame,
  packs, packEditor,
  freezePose(p) { poseFreeze = p || null; },
  three: { scene, camera, renderer, materials, worldUniforms, handScene, handCam, viewmodel, hand, itemPivot, heldBlock, HOLD, refreshHeld: () => { heldId = -1; refreshHeld(); } },
};

requestAnimationFrame(frame);
boot();
