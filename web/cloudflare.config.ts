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
      VECTORS: bindings.vectorize({ name: "vakomana-vectors" }),
    },
  }),
});
