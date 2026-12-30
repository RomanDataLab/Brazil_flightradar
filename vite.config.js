import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api/auth-token': {
        target: 'https://auth.opensky-network.org',
        changeOrigin: true,
        rewrite: () => '/auth/realms/opensky-network/protocol/openid-connect/token',
        configure: (proxy) => {
          // Keycloak answers 403 "Invalid origin" for origins outside the API
          // client's allowlist. The deployed function is a server-side fetch
          // with no Origin header, so dev must not send one either.
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('origin');
            proxyReq.removeHeader('referer');
          });
        }
      },
    }
  },
  define: {
    global: 'globalThis'
  }
});
