import { readFile, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

function mimeTypeForAsset(rel: string): string {
  if (rel.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (rel.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

/**
 * Local dev-only middleware serving optional PitchPlease assets without
 * redistributing model weights inside public `dist/` production builds.
 */
function pitchpleaseDevPlugin(): Plugin {
  const pkgRoot = resolve(
    import.meta.dirname,
    "node_modules/@markusstrasser/pitchplease",
  );
  const assetCache = new Map<string, Buffer>();

  return {
    name: "pitchplease-local-dev",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url ?? "").split("?")[0];
        if (!cleanUrl.startsWith("/pitchplease/")) return next();
        const rel = cleanUrl.slice("/pitchplease/".length);
        const src = resolve(pkgRoot, rel);
        if (!src.startsWith(pkgRoot + sep)) {
          return next();
        }
        const cached = assetCache.get(src);
        if (cached) {
          res.statusCode = 200;
          res.setHeader("Content-Type", mimeTypeForAsset(rel));
          res.end(cached);
          return;
        }
        void (async () => {
          try {
            const st = await stat(src);
            if (!st.isFile()) return next();
            const buf = await readFile(src);
            assetCache.set(src, buf);
            res.statusCode = 200;
            res.setHeader("Content-Type", mimeTypeForAsset(rel));
            res.end(buf);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === "ENOENT") return next();
            res.statusCode = 500;
            res.end("PitchPlease asset read error");
          }
        })();
      });
    },
  };
}

export default defineConfig({
  base: "./",
  server: {
    watch: {
      usePolling: true,
      interval: 1000,
      ignored: [
        "**/node_modules/**",
        "**/.git/**",
        "**/dist/**",
        "**/test-results/**",
        "**/playwright-report/**",
        "**/Piano-Lab-3.html",
      ],
    },
  },
  optimizeDeps: { exclude: ["@markusstrasser/pitchplease"] },
  plugins: [pitchpleaseDevPlugin()],
  test: { include: ["tests/**/*.test.ts"] },
});
