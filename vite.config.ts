import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

/**
 * Configures React, PWA assets, and the local API proxy for development and
 * preview.
 */
export default defineConfig(({ mode }) => {
    const env = {
        ...loadEnv(mode, process.cwd(), "LOCAL_TLS_"),
        ...process.env,
    };
    if (Boolean(env.LOCAL_TLS_KEY) !== Boolean(env.LOCAL_TLS_CERT)) {
        throw new Error("Set both LOCAL_TLS_KEY and LOCAL_TLS_CERT for HTTPS.");
    }
    const https =
        env.LOCAL_TLS_KEY && env.LOCAL_TLS_CERT
            ? {
                  key: readFileSync(env.LOCAL_TLS_KEY),
                  cert: readFileSync(env.LOCAL_TLS_CERT),
              }
            : undefined;
    const options = {
        host: "localhost",
        port: 5173,
        strictPort: true,
        https,
        proxy: { "/api": "http://127.0.0.1:3001" },
    };

    return {
        plugins: [
            react(),
            VitePWA({
                registerType: "autoUpdate",
                manifest: {
                    name: "Ideal Guacamole",
                    short_name: "Guacamole",
                    start_url: "/",
                    display: "standalone",
                    theme_color: "#faf9f6",
                    background_color: "#faf9f6",
                    icons: [
                        {
                            src: "/icon-192.png",
                            sizes: "192x192",
                            type: "image/png",
                        },
                        {
                            src: "/icon-512.png",
                            sizes: "512x512",
                            type: "image/png",
                        },
                    ],
                },
                workbox: {
                    globPatterns: [
                        "**/*.{js,wasm,css,html}",
                        "assets/*.png",
                        "icon-192.png",
                    ],
                    navigateFallbackDenylist: [/^\/api(?:\/|$)/],
                },
            }),
        ],
        server: options,
        preview: options,
    };
});
