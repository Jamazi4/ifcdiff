import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { DiffItem, DiffStatus, GeomPart, IfcModelData } from "./types";

export type SceneStatus = DiffStatus | "unchanged";

export const STATUS_COLORS: Record<SceneStatus, number> = {
  added: 0x16a34a,
  removed: 0xdc2626,
  modified: 0xf59e0b,
  unchanged: 0x94a3b8,
};

interface CameraTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

export class DiffViewer {
  onPick: ((globalId: string | null) => void) | null = null;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private resizeObserver: ResizeObserver;
  private rafId = 0;

  private groups: Record<SceneStatus, THREE.Group> = {
    added: new THREE.Group(),
    removed: new THREE.Group(),
    modified: new THREE.Group(),
    unchanged: new THREE.Group(),
  };
  private materials: Record<SceneStatus, THREE.MeshLambertMaterial>;
  private selectMaterials: Record<SceneStatus, THREE.MeshLambertMaterial>;
  private ghostMaterial: THREE.MeshLambertMaterial;

  private boxById = new Map<string, THREE.Box3>();
  private meshesById = new Map<string, THREE.Mesh[]>();
  private selectedId: string | null = null;
  private selectionBox: THREE.Box3Helper | null = null;
  private tween: CameraTween | null = null;
  private sceneRadius = 100;
  private pointerDown = new THREE.Vector2();

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.style.display = "block";
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x171a21);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1e6);
    this.camera.position.set(50, 50, 50);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 1.3);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-1.5, -0.5, -1);
    this.scene.add(fill);

    for (const g of Object.values(this.groups)) this.scene.add(g);

    const mat = (status: SceneStatus, opts: Partial<THREE.MeshLambertMaterialParameters> = {}) =>
      new THREE.MeshLambertMaterial({
        color: STATUS_COLORS[status],
        side: THREE.DoubleSide,
        ...opts,
      });
    this.materials = {
      added: mat("added"),
      removed: mat("removed"),
      // See-through so stacked modifications (e.g. a road surface above a
      // buried utility) remain visible through each other.
      modified: mat("modified", { transparent: true, opacity: 0.45, depthWrite: false }),
      unchanged: mat("unchanged", { transparent: true, opacity: 0.22, depthWrite: false }),
    };
    this.selectMaterials = {
      added: mat("added", { emissive: 0x335577 }),
      removed: mat("removed", { emissive: 0x335577 }),
      modified: mat("modified", {
        emissive: 0x335577,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      }),
      unchanged: mat("unchanged", { emissive: 0x335577 }),
    };
    this.ghostMaterial = mat("removed", {
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.renderer.domElement.addEventListener("pointerdown", (e) => {
      this.pointerDown.set(e.clientX, e.clientY);
    });
    this.renderer.domElement.addEventListener("pointerup", (e) => {
      const dx = e.clientX - this.pointerDown.x;
      const dy = e.clientY - this.pointerDown.y;
      if (dx * dx + dy * dy < 25) this.pick(e);
    });

    const animate = (time: number) => {
      this.rafId = requestAnimationFrame(animate);
      this.updateTween(time);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(animate);
  }

  dispose() {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.clearScene();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /**
   * Populate the scene. Removed elements come from the "before" model, everything
   * else from "after". All vertices are baked to world space minus a shared offset
   * so georeferenced models (huge coordinates) don't jitter in float32.
   */
  buildScene(before: IfcModelData, after: IfcModelData, items: DiffItem[]) {
    this.clearScene();

    const statusById = new Map<string, DiffStatus>();
    for (const item of items) statusById.set(item.globalId, item.status);

    interface Entry {
      globalId: string;
      status: SceneStatus;
      parts: GeomPart[];
      pickable: boolean;
      ghost: boolean;
    }
    const entries: Entry[] = [];
    const pushEntry = (
      model: IfcModelData,
      globalId: string,
      status: SceneStatus,
      ghost = false,
    ) => {
      const el = model.elements.get(globalId);
      const parts = el && model.geometry.get(el.expressID);
      if (parts) entries.push({ globalId, status, parts, pickable: !ghost, ghost });
    };

    for (const el of after.elements.values()) {
      const status = statusById.get(el.globalId) ?? "unchanged";
      pushEntry(after, el.globalId, status);
    }
    for (const item of items) {
      if (item.status === "removed") pushEntry(before, item.globalId, "removed");
      // For geometry changes also show the old shape as a red ghost.
      else if (item.status === "modified" && item.geometryChanged)
        pushEntry(before, item.globalId, "modified", true);
    }

    // Pass 1: shared offset from a representative world point of each entry.
    const probe = new THREE.Vector3();
    const probeMatrix = new THREE.Matrix4();
    const worldBounds = new THREE.Box3();
    for (const e of entries) {
      const part = e.parts[0];
      probeMatrix.fromArray(part.matrix);
      probe.set(part.vertices[0], part.vertices[1], part.vertices[2]).applyMatrix4(probeMatrix);
      worldBounds.expandByPoint(probe);
    }
    const offset = worldBounds.getCenter(new THREE.Vector3());

    // Pass 2: bake geometry.
    const sceneBounds = new THREE.Box3();
    for (const e of entries) {
      const geometry = bakeParts(e.parts, offset);
      const material = e.ghost ? this.ghostMaterial : this.materials[e.status];
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.globalId = e.globalId;
      mesh.userData.status = e.status;
      mesh.userData.pickable = e.pickable;
      mesh.renderOrder = e.status === "unchanged" || e.ghost ? 0 : 1;
      this.groups[e.status].add(mesh);

      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      if (!e.ghost) {
        const prev = this.boxById.get(e.globalId);
        this.boxById.set(e.globalId, prev ? prev.union(box) : box.clone());
      }
      const meshes = this.meshesById.get(e.globalId) ?? [];
      meshes.push(mesh);
      this.meshesById.set(e.globalId, meshes);
      sceneBounds.union(box);
    }

    if (!sceneBounds.isEmpty()) {
      this.sceneRadius = sceneBounds.getSize(new THREE.Vector3()).length() / 2 || 100;
      this.camera.near = Math.max(this.sceneRadius / 5000, 0.01);
      this.camera.far = this.sceneRadius * 50;
      this.camera.updateProjectionMatrix();
      this.frameBox(sceneBounds, false);
    }
  }

  setStatusVisible(status: SceneStatus, visible: boolean) {
    this.groups[status].visible = visible;
  }

  select(globalId: string | null) {
    if (this.selectedId) {
      for (const mesh of this.meshesById.get(this.selectedId) ?? []) {
        if (!mesh.userData.pickable) continue;
        mesh.material = this.materials[mesh.userData.status as SceneStatus];
      }
    }
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.dispose();
      this.selectionBox = null;
    }
    this.selectedId = globalId;
    if (!globalId) return;

    for (const mesh of this.meshesById.get(globalId) ?? []) {
      if (!mesh.userData.pickable) continue;
      mesh.material = this.selectMaterials[mesh.userData.status as SceneStatus];
    }
    const box = this.boxById.get(globalId);
    if (box) {
      this.selectionBox = new THREE.Box3Helper(box, 0xfacc15);
      this.scene.add(this.selectionBox);
    }
  }

  zoomTo(globalId: string) {
    const box = this.boxById.get(globalId);
    if (box) this.frameBox(box, true);
  }

  zoomAll() {
    const box = new THREE.Box3();
    for (const b of this.boxById.values()) box.union(b);
    if (!box.isEmpty()) this.frameBox(box, true);
  }

  private frameBox(box: THREE.Box3, animate: boolean) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
    const distance = (radius / Math.tan((this.camera.fov * Math.PI) / 360)) * 1.3;

    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 1e-9) direction.set(1, 1, 1);
    direction.normalize();
    const toPos = center.clone().add(direction.multiplyScalar(distance));

    if (!animate) {
      this.camera.position.copy(toPos);
      this.controls.target.copy(center);
      return;
    }
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: this.controls.target.clone(),
      toTarget: center,
      start: performance.now(),
      duration: 600,
    };
  }

  private updateTween(time: number) {
    if (!this.tween) return;
    const t = Math.min((time - this.tween.start) / this.tween.duration, 1);
    const k = t * t * (3 - 2 * t); // smoothstep
    this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, k);
    this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, k);
    if (t >= 1) this.tween = null;
  }

  private pick(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);

    const candidates: THREE.Mesh[] = [];
    for (const group of Object.values(this.groups)) {
      if (!group.visible) continue;
      for (const child of group.children) {
        if ((child as THREE.Mesh).userData.pickable) candidates.push(child as THREE.Mesh);
      }
    }
    // Ignore the transparent "unchanged" shell when a diff element is behind it.
    const hits = raycaster.intersectObjects(candidates, false);
    const diffHit = hits.find((h) => h.object.userData.status !== "unchanged");
    const hit = diffHit ?? hits[0];
    this.onPick?.(hit ? (hit.object.userData.globalId as string) : null);
  }

  private resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private clearScene() {
    for (const group of Object.values(this.groups)) {
      for (const child of [...group.children]) {
        group.remove(child);
        (child as THREE.Mesh).geometry?.dispose();
      }
    }
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.dispose();
      this.selectionBox = null;
    }
    this.boxById.clear();
    this.meshesById.clear();
    this.selectedId = null;
    this.tween = null;
  }
}

/**
 * Merge an element's parts into one BufferGeometry, transforming vertices to
 * world space (in float64) and subtracting `offset` before downcasting to float32.
 */
function bakeParts(parts: GeomPart[], offset: THREE.Vector3): THREE.BufferGeometry {
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.vertices.length / 6;
    indexCount += p.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);

  const m = new THREE.Matrix4();
  const nm = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    m.fromArray(p.matrix);
    nm.getNormalMatrix(m);
    const src = p.vertices;
    const count = src.length / 6;
    for (let i = 0; i < count; i++) {
      v.set(src[i * 6], src[i * 6 + 1], src[i * 6 + 2]).applyMatrix4(m).sub(offset);
      n.set(src[i * 6 + 3], src[i * 6 + 4], src[i * 6 + 5]).applyMatrix3(nm).normalize();
      positions[(vo + i) * 3] = v.x;
      positions[(vo + i) * 3 + 1] = v.y;
      positions[(vo + i) * 3 + 2] = v.z;
      normals[(vo + i) * 3] = n.x;
      normals[(vo + i) * 3 + 1] = n.y;
      normals[(vo + i) * 3 + 2] = n.z;
    }
    for (let i = 0; i < p.indices.length; i++) indices[io + i] = p.indices[i] + vo;
    vo += count;
    io += p.indices.length;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}
