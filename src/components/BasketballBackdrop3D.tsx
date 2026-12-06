import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadCachedGltf } from '../game/assetCache';
import basketballMapUrl from '../game/map/Basketball.glb?url';

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function BasketballBackdrop3D() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [modelReady, setModelReady] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let frameId = 0;
    let orbitAngle = 0.65;
    let elapsed = 0;
    let pointerX = 0;
    let pointerY = 0;
    let smoothPointerX = 0;
    let smoothPointerY = 0;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setContextLost(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const width = container.clientWidth || window.innerWidth;
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.2, 200);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmrem.dispose();

    const hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x365314, 1.25);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff1d0, 2.25);
    sunLight.position.set(16, 24, 14);
    if (!isSoftwareGl) {
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 70;
      const d = 14;
      sunLight.shadow.camera.left = -d;
      sunLight.shadow.camera.right = d;
      sunLight.shadow.camera.top = d;
      sunLight.shadow.camera.bottom = -d;
      sunLight.shadow.bias = -0.0005;
    }
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.9);
    rimLight.position.set(-18, 10, -16);
    scene.add(rimLight);

    const pivot = new THREE.Group();
    scene.add(pivot);

    let loadedScene: THREE.Object3D | null = null;
    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    void loadCachedGltf(basketballMapUrl)
      .then(({ gltf }) => {
        if (disposed) return;

        const root = gltf.scene;
        root.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(root);
        const center = new THREE.Vector3();
        const size = new THREE.Vector3();
        box.getCenter(center);
        box.getSize(size);

        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const targetSpan = 16.5;
        const uniformScale = targetSpan / maxDim;

        root.position.set(-center.x, -center.y, -center.z);
        pivot.scale.setScalar(uniformScale);
        pivot.position.set(1.6, -0.5, 0);

        root.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            mesh.castShadow = !isSoftwareGl;
            mesh.receiveShadow = !isSoftwareGl;
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const mat of mats) {
              if (!mat) continue;
              const stdMat = mat as THREE.MeshStandardMaterial;
              if (stdMat.map) {
                stdMat.map.colorSpace = THREE.SRGBColorSpace;
                stdMat.map.anisotropy = isSoftwareGl ? 1 : Math.min(4, maxAniso);
                stdMat.map.needsUpdate = true;
              }
              if ('envMapIntensity' in stdMat) {
                stdMat.envMapIntensity = 0.85;
              }
            }
          }
        });

        pivot.add(root);
        loadedScene = root;
        setModelReady(true);
      })
      .catch(() => {
        // Keep park image backdrop cleanly visible if GLB fails
      });

    const onResize = () => {
      if (disposed || !container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    const onPointerMove = (e: PointerEvent) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      pointerX = nx;
      pointerY = ny;
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };

    const onContextRestored = () => {
      setContextLost(false);
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    let lastTime = performance.now();

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = typeof gl.fenceSync === 'function' ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 8);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 75);
        }
      };
      frameId = window.setTimeout(poll, 8);
    };

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05);
      lastTime = now;
      elapsed += dt;

      orbitAngle += dt * 0.16;
      smoothPointerX += (pointerX - smoothPointerX) * Math.min(1, dt * 4);
      smoothPointerY += (pointerY - smoothPointerY) * Math.min(1, dt * 4);

      if (loadedScene) {
        pivot.position.y = -0.4 + Math.sin(elapsed * 0.9) * 0.18;
      }

      const radius = 17.2;
      const camX = Math.cos(orbitAngle + smoothPointerX * 0.18) * radius;
      const camZ = Math.sin(orbitAngle + smoothPointerX * 0.18) * radius;
      const camY = 8.4 - smoothPointerY * 0.85;

      camera.position.set(camX, camY, camZ);
      camera.lookAt(1.1, -0.35, 0);

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat) continue;
            const stdMat = mat as THREE.MeshStandardMaterial;
            stdMat.map?.dispose();
            stdMat.normalMap?.dispose();
            stdMat.roughnessMap?.dispose();
            stdMat.metalnessMap?.dispose();
            mat.dispose();
          }
        }
      });

      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="absolute inset-0 overflow-hidden bg-[#152847]">
      {/* Deep park streetball backdrop image */}
      <img
        src="/src/assets/images/park_basketball_backdrop_1796570629175.jpg"
        alt="Terrain de basketball en plein air dans un parc ensoleillé"
        className="absolute inset-0 w-full h-full object-cover object-center scale-105"
      />

      {/* Warm sunlit atmospheric gradient wash so foreground UI stays crisp */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(circle at 66% 48%, rgba(14, 30, 58, 0.12) 0%, rgba(12, 24, 48, 0.45) 60%, rgba(9, 17, 36, 0.78) 100%)',
        }}
      />

      {/* Live rotating 3D Basketball court scene */}
      {!contextLost && (
        <div
          ref={mountRef}
          className={`absolute inset-0 transition-opacity duration-700 ${
            modelReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
}
