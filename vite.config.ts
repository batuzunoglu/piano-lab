import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const PITCHPLEASE_ASSETS = [
  "engine/worklet.js",
  "engine/incport.wasm",
  "engine/incport-relaxed.wasm",
  "models/piano.bin",
];

function mimeTypeForAsset(rel: string): string {
  if (rel.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (rel.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

function pitchpleaseAssetsPlugin(): Plugin {
  const pkgRoot = resolve(
    import.meta.dirname,
    "node_modules/@markusstrasser/pitchplease",
  );
  let outDir = "dist";

  const attachMiddleware = (middlewares: {
    use: (
      handler: (
        req: { url?: string },
        res: {
          statusCode: number;
          setHeader: (k: string, v: string) => void;
          end: (data: Buffer) => void;
        },
        next: () => void,
      ) => void,
    ) => void;
  }) => {
    middlewares.use((req, res, next) => {
      const cleanUrl = (req.url ?? "").split("?")[0];
      if (!cleanUrl.startsWith("/pitchplease/")) return next();
      const rel = cleanUrl.slice("/pitchplease/".length);
      if (!PITCHPLEASE_ASSETS.includes(rel)) return next();
      const src = resolve(pkgRoot, rel);
      if (!existsSync(src)) return next();
      res.statusCode = 200;
      res.setHeader("Content-Type", mimeTypeForAsset(rel));
      res.end(readFileSync(src));
    });
  };

  return {
    name: "pitchplease-offline-assets",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
    closeBundle() {
      for (const rel of PITCHPLEASE_ASSETS) {
        const src = resolve(pkgRoot, rel);
        if (!existsSync(src)) continue;
        const dst = resolve(import.meta.dirname, outDir, "pitchplease", rel);
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(src, dst);
      }
    },
  };
}

export default defineConfig({
  base: "./",
  optimizeDeps: { exclude: ["@markusstrasser/pitchplease"] },
  plugins: [pitchpleaseAssetsPlugin()],
  test: { include: ["tests/**/*.test.ts"] },
});
