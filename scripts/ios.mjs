// Builds the iOS app and runs it in the iOS Simulator (see "iOS" in the README).
//
//   npm run ios                                 web content + app, then launch on a simulator
//   npm run ios -- --simulator "iPhone 18 Pro"  a specific simulator (name or UDID)
//   npm run ios -- --build-only                 web content + app, no simulator
//
// Like `npm run dev`, the launch takes GOOGLE_CLOUD_API_TOKEN, CESIUM_ION_API_TOKEN and
// PHOTOEARTH_NO_3D_TILES from the environment or .env, and hands them to the debug build for the
// session only (as SIMCTL_CHILD_* variables): nothing is written to the app's Keychain.
// For a device, open ios/PhotoEarth.xcodeproj in Xcode, pick your team under Signing, and run.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const ios = join(root, 'ios')
const bundleId = 'app.photoearth.ios'
const derived = join(ios, 'build')

const args = process.argv.slice(2)
const buildOnly = args.includes('--build-only')
const simIndex = args.indexOf('--simulator')
const wanted = simIndex >= 0 ? args[simIndex + 1] : process.env.PHOTOEARTH_IOS_SIMULATOR

if (process.platform !== 'darwin') {
  console.error('The iOS app builds on macOS with Xcode only.')
  process.exit(1)
}

function run(cmd, cmdArgs, opts = {}) {
  console.log(`> ${cmd} ${cmdArgs.join(' ')}`)
  const result = spawnSync(cmd, cmdArgs, { stdio: 'inherit', ...opts })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function output(cmd, cmdArgs) {
  const result = spawnSync(cmd, cmdArgs, { encoding: 'utf8' })
  return result.status === 0 ? result.stdout : ''
}

/** The simulator to use: the one asked for, else a booted iPhone, else the newest iPhone. */
function pickSimulator() {
  const { devices } = JSON.parse(output('xcrun', ['simctl', 'list', 'devices', 'available', '--json']) || '{"devices":{}}')
  const all = Object.entries(devices)
    .filter(([runtime]) => runtime.includes('iOS'))
    .flatMap(([runtime, list]) => list.map((d) => ({ ...d, runtime })))
  if (wanted) return all.find((d) => d.udid === wanted || d.name === wanted)
  const iphones = all.filter((d) => d.name.startsWith('iPhone'))
  return iphones.find((d) => d.state === 'Booted') ?? iphones.at(-1)
}

function launchEnv() {
  const file = join(root, '.env')
  const fromFile = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}
  const env = { ...process.env }
  for (const name of ['GOOGLE_CLOUD_API_TOKEN', 'CESIUM_ION_API_TOKEN', 'PHOTOEARTH_NO_3D_TILES']) {
    const value = (process.env[name] ?? fromFile[name])?.trim()
    if (value) env[`SIMCTL_CHILD_${name}`] = value
  }
  return env
}

run('npm', ['run', 'build:ios'], { cwd: root })

if (output('which', ['xcodegen']).trim()) {
  run('xcodegen', ['generate', '--quiet'], { cwd: ios })
} else {
  console.log('xcodegen not found; using the checked-in ios/PhotoEarth.xcodeproj (brew install xcodegen after changing project.yml).')
}

const sim = buildOnly ? null : pickSimulator()
if (!buildOnly && !sim) {
  console.error(wanted ? `No available simulator named “${wanted}”.` : 'No iPhone simulator found. Add one in Xcode → Window → Devices and Simulators.')
  process.exit(1)
}

run('xcodebuild', [
  '-project', 'PhotoEarth.xcodeproj',
  '-scheme', 'PhotoEarth',
  '-configuration', 'Debug',
  '-sdk', 'iphonesimulator',
  '-destination', sim ? `id=${sim.udid}` : 'generic/platform=iOS Simulator',
  '-derivedDataPath', derived,
  'CODE_SIGNING_ALLOWED=NO',
  '-quiet',
  'build'
], { cwd: ios })

if (buildOnly) process.exit(0)

const app = join(derived, 'Build/Products/Debug-iphonesimulator/PhotoEarth.app')
if (sim.state !== 'Booted') run('xcrun', ['simctl', 'boot', sim.udid])
// Show the Simulator window (it ships inside Xcode); the app runs without it too.
const simulatorApp = join(output('xcode-select', ['-p']).trim(), 'Applications/Simulator.app')
spawnSync('open', ['-a', simulatorApp, '--args', '-CurrentDeviceUDID', sim.udid], { stdio: 'ignore' })
run('xcrun', ['simctl', 'bootstatus', sim.udid, '-b'], { stdio: 'ignore' })
run('xcrun', ['simctl', 'install', sim.udid, app])
const env = launchEnv()
const passed = Object.keys(env).filter((k) => k.startsWith('SIMCTL_CHILD_')).map((k) => k.slice('SIMCTL_CHILD_'.length))
if (passed.length) console.log(`Passing ${passed.join(', ')} to the app for this session.`)
run('xcrun', ['simctl', 'launch', '--terminate-running-process', sim.udid, bundleId], { env })
console.log(`PhotoEarth is running on ${sim.name}. Logs: xcrun simctl spawn ${sim.udid} log stream --predicate 'subsystem == "app.photoearth"'`)
