import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const DEFAULT_RGB = [0.95, 0.69, 0.2];

export class Viewer {
  /** @param {HTMLElement} container */
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf3f4f6);

    // OpenSCAD uses Z as the up axis.
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(80, -120, 90);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, -1.5, 2);
    this.camera.add(sun);
    this.scene.add(this.camera);

    this.grid = this.makeGrid(200);
    this.scene.add(this.grid);
    this.axes = new THREE.AxesHelper(20);
    this.scene.add(this.axes);

    this.material = new THREE.MeshStandardMaterial({ color: 0xf2b134, metalness: 0.05, roughness: 0.55, flatShading: true });
    this.mesh = null;
    this.edges = null;

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  makeGrid(size) {
    const step = size > 400 ? 50 : size > 100 ? 10 : 5;
    const divisions = Math.max(2, Math.round(size / step));
    const grid = new THREE.GridHelper(divisions * step, divisions, 0x9ca3af, 0xd1d5db);
    grid.rotation.x = Math.PI / 2; // lie in the XY plane
    return grid;
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** @param {import("./stl.js").Mesh} mesh */
  setMesh(mesh, { fit = false } = {}) {
    if (this.mesh) {
      this.scene.remove(this.mesh, this.edges);
      this.mesh.geometry.dispose();
      this.edges.geometry.dispose();
    }
    let geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    if (mesh.colors) {
      // Per-triangle colors need unshared vertices: expand, then color each corner.
      geometry = geometry.toNonIndexed();
      const triCount = mesh.indices.length / 3;
      const colors = new Float32Array(triCount * 9);
      for (let t = 0; t < triCount; t++) {
        // Faces without a color (negative) get the default model color.
        const c = mesh.colors[t * 3] >= 0 ? mesh.colors.subarray(t * 3, t * 3 + 3) : DEFAULT_RGB;
        for (let v = 0; v < 3; v++) colors.set(c, t * 9 + v * 3);
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();

    this.material.vertexColors = Boolean(mesh.colors);
    this.material.color.set(mesh.colors ? 0xffffff : 0xf2b134);
    this.material.needsUpdate = true;
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, 30),
      new THREE.LineBasicMaterial({ color: 0x5b4210, transparent: true, opacity: 0.35 }),
    );
    this.scene.add(this.mesh, this.edges);

    const box = geometry.boundingBox;
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 1);
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    this.grid = this.makeGrid(Math.max(span * 2, 50));
    this.scene.add(this.grid);
    this.axes.scale.setScalar(Math.max(span / 40, 0.25));

    if (fit) this.fit();
    return size;
  }

  fit() {
    if (!this.mesh) return;
    const box = this.mesh.geometry.boundingBox;
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 10;
    const dist = radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.1;
    const dir = new THREE.Vector3(0.6, -1, 0.75).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 1000;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
  }

  clear() {
    if (!this.mesh) return;
    this.scene.remove(this.mesh, this.edges);
    this.mesh.geometry.dispose();
    this.edges.geometry.dispose();
    this.mesh = this.edges = null;
  }
}
