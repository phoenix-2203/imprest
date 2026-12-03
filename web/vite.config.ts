import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        owner: resolve(import.meta.dirname, "owner.html"),
        staff: resolve(import.meta.dirname, "staff.html"),
        proof: resolve(import.meta.dirname, "proof.html"),
      },
    },
  },
  server: { proxy: { "/api": "http://localhost:8787", "/report": "http://localhost:8787", "/receipt": "http://localhost:8787", "/slip": "http://localhost:8787", "/records": "http://localhost:8787", "/statement": "http://localhost:8787", "/config.json": "http://localhost:8787" } },
});
