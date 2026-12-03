import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Trang tải Galax Login — chạy ở https://galax.io.vn (Cloudflare Pages, dự án galax-site).
// Build ra ./dist rồi tải lên Pages (dashboard → Workers & Pages → galax-site → Create deployment, hoặc `npx wrangler pages deploy dist --project-name galax-site`).
export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
