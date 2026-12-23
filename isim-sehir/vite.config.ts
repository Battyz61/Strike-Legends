import { readFileSync } from "node:fs"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

export default defineConfig({
  plugins: [react(), {
    name: "notebook-room",
    // Reuse the standalone game markup and scripts without a second navigation.
    transformIndexHtml(html) {
      const source = readFileSync(new URL("./legacy.html", import.meta.url), "utf8")
      const theme = source.match(/<style id="notebook-theme">[\s\S]*?<\/style>/)?.[0]
      const peer = source.match(/<script src="\/room-relay-client.js"><\/script>/)?.[0]
      const game = source.split("<body>")[1]?.split("</body>")[0]
      if (!theme || !peer || !game) throw new Error("Missing notebook game markup")
      return html.replace("</head>", () => theme.replace("<style ", '<style media="not all" ') +
          peer.replace("<script ", "<script defer ") + "</head>")
        .replace("</body>", () => '<div id="room-pages" hidden>' + game + "</div></body>")
    },
  }],
  resolve: {
    alias: {
      "@": new URL("./", import.meta.url).pathname,
    },
  },
  build: {
    target: "es2022",
    cssMinify: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom"],
          "motion-vendor": ["framer-motion", "simplex-noise"],
          "icons-vendor": ["lucide-react"],
        },
      },
    },
  },
})
