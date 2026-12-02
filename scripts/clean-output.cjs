#!/usr/bin/env node
/**
 * Remove generated build output before a release build. Vite keeps hashed
 * renderer chunks when `emptyOutDir` is disabled, which otherwise ships old
 * bundles in app.asar.
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const targets = ['out', 'dist/win-unpacked', 'dist/linux-unpacked', 'dist/mac', 'dist/mac-arm64']

for (const relative of targets) {
  const target = path.join(ROOT, relative)
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch (error) {
    // On Windows a running dev server locks files under out/. Fail with an
    // actionable message instead of an obscure EBUSY/EPERM stack.
    console.error(
      `[clean] could not remove ${relative}: ${error.message}\n` +
        '[clean] stop the dev server (pnpm dev) and try again'
    )
    process.exit(1)
  }
}
console.log(`[clean] removed ${targets.join(', ')}`)
