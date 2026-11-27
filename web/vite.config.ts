import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        owner: resolve(__dirname, "owner.html"),
        staff: resolve(__dirname, "staff.html"),
        proof: resolve(__dirname, "proof.html"),
      },
    },
  },
  server: { proxy: { "/api": "http://localhost:8787", "/report": "http://localhost:8787", "/receipt": "http://localhost:8787", "/config.json": "http://localhost:8787" } },
});
