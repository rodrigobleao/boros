import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// The PNGs are rendered from scripts/icons/ by `pnpm --filter @boros/ui icons`.
const icon = (name: string, size: number, purpose: "any" | "maskable" | "monochrome") => ({
  src: `/${name}-${size}.png`,
  sizes: `${size}x${size}`,
  type: "image/png",
  purpose,
});

export const manifest = {
  name: "boros",
  short_name: "boros",
  description: "Plan, build and evolve your projects with AI agents.",
  theme_color: "#232136",
  background_color: "#232136",
  display: "standalone" as const,
  start_url: "/",
  shortcuts: [
    {
      name: "New idea",
      short_name: "New idea",
      description: "Capture an idea for the last project you had open",
      url: "/idea",
      icons: [icon("icon", 192, "any")],
    },
  ],
  icons: [
    icon("icon", 192, "any"),
    icon("icon", 512, "any"),
    icon("maskable", 192, "maskable"),
    icon("maskable", 512, "maskable"),
    icon("monochrome", 192, "monochrome"),
  ],
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectManifest: { injectionPoint: "self.__WB_MANIFEST" },
      manifest,
    }),
  ],
  server: { proxy: { "/api": "http://127.0.0.1:7414", "/ws": { target: "ws://127.0.0.1:7414", ws: true } } },
});
