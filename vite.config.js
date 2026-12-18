import { defineConfig } from 'vite';

// base './' : GitHub Pages(하위 경로)와 로컬 미리보기 모두에서 상대 경로로 동작
export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2020' },
  test: { environment: 'node', include: ['tests/**/*.test.js'], testTimeout: 60000, hookTimeout: 60000 }
});
