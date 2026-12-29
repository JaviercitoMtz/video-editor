import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  renderer: {
    root: 'src/renderer',
    // Transformers.js creates nested ONNX runtime workers; keep it out of
    // dependency pre-bundling so first-run transcription/diarization can load.
    // Keep jassub pre-bundled so its CommonJS deps (throughput, rvfc-polyfill)
    // work in Vite dev; SubtitlePreview passes worker/wasm URLs explicitly.
    optimizeDeps: {
      exclude: ['@huggingface/transformers']
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()],
    worker: {
      format: 'es'
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          subtitles: resolve('src/renderer/subtitles.html')
        }
      }
    }
  }
})
