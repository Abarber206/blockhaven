// Player skins: a 64x64 picture wrapped around the player model, in Blockhaven's own layout.
//
// The sheet has two layers. The top half (rows 0-31) is the body itself; the bottom half (rows
// 32-63) is an outer layer drawn slightly larger, for hats, hoods, cloaks and sleeves; its clear
// pixels show the body underneath. Each body part is a box whose six faces are unfolded as a net:
//
//          [top][bottom]
//   [right][front][left][back]      (right/left are the character's own right and left)
//
// Head 8x8x8 at (0,0), body 8x12x4 at (32,0); in the next row right arm, left arm, right leg and
// left leg, each 4x12x4, at x = 0, 16, 32 and 48. The outer layer repeats this 32 rows lower.
import * as THREE from 'three';
import { Pix, configureTexture } from './textures.js';

export const SKIN_W = 64, SKIN_H = 64;
export const OUTER_V = 32;
/** One skin pixel on the player model, in blocks (the model is 32 pixels, 1.92 blocks, tall). */
export const SKIN_PX = 0.06;

export const PARTS = {
  head: { label: 'Head', size: [8, 8, 8], uv: [0, 0], inflate: 0.5, mirror: 'head' },
  body: { label: 'Body', size: [8, 12, 4], uv: [32, 0], inflate: 0.25, mirror: 'body' },
  armR: { label: 'Right arm', size: [4, 12, 4], uv: [0, 16], inflate: 0.25, mirror: 'armL' },
  armL: { label: 'Left arm', size: [4, 12, 4], uv: [16, 16], inflate: 0.25, mirror: 'armR' },
  legR: { label: 'Right leg', size: [4, 12, 4], uv: [32, 16], inflate: 0.25, mirror: 'legL' },
  legL: { label: 'Left leg', size: [4, 12, 4], uv: [48, 16], inflate: 0.25, mirror: 'legR' },
};
export const PART_KEYS = Object.keys(PARTS);
/** BoxGeometry face order (+x, -x, +y, -y, +z, -z) as faces of a model that looks down +z. */
export const FACE_ORDER = ['left', 'right', 'top', 'bottom', 'front', 'back'];
export const FACE_LABEL = { left: 'left side', right: 'right side', top: 'top', bottom: 'bottom', front: 'front', back: 'back' };
const MIRROR_FACE = { left: 'right', right: 'left', top: 'top', bottom: 'bottom', front: 'front', back: 'back' };

/** The sheet rectangle [x, y, w, h] of one face of a part, on the base (0) or outer (1) layer. */
export function faceRect(key, face, layer = 0) {
  const P = PARTS[key], [W, H, D] = P.size, u = P.uv[0], v = P.uv[1] + (layer ? OUTER_V : 0);
  switch (face) {
    case 'top': return [u + D, v, W, D];
    case 'bottom': return [u + D + W, v, W, D];
    case 'right': return [u, v + D, D, H];
    case 'front': return [u + D, v + D, W, H];
    case 'left': return [u + D + W, v + D, D, H];
    default: return [u + D + W + D, v + D, W, H]; // back
  }
}

/** What a sheet pixel belongs to: { part, face, layer, fx, fy, rect } or null for unused space. */
export function pixelInfo(x, y) {
  const layer = y >= OUTER_V ? 1 : 0;
  for (const key of PART_KEYS) for (const face of FACE_ORDER) {
    const r = faceRect(key, face, layer);
    if (x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]) return { part: key, face, layer, fx: x - r[0], fy: y - r[1], rect: r };
  }
  return null;
}

/** The pixel on the other side of the body (left arm <-> right arm, and so on), or null. */
export function mirrorPixel(x, y) {
  const i = pixelInfo(x, y);
  if (!i) return null;
  const r = faceRect(PARTS[i.part].mirror, MIRROR_FACE[i.face], i.layer);
  return [r[0] + (r[2] - 1 - i.fx), r[1] + i.fy];
}

/** Points a BoxGeometry's faces at a part's net on the sheet. */
export function boxUV(geo, key, layer) {
  const uv = geo.attributes.uv;
  FACE_ORDER.forEach((face, f) => {
    const [rx, ry, rw, rh] = faceRect(key, face, layer);
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k, u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, (rx + u * rw) / SKIN_W, 1 - (ry + (1 - v) * rh) / SKIN_H);
    }
  });
  uv.needsUpdate = true;
}

export function makeSkinTexture(canvas) {
  return configureTexture(new THREE.CanvasTexture(canvas));
}

/**
 * The player model, built from a skin texture. Every limb hangs from a pivot at its joint:
 * root -> legs (hips), torso (hips) -> body, head (neck), arms (shoulders) -> handR (in the fist).
 * The model faces +z; its right side is -x.
 */
export function buildFigure(texture, { shadows = true, px = SKIN_PX } = {}) {
  const base = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.5 });
  const outer = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.5, side: THREE.DoubleSide });
  const meshes = [];
  const part = (key, cy) => {
    const P = PARTS[key], [w, h, d] = P.size, g = new THREE.Group();
    for (const layer of [0, 1]) {
      const grow = layer ? P.inflate * 2 : 0;
      const geo = new THREE.BoxGeometry((w + grow) * px, (h + grow) * px, (d + grow) * px);
      boxUV(geo, key, layer);
      const m = new THREE.Mesh(geo, layer ? outer : base);
      m.position.y = cy * px;
      m.castShadow = shadows;
      m.userData = { part: key, layer };
      g.add(m); meshes.push(m);
    }
    return g;
  };
  const root = new THREE.Group();
  const legR = part('legR', -6), legL = part('legL', -6);
  legR.position.set(-2 * px, 12 * px, 0); legL.position.set(2 * px, 12 * px, 0);
  const torso = new THREE.Group(); torso.position.y = 12 * px;
  const body = part('body', 6);
  const head = part('head', 4); head.position.y = 12 * px;
  // Shoulder pivots sit one pixel below the top of the body, so a raised arm swings about the joint.
  const armR = part('armR', -5), armL = part('armL', -5);
  armR.position.set(-6 * px, 11 * px, 0); armL.position.set(6 * px, 11 * px, 0);
  torso.add(body, head, armR, armL);
  const handR = new THREE.Group(); handR.position.set(0, -9.7 * px, 0.3 * px); armR.add(handR);
  root.add(legR, legL, torso);
  return { root, torso, body, head, armR, armL, legR, legL, handR, materials: [base, outer], meshes };
}

/** The right arm alone, pointing forward (-z) from its shoulder end, for the first-person view. */
export function buildFirstPersonArm(texture, px = 0.05) {
  const g = new THREE.Group();
  const mats = [new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.5 }), new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.5, side: THREE.DoubleSide })];
  for (const layer of [0, 1]) {
    const grow = layer ? PARTS.armR.inflate * 2 : 0;
    const geo = new THREE.BoxGeometry((4 + grow) * px, (12 + grow) * px, (4 + grow) * px);
    boxUV(geo, 'armR', layer);
    const m = new THREE.Mesh(geo, mats[layer]);
    m.rotation.x = Math.PI / 2; // hand end forward
    g.add(m);
  }
  g.userData.materials = mats;
  return g;
}

// ---------------------------------------------------------------------------
// Painting skins
// ---------------------------------------------------------------------------

/** Paints every face of a part: fn(face, fx, fy, w, h) returns [colour, brightness?] or nothing. */
function paintPart(p, key, layer, fn) {
  for (const face of FACE_ORDER) {
    const [x, y, w, h] = faceRect(key, face, layer);
    for (let fy = 0; fy < h; fy++) for (let fx = 0; fx < w; fx++) {
      const r = fn(face, fx, fy, w, h);
      if (r) p.dot(x + fx, y + fy, r[0], (r[1] ?? 1) * (0.95 + p.r() * 0.07));
    }
  }
}
const dark = (c, f) => c.map((v) => v * f);
const SIDE = (face) => face === 'left' || face === 'right';

/**
 * Paints a skin from a recipe: skin, hair, hairStyle (short | long | bald), eyes, shirt, sleeves
 * (long | short), stripes, pants, shoes, belt, overalls, gloves, beard, glasses, hat (cap | hard |
 * straw | hood) with hatColor and hatBand, cloak, scarf. Returns a 64x64 canvas.
 */
export function paintSkin(r, seed = 7) {
  const p = new Pix(seed, SKIN_W, SKIN_H);
  for (let i = 0; i < p.d.length; i += 4) p.d[i + 3] = 0;
  const skin = r.skin || [214, 160, 122], hair = r.hair || [84, 56, 36], style = r.hairStyle || 'short';
  const shirt = r.shirt || [74, 144, 217], pants = r.pants || [52, 66, 112], shoes = r.shoes || [66, 48, 34];
  const lip = [skin[0] * 0.78, skin[1] * 0.52, skin[2] * 0.5];

  // Head: skin, hair, a face on the front.
  paintPart(p, 'head', 0, (face, fx, fy, w) => {
    const bald = style === 'bald', long = style === 'long';
    if (face === 'top') return bald ? [skin, 1.02] : [hair, 1.05];
    if (face === 'bottom') return [skin, 0.82];
    if (face === 'back') {
      if (!bald && (long || fy < 6)) return [hair, fy === 7 || (!long && fy === 5) ? 0.84 : 1];
      return [skin, 0.92];
    }
    if (SIDE(face)) {
      // fx runs from the back of the head toward the face on the right side, and the other way on the left.
      const toFace = face === 'right' ? fx : w - 1 - fx;
      if (!bald && (fy < 2 || (fy < 4 && toFace < 5) || (long && toFace < 6) || (fy < 5 && toFace === 5))) return [hair, fy < 2 ? 1 : 0.9];
      if (toFace === 3 && fy === 4) return [dark(skin, 0.82)]; // ear
      return [skin, 0.95];
    }
    // front
    if (!bald && (fy === 0 || (fy === 1 && fx !== 3 && fx !== 4) || (long && (fx === 0 || fx === 7) && fy < 7))) return [hair, fy === 0 ? 1 : 0.88];
    if (r.beard && (fy === 7 || (fy === 6 && fx !== 3 && fx !== 4) || (fy === 5 && (fx < 2 || fx > 5)))) return [r.beard, fy === 7 ? 0.9 : 1];
    if (fy === 3 && (fx === 1 || fx === 2 || fx === 5 || fx === 6)) return [dark(bald ? skin : hair, 0.7)]; // brows
    if (fy === 4) {
      if (r.glasses && (fx === 0 || fx === 3 || fx === 4 || fx === 7)) return [[46, 42, 40]];
      if (fx === 1 || fx === 6) return [r.glasses ? [214, 232, 240] : [244, 244, 240]];
      if (fx === 2 || fx === 5) return [r.eyes || [64, 96, 168]];
    }
    if (fy === 5 && (fx === 3 || fx === 4)) return [skin, 0.86]; // nose
    if (fy === 6 && (fx === 3 || fx === 4)) return [lip];
    return [skin, fy > 5 ? 0.96 : 1];
  });

  // Body: shirt (or stripes), collar, belt, overalls.
  paintPart(p, 'body', 0, (face, fx, fy, w, h) => {
    if (face === 'bottom') return [r.overalls || pants, 0.8];
    if (face === 'top') return fx >= 3 && fx <= 4 && fy >= 1 && fy <= 2 ? [skin, 0.9] : [shirt, 1.04];
    let c = r.stripes && fy % 2 === 1 ? r.stripes : shirt, f = fy === h - 1 ? 0.86 : fy === 0 ? 1.04 : 1;
    if (face === 'front' && fy === 0 && (fx === 3 || fx === 4)) return [skin, 0.92];
    if (face === 'front' && fy === 1 && (fx === 3 || fx === 4) && !r.stripes) c = dark(shirt, 0.82);
    if (r.overalls) {
      const strap = (face === 'front' || face === 'back') && (fx === 1 || fx === w - 2);
      if (fy >= 6 && (face !== 'left' && face !== 'right' ? true : fy >= 7)) return [r.overalls, fy === 6 ? 1.06 : 1];
      if (strap) return [r.overalls, 0.95];
      if (face === 'front' && fy === 6) return [[214, 186, 74]];
    }
    if (r.belt && fy === h - 1) return face === 'front' && (fx === 3 || fx === 4) ? [[214, 186, 74]] : [r.belt];
    return [c, f];
  });

  // Arms: sleeves, hands (or gloves).
  for (const key of ['armR', 'armL']) {
    paintPart(p, key, 0, (face, fx, fy) => {
      const cuff = r.sleeves === 'short' ? 4 : 9;
      if (face === 'top') return [r.stripes ? r.stripes : shirt, 1.04];
      if (face === 'bottom') return [r.gloves || skin, 0.85];
      if (r.gloves && fy >= 8) return [r.gloves, fy === 8 ? 1.06 : 1];
      if (fy < cuff) return [r.stripes && fy % 2 === 1 ? r.stripes : shirt, fy === cuff - 1 ? 0.84 : 1];
      return [skin, fy === 11 ? 0.92 : 1];
    });
  }

  // Legs: trousers (or overalls) and shoes.
  for (const key of ['legR', 'legL']) {
    const inner = key === 'legR' ? 'left' : 'right';
    paintPart(p, key, 0, (face, fx, fy) => {
      if (face === 'bottom') return [shoes, 0.6];
      if (face === 'top') return [r.overalls || pants];
      if (fy >= 9) return [shoes, fy === 9 ? 1.1 : face === 'front' && fy === 11 ? 0.8 : 1];
      return [r.overalls || pants, face === inner ? 0.88 : fy === 8 ? 0.9 : 1];
    });
  }

  // Outer layer: hats, hoods, cloaks and scarves.
  const hc = r.hatColor, band = r.hatBand;
  if (r.hat) paintPart(p, 'head', 1, (face, fx, fy, w) => {
    if (face === 'bottom') return null;
    if (face === 'top') return r.hat === 'cap' && fx >= 3 && fx <= 4 && fy >= 3 && fy <= 4 ? [band || dark(hc, 0.7)] : [hc, 1.06];
    if (r.hat === 'hood') {
      const toFace = face === 'right' ? fx : face === 'left' ? w - 1 - fx : 0;
      if (face === 'back') return [hc, fy === 7 ? 0.82 : 1];
      if (SIDE(face)) return toFace < 6 || fy < 2 ? [hc, toFace === 5 ? 0.86 : 1] : null;
      return fy < 2 || fx === 0 || fx === 7 ? [hc, fy === 1 || fx === 0 || fx === 7 ? 0.84 : 1] : null; // front: frames the face
    }
    const rows = r.hat === 'cap' ? 2 : 3;
    if (fy >= rows) return null;
    if (r.hat === 'hard' && face === 'front' && fy === 1 && (fx === 3 || fx === 4)) return [[255, 246, 190]]; // lamp
    if (band && fy === rows - 1) return [band];
    return [hc, fy === rows - 1 ? 0.84 : 1];
  });
  if (r.cloak) paintPart(p, 'body', 1, (face, fx, fy) => {
    if (face === 'back') return [r.cloak, fy === 0 ? 1.06 : fy > 9 ? 0.9 : 1];
    if (face === 'top') return fy === 3 || fx === 0 || fx === 7 ? [r.cloak] : null;
    if (SIDE(face)) return fx === (face === 'right' ? 0 : 3) ? [r.cloak, 0.92] : null;
    return null;
  });
  if (r.scarf) paintPart(p, 'body', 1, (face, fx, fy) => {
    if (face === 'top') return fy === 0 || fy === 3 || fx === 0 || fx === 7 ? [r.scarf] : null;
    if (fy < 2) return [r.scarf, fy ? 0.86 : 1];
    if (face === 'front' && fx === 5 && fy < 5) return [r.scarf, 0.92]; // the knot's tail
    return null;
  });

  return p.toCanvas();
}

/** Original starter outfits. `shirt: 'profile'` takes the player's chosen colour. */
export const STARTERS = [
  { id: 'wanderer', name: 'Wanderer', recipe: { hair: [84, 56, 36], shirt: 'profile', pants: [52, 66, 112], shoes: [66, 48, 34], belt: [86, 60, 38] } },
  { id: 'miner', name: 'Miner', recipe: { skin: [190, 138, 104], hair: [38, 30, 26], beard: [44, 34, 28], shirt: [110, 112, 118], overalls: [112, 78, 48], shoes: [44, 36, 30], gloves: [96, 70, 46], hat: 'hard', hatColor: [222, 176, 52] } },
  { id: 'ranger', name: 'Ranger', recipe: { skin: [236, 190, 160], hair: [168, 84, 40], hairStyle: 'long', eyes: [70, 120, 60], shirt: [122, 86, 54], pants: [52, 70, 44], shoes: [78, 54, 34], belt: [60, 42, 26], hat: 'hood', hatColor: [58, 100, 56], cloak: [58, 100, 56] } },
  { id: 'gardener', name: 'Gardener', recipe: { skin: [150, 100, 70], hair: [40, 30, 24], eyes: [80, 56, 40], shirt: [226, 222, 212], sleeves: 'short', overalls: [70, 98, 150], shoes: [92, 64, 40], gloves: [90, 140, 70], hat: 'straw', hatColor: [212, 180, 100], hatBand: [170, 60, 50] } },
  { id: 'sailor', name: 'Sailor', recipe: { skin: [226, 178, 140], hair: [214, 180, 96], shirt: [236, 236, 232], stripes: [44, 60, 110], pants: [40, 50, 90], shoes: [30, 30, 34], hat: 'cap', hatColor: [236, 236, 232], hatBand: [44, 60, 110], scarf: [196, 56, 52] } },
  { id: 'scholar', name: 'Scholar', recipe: { skin: [200, 150, 120], hair: [150, 150, 154], hairStyle: 'long', beard: [170, 170, 174], glasses: true, eyes: [90, 70, 50], shirt: [96, 64, 128], pants: [84, 56, 112], shoes: [50, 40, 36], belt: [196, 160, 64] } },
];

const hexRgb = (hex) => { const c = new THREE.Color(hex); return [c.r * 255, c.g * 255, c.b * 255].map(Math.round); };

/** A starter outfit painted for a player (the Wanderer wears their chosen colour). */
export function starterSkin(id, profileColor = '#4a90d9') {
  const s = STARTERS.find((x) => x.id === id) || STARTERS[0];
  const recipe = { ...s.recipe };
  if (recipe.shirt === 'profile') recipe.shirt = hexRgb(profileColor);
  return paintSkin(recipe, 11 + STARTERS.indexOf(s));
}

export const defaultSkin = (profileColor) => starterSkin('wanderer', profileColor);

// ---------------------------------------------------------------------------
// Saving, loading and previews
// ---------------------------------------------------------------------------
export const skinToDataURL = (canvas) => canvas.toDataURL('image/png');
export const MAX_SKIN_DATA = 40000;

/** Loads a skin image (data URL) into a 64x64 canvas. Resolves null if it isn't a usable skin. */
export function loadSkinCanvas(src) {
  return new Promise((resolve) => {
    if (typeof src !== 'string' || !src.startsWith('data:image/png;base64,') || src.length > MAX_SKIN_DATA) { resolve(null); return; }
    const img = new Image();
    img.onload = () => {
      if (img.width !== SKIN_W || (img.height !== SKIN_H && img.height !== 32)) { resolve(null); return; }
      const c = document.createElement('canvas'); c.width = SKIN_W; c.height = SKIN_H;
      c.getContext('2d').drawImage(img, 0, 0);
      resolve(c);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** A flat front view of a skin (16x32 px, outer layer on top), for thumbnails. */
export function frontView(sheet, scale = 4) {
  const c = document.createElement('canvas'); c.width = 16 * scale; c.height = 32 * scale;
  const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  const at = { head: [4, 0], body: [4, 8], armR: [0, 8], armL: [12, 8], legR: [4, 20], legL: [8, 20] };
  for (const layer of [0, 1]) for (const key of PART_KEYS) {
    const [x, y, w, h] = faceRect(key, 'front', layer);
    g.drawImage(sheet, x, y, w, h, at[key][0] * scale, at[key][1] * scale, w * scale, h * scale);
  }
  return c;
}
