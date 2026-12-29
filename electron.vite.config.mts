import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// The app updates itself from the folder it was built from.
const source = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '')

export default defineConfig({
  main: { define: { __SOURCE_FOLDER__: JSON.stringify(source) } },
  preload: {},
  renderer: { plugins: [react()] }
})
