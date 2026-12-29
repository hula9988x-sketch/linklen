import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({command, mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  const disableHmr = (process.env.DISABLE_HMR ?? env.DISABLE_HMR) === 'true';
  const rawHmrPort = Number(process.env.HMR_PORT ?? env.HMR_PORT);
  const hmrPort = Number.isInteger(rawHmrPort) && rawHmrPort > 0 && rawHmrPort < 65536 ? rawHmrPort : 24688;
  const defaultBase = command === 'build' || !disableHmr ? '/linklen/' : '/';
  const rawBase = (process.env.VITE_BASE_PATH ?? env.VITE_BASE_PATH ?? defaultBase).trim();
  const normalizedBase =
    rawBase && rawBase !== '/'
      ? `/${rawBase.replace(/^\/+|\/+$/g, '')}/`
      : '/';

  return {
    base: normalizedBase,
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: disableHmr ? false : {port: hmrPort},
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: disableHmr ? null : {},
    },
  };
});
