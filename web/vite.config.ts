import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const PORT = Number(process.env.WORKBENCH_PORT ?? 4646);
const SERVER_ORIGIN = `http://localhost:${PORT}`;
const DEV_ORIGIN = 'http://localhost:5173';

// Dev only: the server refuses writes whose Origin is not its own, so requests from this dev page are
// re-labelled with the server's origin. Anything else keeps its Origin and is refused as usual.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    host: 'localhost',
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${PORT}`,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (req) => {
            if (req.getHeader('origin') === DEV_ORIGIN) {
              req.setHeader('origin', SERVER_ORIGIN);
            }
          });
        },
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
