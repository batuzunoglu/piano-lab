import { existsSync, readFileSync, statSync } from "node:fs";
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

  return {
    name: "pitchplease-local-dev",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url ?? "").split("?")[0];
        if (!cleanUrl.startsWith("/pitchplease/")) return next();
        const rel = cleanUrl.slice("/pitchplease/".length);
        const src = resolve(pkgRoot, rel);
        if (
          !src.startsWith(pkgRoot + sep) ||
          !existsSync(src) ||
          !statSync(src).isFile()
        ) {
          return next();
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", mimeTypeForAsset(rel));
        res.end(readFileSync(src));
      });
    },
  };
}

export default defineConfig({
  base: "./",
  optimizeDeps: { exclude: ["@markusstrasser/pitchplease"] },
  plugins: [pitchpleaseDevPlugin()],
  test: { include: ["tests/**/*.test.ts"] },
});
