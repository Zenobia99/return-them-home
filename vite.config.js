import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import cesium from 'vite-plugin-cesium';

// GitHub Pages serves this project from /return-them-home/.
// `vite-plugin-cesium` copies Cesium's static assets (Workers, Assets,
// Widgets, ThirdParty) and wires up CESIUM_BASE_URL automatically, so we
// never commit the Cesium build into the repo.
// Vite's dev-optimized Cesium bundle needs eval; production doesn't. Relax
// the CSP only for `vite dev` so the deployed policy stays strict.
const devCsp = {
  name: 'dev-csp-unsafe-eval',
  apply: 'serve',
  transformIndexHtml(html) {
    return html.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");
  },
};

// Dev-only middleware for saving Cesium orbit captures (PNGs + transforms.json)
// into ./spirula-captures/<session>/ for Spirula Studio CLI training.
const spirulaCapturePlugin = {
  name: 'spirula-capture-api',
  apply: 'serve',
  configureServer(server) {
    const baseDir = path.resolve(process.cwd(), 'spirula-captures');

    const readJsonBody = (req) =>
      new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
        req.on('error', reject);
      });

    const sanitizeSession = (name) =>
      String(name || 'capture').replace(/[^a-zA-Z0-9._-]/g, '_');

    server.middlewares.use(async (req, res, next) => {
      if (!req.url || !req.url.startsWith('/api/spirula-capture/')) {
        return next();
      }
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end('Method Not Allowed');
        return;
      }

      try {
        const body = await readJsonBody(req);
        const session = sanitizeSession(body.session);
        const sessionDir = path.join(baseDir, session);
        const imagesDir = path.join(sessionDir, 'images');

        if (req.url === '/api/spirula-capture/start') {
          fs.mkdirSync(imagesDir, { recursive: true });
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, dir: sessionDir }));
          return;
        }

        if (req.url === '/api/spirula-capture/frame') {
          fs.mkdirSync(imagesDir, { recursive: true });
          const filename = path.basename(String(body.filename || 'frame.png'));
          const base64 = String(body.dataUrl || '').replace(
            /^data:image\/\w+;base64,/,
            ''
          );
          const outPath = path.join(imagesDir, filename);
          fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, path: outPath }));
          return;
        }

        if (req.url === '/api/spirula-capture/finish') {
          fs.mkdirSync(sessionDir, { recursive: true });
          const outPath = path.join(sessionDir, 'transforms.json');
          fs.writeFileSync(
            outPath,
            JSON.stringify(body.transforms, null, 2),
            'utf8'
          );
          let seedPath = null;
          if (typeof body.seedPly === 'string' && body.seedPly.length > 0) {
            seedPath = path.join(sessionDir, 'seed.ply');
            fs.writeFileSync(seedPath, body.seedPly, 'utf8');
          }
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: true,
              dir: sessionDir,
              transforms: outPath,
              seedPly: seedPath,
            })
          );
          return;
        }

        res.statusCode = 404;
        res.end('Not Found');
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });
  },
};

export default defineConfig({
  base: '/return-them-home/',
  plugins: [cesium(), devCsp, spirulaCapturePlugin],
  server: {
    port: 5180,
    // Loopback only — pass `vite --host` when phone-testing on the LAN.
  },
  build: {
    // The high-quality British Museum model is ~15MB; don't warn about it.
    chunkSizeWarningLimit: 4096,
  },
});
