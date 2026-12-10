import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The UI is a TanStack Start app in src/web. `vite build` writes dist/client (browser assets) and
// dist/server (the UI's request handler, which src/app.tsx calls after its own routes).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Doc sockets go to the Bun server that src/web/server-entry.ts starts in dev.
  server: { port: 8787, proxy: { "/collab": { target: `http://localhost:${process.env.DEV_SOCKET_PORT ?? 8789}`, ws: true } } },
  plugins: [tailwindcss(), tanstackStart({ srcDirectory: "src/web", server: { entry: "server-entry.ts" } }), viteReact()],
  ssr: { external: ["bun"] },
  build: { rollupOptions: { external: ["bun"] } },
});
