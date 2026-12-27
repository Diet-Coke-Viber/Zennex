import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// base './' so the same build works as a web page, as the Tauri
// frontend, and copied into the extension as its dashboard page.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  // Bind IPv4 loopback explicitly: Vite's default ("localhost") resolves to
  // ::1 only on some Windows setups, which made http://127.0.0.1:5173 fail
  // even though http://localhost:5173 worked. 127.0.0.1 stays local-only.
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
