import { defineConfig } from 'vite';
import path from 'node:path';

// The helper function runs on Vercel. In dev, the same handler is mounted here so the page can be exercised locally.
// It reads HELPER_PRIVATE_KEY from the shell environment only; without it the helper reports itself offline.
const devApi = () => ({
  name: 'fleet-dev-api',
  configureServer(server) {
    server.middlewares.use('/api/open', async (req, res) => {
      const { default: handler } = await server.ssrLoadModule('/api/open.js');
      await handler(req, res);
    });
  },
});

export default defineConfig({
  plugins: [devApi()],
  // One copy of ethers for the page and the client library.
  resolve: { alias: { ethers: path.resolve(import.meta.dirname, 'node_modules/ethers') } },
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022', rollupOptions: { input: ['index.html', 'app.html'] } },
});
