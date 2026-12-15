import { defineConfig } from 'vite';
import path from 'node:path';

// The helper function runs on Vercel. In dev, the same handlers are mounted here so the page can be exercised locally.
// It reads HELPER_PRIVATE_KEY from the shell environment only; without it the helper reports itself offline.
const devApi = () => ({
  name: 'fleet-dev-api',
  configureServer(server) {
    for (const route of ['/api/open', '/api/starter']) {
      server.middlewares.use(route, async (req, res) => {
        const { default: handler } = await server.ssrLoadModule(`${route}.js`);
        await handler(req, res);
      });
    }
  },
});

export default defineConfig({
  plugins: [devApi()],
  // One copy of ethers for the page and the client library.
  resolve: { alias: { ethers: path.resolve(import.meta.dirname, 'node_modules/ethers') } },
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022', rollupOptions: { input: ['index.html', 'app.html'] } },
});
