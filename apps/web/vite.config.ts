import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// Backend URL for the dev proxy. Override with VITE_API_TARGET in apps/web/.env
// or the shell, e.g. VITE_API_TARGET=http://localhost:4000 npm run dev.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const target = env.VITE_API_TARGET || "http://localhost:3001";
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        "/api": { target, changeOrigin: true },
        "/mcp": { target, changeOrigin: true },
      },
    },
  };
});
