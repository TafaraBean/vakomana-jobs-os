import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "vakomana-web",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-28",
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: "d74276a3-ba64-4a2e-97e5-27c6cf7b8473", name: "vakomana-db" }),
      CORPUS: bindings.r2({ name: "vakomana-corpus" }),
      // Vectorize + Workers AI have no local simulation, so dev talks to the
      // real resources (see docs: remote bindings).
      VECTORS: bindings.vectorize({ name: "vakomana-vectors", dev: { remote: true } }),
      AI: bindings.ai({ dev: { remote: true } }),
      // Signs the beta session cookie (HMAC-SHA256). Real Worker secret on
      // Cloudflare (`cf workers secrets update SESSION_SECRET --worker vakomana-web`);
      // locally it comes from web/.dev.vars (gitignored).
      SESSION_SECRET: bindings.secret(),
      // DeepSeek OCR API key for image-only scans (see web/app/lib/ocr.ts).
      // Same setup as SESSION_SECRET: Worker secret in prod, web/.dev.vars in dev.
      DEEPSEEK_API_KEY: bindings.secret(),
    },
  }),
});
