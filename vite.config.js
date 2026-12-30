import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// OpenSky traffic goes to the self-hosted relay (see src/utils/credentials.ts
// and src/api/opensky.ts), which already sends CORS headers, so no dev proxy.
export default defineConfig({
  plugins: [react()],
  define: {
    global: 'globalThis'
  }
});
