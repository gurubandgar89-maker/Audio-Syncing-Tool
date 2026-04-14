
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig(({ mode }) => {
  // Load all env (including BASE_PATH if provided)
  const env = loadEnv(mode, process.cwd(), '');
  // Default base by mode; allow override with BASE_PATH
  const isDev = mode === 'development';
  const base = isDev ? '/' : (env.BASE_PATH || '/audio_synching_tool/dist/');

  return {
    base,
    plugins: [react()],
    build: {
      outDir: path.resolve(__dirname, 'dist'),
      emptyOutDir: true,
    },
  };
});
