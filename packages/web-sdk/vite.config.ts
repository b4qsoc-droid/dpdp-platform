import { defineConfig } from 'vite';

/**
 * `vite build`             -> dist/sdk.js    one IIFE file for the <script> tag
 * `vite build --mode esm`  -> dist/index.js  ES module for npm consumers
 * ES2019, no dependencies, no eval.
 */
export default defineConfig(({ mode }) => {
  const esm = mode === 'esm';
  return {
    build: {
      target: 'es2019',
      minify: true,
      sourcemap: false,
      emptyOutDir: !esm,
      lib: esm
        ? { entry: 'src/index.ts', formats: ['es'], fileName: () => 'index.js' }
        : { entry: 'src/auto.ts', name: 'dpdpSdk', formats: ['iife'], fileName: () => 'sdk.js' },
    },
  };
});
