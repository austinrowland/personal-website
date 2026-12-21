import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  TIMELINE,
  clamp01,
  easeInOut,
  easeOut,
  flashAt,
  span,
} from "./cameraTimeline";

/** Where the face-down print should end up, in CSS pixels of the viewport. */
export type Landing = {
  x: number;
  y: number;
  width: number;
  height: number;
  tilt: number;
};

type Hooks = {
  /** Smoothed scroll progress through the intro, 0 at the top of the page and 1 once the print is on the desk. */
  progress: () => number;
  /** Live position of the face-down print on the page; measured every frame because the desk scrolls. */
  landing: () => Landing | null;
  /** The desk on the page (with `data-wood` and the other prints on it), drawn in 3D until the print lands. */
  desk?: () => HTMLElement | null;
  /** Called once the first frame is on screen. */
  onReady: () => void;
  onError: () => void;
};

// Positions on the model, in its normalized frame (centered, longest side = 2).
const SLOT = new THREE.Vector3(0.076, -0.8, 0.9);
const FLASH_AT = new THREE.Vector3(0.45, 0.73, 0.9);
const BASE = 0.948;

function canvasTexture(
  w: number,
  h: number,
  draw: (g: CanvasRenderingContext2D) => void,
) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** A Polaroid 600 print: white frame with an undeveloped image on the front, "developing now…" in marker on the back. */
function buildPrint(aspect: number) {
  const W = 1.15;
  const L = W * aspect;
  const px = 512;
  const front = canvasTexture(px, Math.round(px * aspect), (g) => {
    const h = px * aspect;
    g.fillStyle = "#f7f3ea";
    g.fillRect(0, 0, px, h);
    const pad = px * 0.06;
    const img = g.createLinearGradient(0, pad, 0, pad + px - 2 * pad);
    img.addColorStop(0, "#2b2723");
    img.addColorStop(1, "#3d3630");
    g.fillStyle = img;
    g.fillRect(pad, pad, px - 2 * pad, px - 2 * pad);
  });
  const back = canvasTexture(px, Math.round(px * aspect), (g) => {
    const h = px * aspect;
    const bg = g.createLinearGradient(0, 0, px, h);
    bg.addColorStop(0, "#252321");
    bg.addColorStop(1, "#171615");
    g.fillStyle = bg;
    g.fillRect(0, 0, px, h);
    // The tail, where the developer pod sits, like the face-down print on the page.
    g.fillStyle = "rgba(0,0,0,0.18)";
    g.fillRect(0, h * 0.83, px, h * 0.17);
    g.fillStyle = "rgba(255,255,255,0.06)";
    g.fillRect(0, h * 0.83 - 1, px, 1);
    g.strokeStyle = "rgba(255,255,255,0.07)";
    g.strokeRect(0.5, 0.5, px - 1, h - 1);
    g.save();
    g.translate(px / 2, h * 0.47);
    g.rotate(THREE.MathUtils.degToRad(-4));
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#f2eee6";
    g.font = `${px * 0.11}px "DK Cinnabar Brush", "Permanent Marker", "Marker Felt", cursive`;
    g.fillText("developing now…", 0, 0);
    g.fillStyle = "rgba(242,238,230,0.7)";
    g.font = `500 ${px * 0.085}px Caveat, "Bradley Hand", cursive`;
    g.fillText("more memories on the way", 0, px * 0.13);
    g.restore();
  });
  // The back faces the desk until the print flips, so its texture is drawn upside down.
  back.center.set(0.5, 0.5);
  back.rotation = Math.PI;
  const edge = new THREE.MeshStandardMaterial({
    color: 0xefe9dd,
    roughness: 0.8,
  });
  const print = new THREE.Mesh(new THREE.BoxGeometry(W, 0.012, L), [
    edge,
    edge,
    new THREE.MeshStandardMaterial({ map: front, roughness: 0.55 }),
    // Unlit, so it hands off to the matching print on the page without a change in tone.
    new THREE.MeshBasicMaterial({ map: back, toneMapped: false }),
    edge,
    edge,
  ]);
  return { print, W, L };
}

/** A print already lying on the desk, drawn from its card on the page: frame, photo (cropped like the page) and caption. */
async function laidPrint(card: HTMLElement) {
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const s = 512 / w;
  const img = card.querySelector<HTMLImageElement>(".front img");
  const soon = () => new Promise((r) => setTimeout(r, 4000));
  // A fresh copy of the chosen file: the page's <img> reports its size scaled by its srcset density, which crops wrong.
  let pic: HTMLImageElement | null = null;
  if (img) {
    img.loading = "eager";
    await Promise.race([img.decode().catch(() => {}), soon()]);
    const url = img.currentSrc || img.src;
    if (url) {
      pic = new Image();
      pic.src = url;
      await Promise.race([pic.decode().catch(() => {}), soon()]);
    }
  }
  const cs = img ? getComputedStyle(img) : null;
  const tex = canvasTexture(512, Math.round(h * s), (g) => {
    g.fillStyle = "#f7f3ea";
    g.fillRect(0, 0, 512, h * s);
    const pad = 12.8 * s;
    const side = 512 - 2 * pad;
    g.fillStyle = "#3a342e";
    g.fillRect(pad, pad, side, side);
    if (pic?.naturalWidth) {
      const [px, py] = (cs!.objectPosition || "50% 50%")
        .split(" ")
        .map((v) => (parseFloat(v) || 50) / 100);
      const k = Math.max(side / pic.naturalWidth, side / pic.naturalHeight);
      const sw = side / k;
      const sh = side / k;
      g.filter = "sepia(0.14) saturate(0.9) contrast(1.04)";
      g.drawImage(
        pic,
        (pic.naturalWidth - sw) * px,
        (pic.naturalHeight - sh) * (py ?? 0.5),
        sw,
        sh,
        pad,
        pad,
        side,
        side,
      );
      g.filter = "none";
    }
    const cap = card.querySelector(".front .caption");
    const ccs = cap ? getComputedStyle(cap) : null;
    const size = (ccs ? parseFloat(ccs.fontSize) : 16.8) * s;
    g.font = `${size}px "DK Cinnabar Brush", "Permanent Marker", "Marker Felt", cursive`;
    g.fillStyle = "#24211e";
    g.textAlign = "center";
    g.textBaseline = "top";
    const words = (cap?.textContent ?? "").trim().split(/\s+/);
    const lines: string[] = [];
    for (const word of words) {
      const line = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
      if (lines.length && g.measureText(line).width <= side)
        lines[lines.length - 1] = line;
      else lines.push(word);
    }
    g.save();
    g.translate(256, pad + side + 14.4 * s);
    g.rotate(THREE.MathUtils.degToRad(-1.2));
    lines.forEach((l, i) => g.fillText(l, 0, i * size * 1.25));
    g.restore();
  });
  const edge = new THREE.MeshStandardMaterial({
    color: 0xefe9dd,
    roughness: 0.8,
  });
  const face = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  return new THREE.Mesh(new THREE.BoxGeometry(1, 0.01, 1), [
    edge,
    edge,
    face,
    edge,
    edge,
    edge,
  ]);
}

function shadowTexture() {
  return canvasTexture(128, 128, (g) => {
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(28,25,23,0.5)");
    grad.addColorStop(1, "rgba(28,25,23,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  });
}

/**
 * Mounts the scroll-driven Photos intro on `canvas`. At the top of the page the Polaroid 600 floats and follows the
 * cursor; scrolling turns it toward the visitor, fires the flash, ejects a print, then pulls back to a top-down desk
 * where the print lands face down over `landing()`. Returns a cleanup function.
 */
export function mountPolaroid600(
  canvas: HTMLCanvasElement,
  glb: Promise<ArrayBuffer>,
  hooks: Hooks,
) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.6;
  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x3a2f25, 0.7));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(3, 6, 5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffe2c4, 1.4);
  rim.position.set(-4, 3, -3);
  scene.add(rim);

  /** The top-down desk view uses a long lens so the camera, standing on it, is seen from above rather than leaning. */
  const VIEW_FOV = 30;
  const DESK_FOV = 13;
  const deskTan = Math.tan(THREE.MathUtils.degToRad(DESK_FOV / 2));
  const view = new THREE.PerspectiveCamera(VIEW_FOV, 1, 0.05, 400);
  const tan = Math.tan(THREE.MathUtils.degToRad(view.fov / 2));
  const nearPos = new THREE.Vector3();
  const nearQuat = new THREE.Quaternion();
  const farPos = new THREE.Vector3();
  const farQuat = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    view.aspect = w / h;
    view.updateProjectionMatrix();
    // Close enough to fill the frame, far enough that the whole camera fits on narrow screens.
    const near = Math.max(6, 1.25 / (tan * view.aspect));
    nearPos.set(0, BASE + 0.9, near);
    nearQuat.setFromRotationMatrix(
      new THREE.Matrix4().lookAt(
        nearPos,
        new THREE.Vector3(0, BASE - 0.05, 0),
        up,
      ),
    );
    // The resting hero view: small, and sitting above the headline (at ~36% of the screen height).
    const far = Math.max(near * 2.1, 2.3 / (tan * view.aspect));
    farPos.set(0, BASE + 1.2, far);
    const drop = 0.28 * far * tan;
    farQuat.setFromRotationMatrix(
      new THREE.Matrix4().lookAt(
        farPos,
        new THREE.Vector3(0, BASE - drop, 0),
        up,
      ),
    );
  };
  resize();
  addEventListener("resize", resize);

  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  const onPointer = (e: PointerEvent) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1;
    pointer.y = (e.clientY / innerHeight) * 2 - 1;
  };
  addEventListener("pointermove", onPointer, { passive: true });

  let raf = 0;
  let stopped = false;
  // A GPU reset or a backgrounded mobile tab can drop the context; the page falls back to the still camera.
  const onLost = () => {
    if (stopped) return;
    cancelAnimationFrame(raf);
    hooks.onError();
  };
  canvas.addEventListener("webglcontextlost", onLost);

  (async () => {
    const fonts = Promise.all([
      document.fonts?.load('64px "Permanent Marker"'),
      document.fonts?.load('64px "DK Cinnabar Brush"'),
      document.fonts?.load('500 32px "Caveat"'),
    ]).catch(() => {});
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const deskEl = hooks.desk?.() ?? null;
    const [gltf, wood] = await Promise.all([
      glb.then((data) => loader.parseAsync(data, "")),
      deskEl?.dataset.wood
        ? new THREE.TextureLoader()
            .loadAsync(deskEl.dataset.wood)
            .catch(() => null)
        : null,
      fonts,
    ]);
    if (stopped) return;

    // Normalize the model: centered, longest side 2, resting on the desk at y = 0.
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    model.position.sub(box.getCenter(new THREE.Vector3()));
    const body = new THREE.Group();
    body.add(model);
    body.scale.setScalar(2 / Math.max(size.x, size.y, size.z));
    const camera = new THREE.Group();
    camera.add(body);
    scene.add(camera);

    let flashGlass: THREE.MeshStandardMaterial | undefined;
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (/GLASS_PINK/.test(o.name)) {
        flashGlass = (o.material as THREE.MeshStandardMaterial).clone();
        flashGlass.emissive = new THREE.Color(0xffffff);
        flashGlass.emissiveIntensity = 0;
        o.material = flashGlass;
      }
    });
    const flashLight = new THREE.PointLight(0xfff8f0, 0, 10, 1.5);
    flashLight.position.copy(FLASH_AT).add(new THREE.Vector3(0, 0, 0.4));
    camera.add(flashLight);

    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTexture(),
      transparent: true,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.001;
    scene.add(shadow);

    // The desk: a wooden slab with edges, the same tile as the page's desk on top, the other prints already on it.
    const fadeIns: THREE.Material[] = [];
    const deskGroup = new THREE.Group();
    deskGroup.visible = false;
    scene.add(deskGroup);
    let deskTop: THREE.MeshBasicMaterial | undefined;
    let deskSlab: THREE.Mesh | undefined;
    let deskShadow: THREE.Mesh | undefined;
    const laid: { card: HTMLElement; mesh: THREE.Mesh; shade: THREE.Mesh }[] =
      [];
    const shadowMats = new Set<THREE.Material>();
    const blobMat = () => {
      const m = new THREE.MeshBasicMaterial({
        map: shadowTexture(),
        transparent: true,
        depthWrite: false,
      });
      shadowMats.add(m);
      return m;
    };
    const blob = (mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      m.rotation.x = -Math.PI / 2;
      return m;
    };
    if (deskEl && wood) {
      wood.colorSpace = THREE.SRGBColorSpace;
      wood.wrapS = wood.wrapT = THREE.RepeatWrapping;
      wood.anisotropy = 8;
      deskTop = new THREE.MeshBasicMaterial({ map: wood, toneMapped: false });
      const side = new THREE.MeshStandardMaterial({
        color: 0x4f3119,
        roughness: 0.65,
      });
      deskSlab = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [
        side,
        side,
        deskTop,
        side,
        side,
        side,
      ]);
      const ds = blobMat();
      deskShadow = blob(ds);
      deskGroup.add(deskShadow, deskSlab);
      fadeIns.push(deskTop, side, ds);
      for (const card of deskEl.querySelectorAll<HTMLElement>(
        "li:not(.soon-slot) .polaroid",
      )) {
        const mesh = await laidPrint(card);
        if (stopped) return;
        const sm = blobMat();
        const shade = blob(sm);
        deskGroup.add(shade, mesh);
        fadeIns.push(...(mesh.material as THREE.Material[]), sm);
        laid.push({ card, mesh, shade });
      }
    }
    const printShadowMat = blobMat();
    const printShadow = blob(printShadowMat);
    printShadow.visible = false;
    scene.add(printShadow);

    const spot = hooks.landing();
    const { print, W, L } = buildPrint(spot ? spot.height / spot.width : 1.2);
    scene.add(print);

    // Model-space ejection path: starts inside the slot, ends sticking out the front.
    const ejectStart = new THREE.Vector3(SLOT.x, SLOT.y, SLOT.z - L / 2 - 0.05);
    const ejectEnd = new THREE.Vector3(
      SLOT.x,
      SLOT.y - 0.02,
      SLOT.z + L / 2 - 0.12,
    );
    const TURN_FROM = -0.6;
    const TURN_TO = -0.22;
    const CAMERA_PRINTS = 1.4;
    const SLOT_PAD = 24;

    const restPose = new THREE.Object3D();
    restPose.position.set(0, BASE, 0);
    restPose.rotation.y = TURN_TO;
    restPose.updateMatrixWorld(true);
    const printFrom = ejectEnd.clone().applyMatrix4(restPose.matrixWorld);
    const quatFrom = restPose.quaternion.clone();

    // The camera's footprint standing on the desk, to size it next to the prints like a real Polaroid 600.
    camera.rotation.set(0, TURN_TO, 0);
    camera.updateMatrixWorld(true);
    const footBox = new THREE.Box3()
      .setFromObject(body)
      .translate(camera.position.clone().negate());
    const foot = footBox.getSize(new THREE.Vector3());
    camera.rotation.set(0, 0, 0);
    const corner3 = new THREE.Vector3();
    let slotNeed = 0;
    const qUpright = new THREE.Quaternion();
    const euler = new THREE.Euler();
    let camFit = 1;
    const camSlot =
      deskEl?.querySelector<HTMLElement>("[data-camera-slot]") ?? null;
    const shotImg = camSlot?.querySelector<HTMLImageElement>("img") ?? null;

    const v2 = (x: number, y: number) => new THREE.Vector2(x, y);
    const toPos = new THREE.Vector3();
    const toQuat = new THREE.Quaternion();
    const printTo = new THREE.Vector3();
    const quatTo = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const zAxis = new THREE.Vector3(0, 0, 1);
    const flip = new THREE.Quaternion().setFromAxisAngle(zAxis, Math.PI);
    /** Top-down view where the 3D print is exactly as wide as the real one, sitting right on top of it. */
    const planDesk = () => {
      const target = hooks.landing();
      const vw = canvas.clientWidth;
      const vh = canvas.clientHeight;
      const pw = target?.width ?? Math.min(vw * 0.6, 280);
      const H = W / ((pw / vw) * 2 * deskTan * view.aspect);
      const halfW = H * deskTan * view.aspect;
      const halfH = H * deskTan;
      const tx = target ? target.x : vw / 2;
      const ty = target ? target.y : vh / 2;
      const ndc = (x: number, y: number) =>
        v2((x / vw) * 2 - 1, -((y / vh) * 2 - 1));
      // The camera is set down on its own spot on the desk; without one, opposite the print.
      const sr = camSlot?.getBoundingClientRect();
      const camNdc = sr?.width
        ? ndc(sr.left + sr.width / 2, sr.top + sr.height / 2)
        : ndc(tx < vw / 2 ? vw * 0.72 : vw * 0.28, vh * 0.42);
      const printNdc = ndc(tx, ty);
      // Screen-up is -z. Choose the view so the camera model lands at camNdc.
      const viewX = -camNdc.x * halfW;
      const viewZ = camNdc.y * halfH;
      // A real camera is about 1.4 prints wide; narrow screens fit it to its spot.
      const kk = (2 * halfW) / vw;
      camFit = (CAMERA_PRINTS * W) / foot.x;
      if (sr?.width) camFit = Math.min(camFit, (sr.width * kk) / foot.x);
      // Seen from above its top looms larger than its base, so make its spot tall enough for all of it, pushing the
      // prints after it down rather than letting the camera cover them. Measured as if straight below the lens, so the
      // spot doesn't change size as the page scrolls.
      if (camSlot && sr?.width) {
        let reach = 0;
        for (let i = 0; i < 8; i++) {
          corner3.set(
            i & 1 ? footBox.max.x : footBox.min.x,
            i & 2 ? footBox.max.y : footBox.min.y,
            i & 4 ? footBox.max.z : footBox.min.z,
          );
          const d = H - camFit * (restY + corner3.y);
          reach = Math.max(
            reach,
            Math.abs((camFit * corner3.z) / (d * deskTan)) * (vh / 2),
          );
        }
        const gap =
          parseFloat(getComputedStyle(camSlot.parentElement!).rowGap) || 0;
        const need = Math.ceil(
          Math.min(2 * reach + SLOT_PAD - gap, sr.width * 1.6),
        );
        if (Math.abs(need - slotNeed) > 2) {
          slotNeed = need;
          camSlot.style.minHeight = `${need}px`;
        }
      }
      printTo.set(
        viewX + printNdc.x * halfW,
        0.008,
        viewZ - printNdc.y * halfH,
      );
      toPos.set(viewX, H, viewZ);
      toLook.set(viewX, 0, viewZ);
      toQuat.setFromRotationMatrix(
        new THREE.Matrix4().lookAt(
          toPos,
          new THREE.Vector3(viewX, 0, viewZ),
          new THREE.Vector3(0, 0, -1),
        ),
      );
      quatTo
        .setFromAxisAngle(yAxis, -THREE.MathUtils.degToRad(target?.tilt ?? -3))
        .multiply(flip);

      // Lay the desk and its prints under where they sit on the page, at this final view's scale.
      if (!deskSlab || !deskEl || !deskTop) return;
      const k = (2 * halfW) / vw;
      const at = (x: number, y: number, out: THREE.Vector3) => {
        const n = ndc(x, y);
        return out.set(viewX + n.x * halfW, 0, viewZ - n.y * halfH);
      };
      const r = deskEl.getBoundingClientRect();
      const T = 26 * k;
      at(r.left + r.width / 2, r.top + r.height / 2, deskSlab.position).setY(
        -T / 2,
      );
      deskSlab.scale.set(r.width * k, T, r.height * k);
      deskShadow!.position.copy(deskSlab.position).setY(-T - 0.002);
      deskShadow!.position.z += 24 * k;
      deskShadow!.scale.set(r.width * k * 1.25, r.height * k * 1.2, 1);
      const rx = r.width / 512;
      const ry = r.height / 512;
      wood!.repeat.set(rx, ry);
      wood!.offset.set(0, Math.ceil(ry) - ry);
      for (const { card, mesh, shade } of laid) {
        const b = card.getBoundingClientRect();
        at(b.left + b.width / 2, b.top + b.height / 2, mesh.position).setY(
          0.006,
        );
        mesh.scale.set(card.offsetWidth * k, 1, card.offsetHeight * k);
        const tilt =
          parseFloat(getComputedStyle(card).getPropertyValue("--tilt")) || 0;
        mesh.rotation.y = -THREE.MathUtils.degToRad(tilt);
        shade.position.set(mesh.position.x, 0.003, mesh.position.z + 8 * k);
        shade.scale.set(
          card.offsetWidth * k * 1.3,
          card.offsetHeight * k * 1.25,
          1,
        );
      }
    };
    const land = new THREE.Vector3();
    const fromNow = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const qLand = new THREE.Quaternion();
    const qTmp = new THREE.Quaternion();
    const xAxis = new THREE.Vector3(1, 0, 0);
    const restY = (size.y / Math.max(size.x, size.y, size.z)) * 1 + 0.004;

    const ctrl = new THREE.Vector3();
    const look = new THREE.Vector3();
    const nearLook = new THREE.Vector3(0, BASE - 0.05, 0);
    const toLook = new THREE.Vector3();
    const upNow = new THREE.Vector3();
    const screenUp = new THREE.Vector3(0, 0, -1);
    const m4 = new THREE.Matrix4();

    /**
     * Once the camera is down, a cutout of it (and its shadow) as drawn, pinned to its spot on the page's desk. The page
     * keeps showing it there after the 3D view hands over.
     */
    let shotFor = "";
    const corner = new THREE.Vector3();
    const snapshot = () => {
      const key = `${canvas.clientWidth}x${canvas.clientHeight}:${camSlot?.offsetWidth}x${camSlot?.offsetHeight}`;
      if (!camSlot || !shotImg || key === shotFor) return;
      shotFor = key;
      const hidden = [deskGroup, print, printShadow].filter((o) => o.visible);
      hidden.forEach((o) => (o.visible = false));
      renderer.render(scene, view);
      const box = new THREE.Box3()
        .setFromObject(camera)
        .union(new THREE.Box3().setFromObject(shadow));
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (let i = 0; i < 8; i++) {
        corner
          .set(
            i & 1 ? box.max.x : box.min.x,
            i & 2 ? box.max.y : box.min.y,
            i & 4 ? box.max.z : box.min.z,
          )
          .project(view);
        const sx = ((corner.x + 1) / 2) * canvas.clientWidth;
        const sy = ((1 - corner.y) / 2) * canvas.clientHeight;
        x0 = Math.min(x0, sx);
        x1 = Math.max(x1, sx);
        y0 = Math.min(y0, sy);
        y1 = Math.max(y1, sy);
      }
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      x0 = Math.floor(x0);
      y0 = Math.floor(y0);
      const w = Math.min(Math.ceil(x1) - x0, cw);
      const h = Math.min(Math.ceil(y1) - y0, ch);
      x1 = x0 + w;
      y1 = y0 + h;
      const r = canvas.width / cw;
      const cut = document.createElement("canvas");
      cut.width = Math.round(w * r);
      cut.height = Math.round(h * r);
      if (cut.width > 0 && cut.height > 0) {
        // Draw just the camera's box into the canvas's corner, so it's whole even where it's below the fold.
        view.setViewOffset(cw, ch, x0, y0, w, h);
        renderer.setViewport(0, 0, w, h);
        renderer.render(scene, view);
        view.clearViewOffset();
        renderer.setViewport(0, 0, cw, ch);
        cut
          .getContext("2d")!
          .drawImage(
            canvas,
            0,
            canvas.height - cut.height,
            cut.width,
            cut.height,
            0,
            0,
            cut.width,
            cut.height,
          );
        const s = camSlot.getBoundingClientRect();
        const cq = (v: number) => `${((v / s.width) * 100).toFixed(3)}cqw`;
        shotImg.src = cut.toDataURL("image/webp", 0.92);
        Object.assign(shotImg.style, {
          left: cq(x0 - s.left),
          top: cq(y0 - s.top),
          width: cq(x1 - x0),
          translate: "none",
        });
      }
      hidden.forEach((o) => (o.visible = true));
      renderer.render(scene, view);
    };

    const tmpV = new THREE.Vector3();
    let last = performance.now();
    let lastDrawn = -1;
    // Compile every shader off the main thread where supported, so the first frame doesn't stall.
    await renderer.compileAsync(scene, view);
    if (stopped) return;

    const frame = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const p = hooks.progress();
      pointer.sx += (pointer.x - pointer.sx) * (1 - Math.exp(-dt * 4));
      pointer.sy += (pointer.y - pointer.sy) * (1 - Math.exp(-dt * 4));

      const T = TIMELINE;
      const hover = 1 - span(p, T.hover);
      const approach = easeInOut(span(p, T.approach));
      const flash = flashAt(p);

      // 1. At rest the camera floats and follows the cursor; scrolling turns it to face the visitor and moves in.
      // As the view pulls back it's set down upright on the desk, and stays there.
      const z = span(p, T.zoom);
      const lower = easeInOut(span(z, [0.02, 0.26]));
      qUpright.setFromEuler(
        euler.set(
          pointer.sy * 0.18 * hover,
          TURN_FROM +
            (TURN_TO - TURN_FROM) * approach +
            pointer.sx * 0.55 * hover,
          0,
        ),
      );
      camera.quaternion.copy(qUpright);
      camera.position.set(
        0,
        BASE + Math.sin(now / 900) * 0.05 * hover + (restY - BASE) * lower,
        0,
      );
      view.position.lerpVectors(farPos, nearPos, approach);
      view.quaternion.slerpQuaternions(farQuat, nearQuat, approach);

      // 2. Flash.
      if (flashGlass) flashGlass.emissiveIntensity = 12 * flash;
      flashLight.intensity = 40 * flash;

      // 3. The print slides out of the slot.
      const e = span(p, T.eject);
      print.visible = e > 0;
      if (e > 0) {
        tmpV.copy(ejectStart).lerp(ejectEnd, easeOut(e));
        // A slight motor stutter as the rollers grab the print.
        tmpV.z += Math.sin(e * Math.PI * 6) * 0.006 * (1 - e);
        camera.updateMatrixWorld(true);
        print.position.copy(tmpV.applyMatrix4(camera.matrixWorld));
        print.quaternion.copy(camera.quaternion);
      }

      // 4. Pull back over the desk, seen at an angle with its edges, then up to a top-down view; the print is taken
      // out of the slot, arcs over with a flutter, touches down short of its spot and slides in, face down.
      const fovNow =
        z > 0 ? VIEW_FOV + (DESK_FOV - VIEW_FOV) * easeInOut(z) : VIEW_FOV;
      if (view.fov !== fovNow) {
        view.fov = fovNow;
        view.updateProjectionMatrix();
      }
      if (z > 0) {
        planDesk();
        camera.scale.setScalar(1 + (camFit - 1) * lower);
        camera.position.y *= camera.scale.x;
        const k = easeInOut(z);
        // A curve through a high three-quarter view in front of the desk.
        ctrl.set(
          toPos.x * 0.45,
          Math.max(toPos.y * 0.55, nearPos.y + 1.5),
          Math.max(nearPos.z, toPos.z + toPos.y * 0.95),
        );
        view.position
          .copy(nearPos)
          .multiplyScalar((1 - k) * (1 - k))
          .addScaledVector(ctrl, 2 * k * (1 - k))
          .addScaledVector(toPos, k * k);
        look.lerpVectors(nearLook, toLook, easeInOut(clamp01(z * 1.15)));
        upNow
          .lerpVectors(up, screenUp, easeInOut(span(z, [0.15, 0.95])))
          .normalize();
        view.quaternion.setFromRotationMatrix(
          m4.lookAt(view.position, look, upNow),
        );

        const pk = span(z, [0.24, 0.64]);
        camera.updateMatrixWorld(true);
        fromNow.copy(ejectEnd).applyMatrix4(camera.matrixWorld);
        if (pk <= 0) {
          print.position.copy(fromNow);
          print.quaternion.copy(camera.quaternion);
        } else {
          dir.subVectors(printTo, fromNow).setY(0);
          const dist = dir.length();
          dir.normalize();
          land
            .copy(printTo)
            .addScaledVector(dir, -Math.min(0.45 * W, dist * 0.2))
            .setY(printTo.y);
          qLand.setFromAxisAngle(yAxis, 0.45).multiply(quatTo);
          const FLY = 0.78;
          if (pk < FLY) {
            const u = easeInOut(pk / FLY) * 0.5 + (pk / FLY) * 0.5;
            print.position.lerpVectors(fromNow, land, u);
            // Kept low relative to the view, so on a phone it doesn't fly up into the lens.
            print.position.y +=
              4 * Math.min(0.55 + dist * 0.06, toPos.y * 0.1) * u * (1 - u);
            print.quaternion.slerpQuaternions(
              camera.quaternion,
              qLand,
              easeInOut(clamp01(u * 1.15)),
            );
            print.quaternion.multiply(
              qTmp.setFromAxisAngle(
                xAxis,
                0.3 * Math.sin(u * Math.PI * 3) * (1 - u),
              ),
            );
          } else {
            const v = (pk - FLY) / (1 - FLY);
            const e = easeOut(v);
            print.position.lerpVectors(land, printTo, e);
            print.position.y +=
              0.03 * Math.sin(clamp01(v * 3) * Math.PI) * (1 - v);
            print.quaternion.slerpQuaternions(qLand, quatTo, e);
          }
        }
        const lift = Math.max(print.position.y - restY * 0.2, 0);
        printShadow.visible = pk > 0;
        printShadow.position.set(
          print.position.x,
          0.004,
          print.position.z + lift * 0.25,
        );
        printShadow.scale.set(
          W * (1.25 + lift * 0.8),
          L * (1.2 + lift * 0.8),
          1,
        );
        printShadowMat.opacity = clamp01(0.85 - lift * 0.35);
      } else {
        printShadow.visible = false;
        camera.scale.setScalar(1);
      }

      // The desk fades in as the view starts pulling back; dark mode dims its top like the page's desk.
      deskGroup.visible = z > 0;
      if (z > 0 && deskTop) {
        const a = clamp01(z / 0.12);
        fadeIns.forEach((m) => {
          m.transparent = a < 1 || shadowMats.has(m);
          m.opacity = a;
        });
        deskTop.color.setScalar(
          document.documentElement.dataset.theme === "dark" ? 0.55 : 1,
        );
      }
      // The camera's contact shadow darkens and tightens as it comes down.
      shadow.scale.setScalar(camera.scale.x * (1.15 - 0.15 * lower));
      shadowMat.opacity = 0.6 + 0.4 * lower;

      // Once the print has landed and nothing is moving, stop drawing.
      const settled = p >= 1;
      if (!settled || lastDrawn !== 1) renderer.render(scene, view);
      if (z >= 1) snapshot();
      if (lastDrawn === -1) hooks.onReady();
      lastDrawn = settled ? 1 : p;
      if (!stopped) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  })().catch(() => {
    if (!stopped) hooks.onError();
  });

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    removeEventListener("resize", resize);
    removeEventListener("pointermove", onPointer);
    canvas.removeEventListener("webglcontextlost", onLost);
    scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          m.map?.dispose();
          m.dispose();
        });
      }
    });
    pmrem.dispose();
    renderer.dispose();
  };
}
