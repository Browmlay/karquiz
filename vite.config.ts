import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // For local dev with `vercel dev`, the API runs on :3000 — run `vercel dev` instead of `vite` to get /api.
  },
});
