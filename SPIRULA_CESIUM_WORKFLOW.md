# Spirula Studio + CesiumJS 3D Pipeline Notes

Summary of setup, tools built, experiments run, and reusable commands for generating 3D Gaussian Splats (`.spz` / `.ply`) and textured meshes (`.glb`) from CesiumJS Google Photorealistic 3D Tiles using **Spirula Studio** on Apple Silicon macOS.

---

## 1. Spirula Studio Installation & CLI Setup

- **Source:** [harry7557558/spirula-studio](https://github.com/harry7557558/spirula-studio) (`v2026.12.30`, Apple Silicon `arm64` Vulkan/MoltenVK build)
- **Downloaded DMG:** `/Users/davidwaite/Downloads/spirula-2026.12.30-macos-vulkan-arm64.dmg` (86 MB)
- **Installed App:** `/Applications/Spirula Studio.app`
- **CLI Symlink on `PATH`:**
  ```bash
  ln -sf "/Applications/Spirula Studio.app/Contents/MacOS/spirula" /opt/homebrew/bin/spirula
  ```
- **macOS Approval:** Opened `Spirula Studio.app` once from Applications to clear ad-hoc signature block (`exit 137`). Verified `spirula --help` exits `0`.

### CLI Capabilities
The `spirula` CLI exposes nearly the entire desktop pipeline headlessly:
- **Pipeline:** `sfm`, `sam`, `geometry`, `dense`, `train`, `mesh`
- **Export & Render:** `export` (`.ply`, `.compressed.ply`, `.spz`, `.glb`, `.sog`, `.usd`/`.usdz`), `export-bg`, `render`, `encode`
- **Sensors & Alignment:** `e57`, `lidar`, `rosbag`, `marker`, `partition`
- **Live Viewer:** `spirula train` automatically serves a web viewer at `http://localhost:7007/`.
- **GUI-only:** Interactive viewport orbiting/cropping, manual camera keyframing, and visual point clicking.

---

## 2. CesiumJS → Spirula Orbit Capture Tool (`return-them-home`)

Added a **dev-only** orbit capture tool to `/Users/davidwaite/code/return-them-home` that reuses the existing CesiumJS + Google Photorealistic 3D Tiles setup (`.env.local`, `src/tiles.js`) without affecting `index.html` or production builds:

- **`capture.html`** — Minimal UI to configure `session`, `lat`, `lon`, `height`, `radius`, `viewsPerRing`, `pitches`, and `maxWait`.
- **`src/capture.js`** — Orbits the target across multiple pitch rings, waits for `tileset.tilesLoaded` at each stop, captures clean `1280×720` WebGL PNG frames, computes exact local ENU Nerfstudio OpenGL camera-to-world matrices (`transforms.json`), and samples real 3D surface `(x, y, z, r, g, b)` points directly from the 3D Tiles depth buffer (`viewer.scene.pickPosition`) into `seed.ply`.
- **`vite.config.js`** — Added a `serve`-only middleware plugin (`spirulaCapturePlugin`) exposing:
  - `POST /api/spirula-capture/start`
  - `POST /api/spirula-capture/frame`
  - `POST /api/spirula-capture/finish`
  Writes datasets into `./spirula-captures/<session>/`.
- **`.gitignore`** — Added `spirula-captures/` so local captures and training outputs are never committed.

---

## 3. Test Runs & Lessons Learned (British Museum)

### Run 1: Quick Smoke Test (`british_museum_test`)
- **Settings:** 32 views (2 rings × 16), `synthetic` preset, no seed cloud (`--random-init auto`, 100k random mid-air dots), 2,000 steps (1m 46s on Apple M4).
- **Result:** Confirmed the end-to-end camera math and CLI pipeline worked (`test_2k.ply` = 34 MB, `british_museum.spz` = 2.9 MB), with the British Museum recognizable in the center—but heavy "action painting" confetti around the edges (`PSNR ~21–22 dB`, `SSIM ~0.52`).
- **Root Causes of Noise:**
  1. 100,000 random floating seed points in mid-air.
  2. Only 2,000 steps (too few to prune floaters).
  3. Sparse 32-view coverage (22.5° spacing).
  4. `synthetic` preset used on an unbounded city horizon.

### Run 2: Clean HQ Run (`british_museum_hq` → `clean_15k`)
- **Fixes Applied:**
  1. **Real 3D surface seeding:** Sampled **32,256** exact surface points from Google 3D Tiles into `seed.ply` (`--seed-pointcloud`).
  2. **Denser multi-ring orbit:** **72 views** (`24` views × 3 pitch rings: `-25°`, `-42°`, `-62°`, radius `210 m`).
  3. **Outdoor preset + skybox:** `spirula train 3dgs` with `--background-mode skybox` and `15,000` steps.
- **Quality Jump:** Reached **PSNR ~33–34.5 dB** and **SSIM ~0.95+** (up from 21 dB / 0.52 SSIM).

---

## 4. Reusable Commands

### Start Capture Server
```bash
cd /Users/davidwaite/code/return-them-home
npm run dev
```
Open in browser:
```
http://localhost:5180/return-them-home/capture.html
```
*(Or auto-run via URL params: `?autostart=1&session=my_site&views=24&pitches=-25,-42,-62&radius=210`)*

### Train Clean 3DGS Model
```bash
spirula train 3dgs \
  --data "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq" \
  --data-format nerfstudio \
  --seed-pointcloud "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq/seed.ply" \
  --background-mode skybox \
  --num-iterations 15000 \
  --output-dir-prefix "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq/outputs" \
  --output-dir-name "clean_15k"
```

### Export Compressed Splat (`.spz`) & Textured Mesh (`.glb`)
```bash
# Compressed 3D Gaussian Splat (~18–25 MB for 1M splats)
spirula export \
  "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq/outputs/clean_15k" \
  "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq/outputs/clean_15k/british_museum_hq.spz"

# Textured GLB Mesh
spirula mesh \
  "/Users/davidwaite/code/return-them-home/spirula-captures/british_museum_hq/outputs/clean_15k" \
  --format glb --color texture
```

---

## 5. Disk Space Breakdown

| Item | Approximate Size | Keep After Export? |
|---|---|---|
| `images/` (72 PNGs) | ~158 MB | Optional (only to re-train) |
| `seed.ply` + `transforms.json` | ~1.1 MB | Optional |
| `clean_15k.tar` (optimizer state) | ~325 MB | No (only to resume training) |
| `clean_15k.ply` (1M uncompressed splats) | ~237 MB | Optional |
| **`british_museum_hq.spz` (final splat)** | **~18–25 MB** | **Yes** |
| **Textured `.glb` mesh** | **~5–30 MB** | **Yes** |
