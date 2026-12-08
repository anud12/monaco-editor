import { defineConfig } from 'vite';
import istanbul from 'vite-plugin-istanbul';

export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    __APP_MODE__: JSON.stringify(mode === 'desktop' ? 'desktop' : 'web'),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [istanbul({ include: 'src/**/*.ts', exclude: ['node_modules', 'tests'], extension: ['.ts'], requireEnv: true, forceBuildInstrument: true })],
}));
