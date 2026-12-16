import { defineConfig } from 'vite'
import path from 'node:path'

export default defineConfig({
  server: {
    fs: {
      // Allow importing regenerated processed JSON files from ../data/processed
      allow: [path.resolve(__dirname, '..')],
    },
  },
})
