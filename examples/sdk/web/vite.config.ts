import { defineConfig } from 'vite';

// The SDK's modules use top-level await (the physics engine loads its WebAssembly before the first flight).
// The simulator is one large chunk (its physics engine inlines its WebAssembly), so the size warning is expected.
export default defineConfig({ build: { target: 'es2022', chunkSizeWarningLimit: 4000 } });
