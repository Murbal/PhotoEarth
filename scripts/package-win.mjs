// Builds the Windows x64 NSIS installer. Run after `electron-vite build` (see `npm run package:win`).
//
// Works the same on Windows, macOS and Linux (WSL too), without Wine: see extractUninstaller.
import { createRequire } from 'node:module'
import { existsSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { Arch, Platform, build } from 'electron-builder'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)

if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('out/ is missing; run `npm run build` first.')
  process.exit(1)
}

// To build the uninstaller, electron-builder compiles a stub installer and runs it, and off
// Windows that takes Wine. It also has a reader that pulls the same bytes straight out of the
// stub, but only uses it on macOS. Use it everywhere but on Windows.
function extractUninstaller() {
  const { WineVmManager } = require('app-builder-lib/out/vm/WineVm.js')
  const { UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil.js')
  WineVmManager.prototype.exec = async (stub) => {
    // Where NsisTarget.computeScriptAndSignUninstaller expects it.
    await UninstallerReader.exec(stub, join(dirname(stub), `${basename(stub, 'exe')}__uninstaller.exe`))
    return ''
  }
}
if (process.platform !== 'win32') extractUninstaller()

// Nearly all of the installer is Electron, and compressing it is most of the work. Level 1 takes
// 4 s where electron-builder's default takes 14 s or more, for a 10% bigger installer.
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '1'

const installers = await build({
  projectDir: root,
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  publish: 'never',
  // Differential packages and their .blockmap are for auto-updates, which the app doesn't have.
  config: { nsis: { differentialPackage: false } }
})
for (const file of installers) {
  rmSync(`${file}.blockmap`, { force: true }) // left by builds from before differentialPackage was off
  console.log(`Built ${file}`)
}
