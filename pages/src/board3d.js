import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { TOOLS } from './tools.js';

const W = 1600, H = 900, PITCH = 40, MARGIN_X = 1000, MARGIN_Y = 920; // board space; margins are whole peg pitches so the surround's holes line up
const loader = new SVGLoader();
const shapesOf = (d) => SVGLoader.createShapes(loader.parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`).paths[0]);

function boardTexture() {
  const c = document.createElement('canvas'); c.width = 4096; c.height = 2304;
  const g = c.getContext('2d'), s = c.width / W;
  g.fillStyle = '#1c3a57'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 9000; i++) { // hammered enamel: soft dimples, placed by index so every load matches
    g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,20'},.03)`;
    g.beginPath(); g.arc((i * 7919) % c.width, (i * 104729) % c.height, 6 + (i % 13), 0, 7); g.fill();
  }
  g.fillStyle = '#0b1826';
  for (let x = 12; x < W; x += 40) for (let y = 12; y < H; y += 40) { g.beginPath(); g.arc(x * s, y * s, 5.2 * s, 0, 7); g.fill(); }
  g.scale(s, s);
  for (const t of TOOLS) {
    g.save(); g.translate(t.x, t.y); g.rotate(t.rot * Math.PI / 180);
    g.fillStyle = 'rgba(226,228,222,.86)';
    g.strokeStyle = 'rgba(226,228,222,.86)'; g.lineWidth = 6; g.lineJoin = 'round';
    for (const p of t.parts) { const path = new Path2D(p.d); g.fill(path, 'evenodd'); g.stroke(path); }
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; return tex;
}

// The hook goes above the tool as it hangs, so a turned tool still hangs from its upper end.
function topOf(box, rot) {
  const axis = new THREE.Vector3(0, 0, 1);
  const corners = [[box.min.x, box.min.y], [box.min.x, box.max.y], [box.max.x, box.min.y], [box.max.x, box.max.y]]
    .map(([x, y]) => new THREE.Vector3(x, y, 0).applyAxisAngle(axis, rot));
  const xs = corners.map((c) => c.x), top = Math.max(...corners.map((c) => c.y));
  return new THREE.Vector3((Math.min(...xs) + Math.max(...xs)) / 2, top + 10, 0);
}

function grainTexture(paint) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  paint(c.getContext('2d'));
  const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(1 / 128, 1 / 128);
  return tex;
}
const brushed = (g) => { // fine streaks; placed by index so every load matches
  g.fillStyle = '#6a6a6a'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 700; i++) { const v = 96 + (i * 37) % 30; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect((i * 13) % 256, (i * 71) % 256, 90, 1); }
};
const woodGrain = (g) => {
  g.fillStyle = '#6d4426'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(${i % 3 ? '40,22,10' : '170,115,70'},.28)`; g.fillRect((i * 29) % 256, 0, 1 + i % 4, 256); }
};

function surroundTexture(w, h) {
  const c = document.createElement('canvas'); c.width = c.height = 160;
  const g = c.getContext('2d'), s = c.width / PITCH;
  g.fillStyle = '#1c3a57'; g.fillRect(0, 0, 160, 160);
  g.fillStyle = '#0b1826'; g.beginPath(); g.arc(12 * s, 12 * s, 5.2 * s, 0, 7); g.fill();
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(w / PITCH, h / PITCH); tex.offset.y = (h / PITCH) % 1 ? 1 - ((h / PITCH) % 1) : 0;
  return tex;
}

export function mountBoard(canvas, { onPick, reduced }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x1c3a57);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(18, 1, 10, 9000);
  const reflections = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8090b0, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-500, 700, 1200); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -1000, right: 1000, top: 700, bottom: -700, near: 100, far: 3000 });
  sun.shadow.radius = 6; sun.shadow.bias = -0.0005; scene.add(sun);

  const board = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ map: boardTexture(), roughness: .62, metalness: 0 }));
  board.receiveShadow = true; scene.add(board);
  const surround = new THREE.Mesh(new THREE.PlaneGeometry(W + 2 * MARGIN_X, H + 2 * MARGIN_Y), new THREE.MeshStandardMaterial({ map: surroundTexture(W + 2 * MARGIN_X, H + 2 * MARGIN_Y), roughness: .62 }));
  surround.position.z = -1; surround.receiveShadow = true; scene.add(surround);

  const std = (o) => new THREE.MeshStandardMaterial({ envMap: reflections, side: THREE.DoubleSide, ...o });
  const brushedMap = grainTexture(brushed);
  const woodMap = grainTexture(woodGrain); woodMap.colorSpace = THREE.SRGBColorSpace;
  const mats = {
    steel: std({ color: 0xc4c8cb, metalness: .9, roughness: .9, roughnessMap: brushedMap, envMapIntensity: 1.25 }),
    alu: std({ color: 0xa9adb0, metalness: .7, roughness: .75, roughnessMap: brushedMap, envMapIntensity: .9 }),
    brass: std({ color: 0xb08d4a, metalness: .9, roughness: .42, envMapIntensity: 1.1 }),
    wood: std({ map: woodMap, roughness: .62, envMapIntensity: .3 }),
    rubber: std({ color: 0x17191c, roughness: .68, envMapIntensity: .35 }),
    board: std({ color: 0x57402c, roughness: .8, envMapIntensity: .2 }),
    paper: std({ color: 0xdedcd3, roughness: .95, envMapIntensity: .2 }),
    dark: std({ color: 0x0f1114, roughness: .55, envMapIntensity: .2 }),
    vial: std({ color: 0x6d8f3c, roughness: .18, envMapIntensity: .7 }),
    glass: std({ color: 0x9fb4c4, metalness: .1, roughness: .05, transparent: true, opacity: .28, envMapIntensity: 1.4 }),
  };
  const items = TOOLS.map((t) => {
    const inner = new THREE.Group(); inner.scale.y = -1; // SVG y runs down
    for (const p of t.parts) {
      const geo = new THREE.ExtrudeGeometry(shapesOf(p.d), { depth: p.h, bevelEnabled: p.h > 2, bevelSize: 1.5, bevelOffset: -1.5, bevelThickness: 1.5, bevelSegments: 3, curveSegments: 32 });
      const mesh = new THREE.Mesh(geo, mats[p.m]); mesh.position.z = p.z ?? 0; mesh.castShadow = p.m !== 'glass'; mesh.userData.id = t.id; inner.add(mesh);
    }
    const box = new THREE.Box3().setFromObject(inner); // measured before the tool is placed, so its hook sits just above it
    const pivot = new THREE.Group(); pivot.add(inner);
    const home = new THREE.Vector3(t.x - W / 2, H / 2 - t.y, 3);
    const homeRot = -t.rot * Math.PI / 180;
    pivot.position.copy(home); pivot.rotation.z = homeRot;
    scene.add(pivot);
    // A hook stays in the board above each tool, lifted or not.
    const hook = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 30, 16), mats.steel);
    hook.rotation.x = Math.PI / 2; hook.castShadow = true;
    hook.position.copy(topOf(box, homeRot).add(home)).setZ(26);
    scene.add(hook);
    return { t, pivot, home, homeRot, lift: 0, target: 0 };
  });

  let px = 0, py = 0, tx = 0, ty = 0, raf = 0, picked = null, hovered = null;
  const settle = () => { for (const i of items) i.target = i.t.id === picked ? 1 : i.t.id === hovered ? .14 : 0; kick(); };
  const moving = () => items.some((i) => Math.abs(i.lift - i.target) > .001) || Math.abs(px - tx) > .001 || Math.abs(py - ty) > .001;
  function frame() {
    raf = 0;
    const k = reduced ? 1 : .12;
    px += (tx - px) * k; py += (ty - py) * k;
    for (const i of items) {
      i.lift += (i.target - i.lift) * k;
      const e = i.lift;
      i.pivot.position.set(i.home.x + (i.home.x < 400 ? 60 : -40) * e, i.home.y - e * 34, 3 + e * 150);
      i.pivot.rotation.set(-e * .16, e * .42, i.homeRot * (1 - e * .6));
    }
    const tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const dist = Math.max((W / 2) / (tan * cam.aspect), (H / 2) / tan); // contain: no tool crops on a very wide or tall window
    cam.position.set(px * 40, -py * 26, dist); cam.lookAt(0, 0, 0);
    renderer.render(scene, cam);
    if (moving()) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  function resize() {
    const r = canvas.parentElement.getBoundingClientRect();
    renderer.setSize(r.width, r.height, false); cam.aspect = r.width / r.height; cam.updateProjectionMatrix(); kick();
  }
  new ResizeObserver(resize).observe(canvas.parentElement); resize();

  const ray = new THREE.Raycaster(), m = new THREE.Vector2();
  const hit = (e) => {
    const r = canvas.getBoundingClientRect();
    m.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(m, cam);
    return ray.intersectObjects(items.map((i) => i.pivot), true)[0]?.object.userData.id;
  };
  canvas.addEventListener('pointermove', (e) => {
    const over = hit(e); canvas.style.cursor = over ? 'pointer' : '';
    if (over !== hovered) { hovered = over; settle(); }
    if (!reduced) { const r = canvas.getBoundingClientRect(); tx = (e.clientX - r.left) / r.width - .5; ty = (e.clientY - r.top) / r.height - .5; kick(); }
  });
  canvas.addEventListener('click', (e) => { const id = hit(e); if (id) onPick(id); });
  return { lift(id) { picked = id; settle(); } };
}
