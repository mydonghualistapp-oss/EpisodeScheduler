import {defineConfig} from 'vite'

export default defineConfig({
  root: 'dev',
  server: {
    port: 5173,
    open: true,
  },
  resolve: {
    alias: {
      '@devvit/web/server': '../src/server/__mocks__/empty.ts',
      '@devvit/web/shared': '../src/server/__mocks__/empty.ts',
      '@devvit/web/client': '../src/server/__mocks__/empty.ts',
    },
  },
  esbuild: {
    target: 'es2023',
  },
})