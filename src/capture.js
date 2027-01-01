import * as Cesium from 'cesium';
import { addGoogleTiles } from './tiles.js';

const token = import.meta.env.VITE_CESIUM_ION_TOKEN;
if (token) {
  Cesium.Ion.defaultAccessToken = token;
}

const statusEl = document.getElementById('status');
const btnPreview = document.getElementById('btnPreview');
const btnCapture = document.getElementById('btnCapture');

function setStatus(msg) {
  statusEl.textContent = msg;
  console.log('[capture]', msg);
}

const viewer = new Cesium.Viewer('cesiumContainer', {
  animation: false,
  baseLayerPicker: false,
  fullscreenButton: false,
  geocoder: false,
  homeButton: false,
  infoBox: false,
  navigationHelpButton: false,
  sceneModePicker: false,
  selectionIndicator: false,
  timeline: false,
  vrButton: false,
  shadows: false,
  shouldAnimate: false,
  contextOptions: {
    webgl: {
      preserveDrawingBuffer: true,
    },
  },
});

viewer.resolutionScale = 1.0;
viewer.scene.skyAtmosphere.show = true;
viewer.scene.fog.enabled = false;
viewer.scene.globe.show = false;

let tileset = null;
let isCapturing = false;

async function init() {
  btnCapture.disabled = true;
  tileset = await addGoogleTiles(viewer);
  if (!tileset) {
    setStatus('ERROR: Google 3D Tiles failed to load. Check .env.local token.');
    return;
  }
  // Sharper LOD for 3DGS dataset capture
  tileset.maximumScreenSpaceError = 2;
  tileset.preloadWhenHidden = true;
  frameTarget();
  btnCapture.disabled = false;
  setStatus('Ready. Click "Start Orbit Capture" to capture frames + transforms.json.');

  // Support auto-start via ?autostart=1 for scripted testing
  const params = new URLSearchParams(window.location.search);
  if (params.get('autostart') === '1') {
    if (params.get('session')) document.getElementById('session').value = params.get('session');
    if (params.get('views')) document.getElementById('viewsPerRing').value = params.get('views');
    if (params.get('pitches')) document.getElementById('pitches').value = params.get('pitches');
    if (params.get('radius')) document.getElementById('radius').value = params.get('radius');
    setTimeout(() => runCapture(), 1500);
  }
}

function getConfig() {
  const session = document.getElementById('session').value.trim() || 'capture';
  const lat = parseFloat(document.getElementById('lat').value);
  const lon = parseFloat(document.getElementById('lon').value);
  const height = parseFloat(document.getElementById('height').value);
  const radius = parseFloat(document.getElementById('radius').value);
  const viewsPerRing = parseInt(document.getElementById('viewsPerRing').value, 10);
  const pitches = document
    .getElementById('pitches')
    .value.split(',')
    .map((s) => parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n));
  const maxWait = parseInt(document.getElementById('maxWait').value, 10) || 4000;
  return { session, lat, lon, height, radius, viewsPerRing, pitches, maxWait };
}

function frameTarget() {
  const { lat, lon, height, radius } = getConfig();
  const center = Cesium.Cartesian3.fromDegrees(lon, lat, height);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  viewer.camera.lookAtTransform(
    enu,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(330),
      Cesium.Math.toRadians(-35),
      radius
    )
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
}

function waitNextPostRender() {
  return new Promise((resolve) => {
    const remove = viewer.scene.postRender.addEventListener(() => {
      remove();
      resolve();
    });
    viewer.scene.requestRender();
  });
}

async function waitForTilesLoaded(maxWaitMs) {
  const start = performance.now();
  // Always let at least 3 frames render after moving the camera so tile requests queue
  for (let i = 0; i < 3; i++) {
    await waitNextPostRender();
  }
  while (performance.now() - start < maxWaitMs) {
    if (tileset && tileset.tilesLoaded) {
      // Wait 2 more frames so decoded textures upload cleanly
      await waitNextPostRender();
      await waitNextPostRender();
      return true;
    }
    await waitNextPostRender();
  }
  return false;
}

/**
 * Compute Nerfstudio OpenGL camera-to-world 4x4 matrix in local ENU coordinates
 * centered at `center` (right-handed, +X East, +Y North, +Z Up; camera +X Right,
 * +Y Up, +Z Backward / -direction).
 */
function computeCameraToWorldEnu(ecefToEnu) {
  const cam = viewer.camera;
  const posEnu = Cesium.Matrix4.multiplyByPoint(
    ecefToEnu,
    cam.positionWC,
    new Cesium.Cartesian3()
  );
  const rightEnu = Cesium.Cartesian3.normalize(
    Cesium.Matrix4.multiplyByPointAsVector(
      ecefToEnu,
      cam.rightWC,
      new Cesium.Cartesian3()
    ),
    new Cesium.Cartesian3()
  );
  const upEnu = Cesium.Cartesian3.normalize(
    Cesium.Matrix4.multiplyByPointAsVector(
      ecefToEnu,
      cam.upWC,
      new Cesium.Cartesian3()
    ),
    new Cesium.Cartesian3()
  );
  const backW = Cesium.Cartesian3.negate(cam.directionWC, new Cesium.Cartesian3());
  const backEnu = Cesium.Cartesian3.normalize(
    Cesium.Matrix4.multiplyByPointAsVector(
      ecefToEnu,
      backW,
      new Cesium.Cartesian3()
    ),
    new Cesium.Cartesian3()
  );

  return [
    [rightEnu.x, upEnu.x, backEnu.x, posEnu.x],
    [rightEnu.y, upEnu.y, backEnu.y, posEnu.y],
    [rightEnu.z, upEnu.z, backEnu.z, posEnu.z],
    [0, 0, 0, 1],
  ];
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`${url} failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

async function runCapture() {
  if (isCapturing) return;
  isCapturing = true;
  btnCapture.disabled = true;
  btnPreview.disabled = true;

  try {
    const cfg = getConfig();
    const center = Cesium.Cartesian3.fromDegrees(cfg.lon, cfg.lat, cfg.height);
    const enuToEcef = Cesium.Transforms.eastNorthUpToFixedFrame(center);
    const ecefToEnu = Cesium.Matrix4.inverseTransformation(
      enuToEcef,
      new Cesium.Matrix4()
    );

    const startRes = await postJson('/api/spirula-capture/start', {
      session: cfg.session,
    });

    const canvas = viewer.scene.canvas;
    const w = canvas.width;
    const h = canvas.height;
    const fovy = viewer.camera.frustum.fovy;
    const fl = (0.5 * h) / Math.tan(0.5 * fovy);

    const frames = [];
    const seedPoints = [];
    const maxSeedDist = cfg.radius * 3.5;

    // Offscreen 2D canvas for reading exact pixel RGB at picked 3D surface points
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = w;
    sampleCanvas.height = h;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    const clientW = canvas.clientWidth || w;
    const clientH = canvas.clientHeight || h;
    const gridX = 28;
    const gridY = 16;

    const total = cfg.pitches.length * cfg.viewsPerRing;
    let idx = 0;

    for (let r = 0; r < cfg.pitches.length; r++) {
      const pitchDeg = cfg.pitches[r];
      for (let i = 0; i < cfg.viewsPerRing; i++) {
        // Offset alternate rings slightly in azimuth for better angular coverage
        const azimuthOffset = (r % 2) * (180 / cfg.viewsPerRing);
        const headingDeg = (i * 360) / cfg.viewsPerRing + azimuthOffset;

        viewer.camera.lookAtTransform(
          enuToEcef,
          new Cesium.HeadingPitchRange(
            Cesium.Math.toRadians(headingDeg),
            Cesium.Math.toRadians(pitchDeg),
            cfg.radius
          )
        );
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

        setStatus(
          `Capturing ${idx + 1}/${total} (pitch ${pitchDeg}°, az ${headingDeg.toFixed(0)}°, seeds: ${seedPoints.length})...`
        );
        await waitForTilesLoaded(cfg.maxWait);

        // Capture right after a fresh render
        await waitNextPostRender();
        const dataUrl = canvas.toDataURL('image/png');
        const filename = `frame_${String(idx).padStart(4, '0')}.png`;

        // Sample real 3D surface points directly from the Google 3D Tiles depth buffer
        if (viewer.scene.pickPositionSupported) {
          sampleCtx.drawImage(canvas, 0, 0, w, h);
          const imgData = sampleCtx.getImageData(0, 0, w, h).data;
          const winPos = new Cesium.Cartesian2();
          const enuPt = new Cesium.Cartesian3();

          for (let gy = 0; gy < gridY; gy++) {
            const v = (gy + 0.5) / gridY;
            const pyCss = v * clientH;
            const pyImg = Math.min(h - 1, Math.floor(v * h));
            for (let gx = 0; gx < gridX; gx++) {
              const u = (gx + 0.5) / gridX;
              const pxCss = u * clientW;
              const pxImg = Math.min(w - 1, Math.floor(u * w));
              winPos.x = pxCss;
              winPos.y = pyCss;
              const worldPos = viewer.scene.pickPosition(winPos);
              if (!Cesium.defined(worldPos)) continue;
              Cesium.Matrix4.multiplyByPoint(ecefToEnu, worldPos, enuPt);
              const dist = Math.hypot(enuPt.x, enuPt.y, enuPt.z);
              if (!Number.isFinite(dist) || dist > maxSeedDist) continue;
              const off = (pyImg * w + pxImg) * 4;
              seedPoints.push(
                `${enuPt.x.toFixed(4)} ${enuPt.y.toFixed(4)} ${enuPt.z.toFixed(4)} ${imgData[off]} ${imgData[off + 1]} ${imgData[off + 2]}`
              );
            }
          }
        }

        await postJson('/api/spirula-capture/frame', {
          session: cfg.session,
          filename,
          dataUrl,
        });

        frames.push({
          file_path: `images/${filename}`,
          transform_matrix: computeCameraToWorldEnu(ecefToEnu),
        });
        idx++;
      }
    }

    const transforms = {
      camera_model: 'OPENCV',
      w,
      h,
      fl_x: fl,
      fl_y: fl,
      cx: 0.5 * w,
      cy: 0.5 * h,
      k1: 0.0,
      k2: 0.0,
      p1: 0.0,
      p2: 0.0,
      frames,
    };

    let seedPly = null;
    if (seedPoints.length > 0) {
      seedPly =
        [
          'ply',
          'format ascii 1.0',
          `element vertex ${seedPoints.length}`,
          'property float x',
          'property float y',
          'property float z',
          'property uchar red',
          'property uchar green',
          'property uchar blue',
          'end_header',
          ...seedPoints,
        ].join('\n') + '\n';
    }

    const finishRes = await postJson('/api/spirula-capture/finish', {
      session: cfg.session,
      transforms,
      seedPly,
    });

    setStatus(
      `DONE! Saved ${frames.length} frames (${w}x${h}) + ${seedPoints.length} 3D seed points to:\n${finishRes.dir}`
    );
    window.__SPIRULA_CAPTURE_DONE__ = finishRes;
  } catch (err) {
    setStatus(`ERROR: ${err.message}`);
    window.__SPIRULA_CAPTURE_ERROR__ = String(err);
  } finally {
    isCapturing = false;
    btnCapture.disabled = false;
    btnPreview.disabled = false;
  }
}

btnPreview.addEventListener('click', frameTarget);
btnCapture.addEventListener('click', runCapture);

init();
