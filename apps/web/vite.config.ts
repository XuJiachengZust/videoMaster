import { defineConfig } from 'vitest/config';

// /api 转发目标：缺省是 npm run mock（监听 8080），用 VC_API 指到别处。
// 直接连一个 runner 调试时：VC_API=http://127.0.0.1:18787 VC_RUNNER_TOKEN=<令牌>，转发的请求带上 Bearer 令牌；
// changeOrigin 让 Host 头变成 runner 自己的地址（runner 只认 127.0.0.1／localhost:<它的端口>）。
const target = process.env.VC_API || 'http://127.0.0.1:8080';
const headers = process.env.VC_RUNNER_TOKEN ? { Authorization: `Bearer ${process.env.VC_RUNNER_TOKEN}` } : undefined;
const proxy = { '/api': { target, changeOrigin: true, headers } };

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
  build: { outDir: 'dist', sourcemap: false },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  },
});
