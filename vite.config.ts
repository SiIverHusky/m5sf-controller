import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    // Caddy terminates TLS; HMR uses the same public host through its WSS proxy.
    hmr: {
      protocol: 'wss',
      clientPort: 8443,
    },
  },
});
