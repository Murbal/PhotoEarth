// Runs an isolated copy of the app and drives it from the command line, to see a change working:
//   node scripts/drive.mjs help
//
// `start` builds the working tree into a temp folder and launches that build with its own empty
// profile and no API keys: neither out/, nor your settings, nor the Cesium ion quota is touched.
// The 3D view shows a made-up mountain world (src/renderer/src/testWorld.ts). On Linux the window
// opens on a virtual display (xvfb-run); elsewhere it stays hidden.
// Place names, paths, weather and trees (off at first) still come from their free servers, for the real place.
// The app keeps running between commands, until `stop` or the next `start`.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const HELP = `node scripts/drive.mjs <command>

  start [--world tiles|terrain|none] [--latency MS] [--settings JSON] [--no-build]
      Build the working tree and launch it, replacing the copy that runs. Takes about 10 s.
      --world     made-up 3D tiles (default), only the terrain globe, or no data, as on a first launch
      --latency   how long the made-up tile server takes to answer (default 20; Google's: about 75)
      --settings  merged into the default settings, e.g. '{"theme":"light"}'. Trees start turned off: their
                  heights come from a slow server (10 to 20 s per place); '{"trees":true}' turns them on
      --no-build  launch the last build again
  go LAT LON [--height M] [--heading DEG] [--pitch DEG] [--time YYYY-MM-DDTHH:MM]
      Jump there (height above the ground, default 1500; pitch -20; local time), wait until it has loaded.
  run [ID]             Run a command of the app's palette; without ID, list them.
  click TEXT | X Y     Click a button, link or field by its text or label, or a point of the window.
  key COMBO            Press a key: Escape, v, Ctrl+B
  type TEXT            Type into the focused field.
  eval CODE | FILE.js  Run JavaScript in the page and print the result. Top-level await works; a single
                       expression needs no return. At hand: E (engine), T (test API), Cesium (math).
                       T.appState(), T.go({...}), T.settled(), T.groundHeight(lat, lon)
  shot [FILE.png]      Save a screenshot (waits until the view has loaded) and print its path.
  size W H             Resize the window (starts at 1440 900; the app allows 800 560 and up).
  logs                 Errors of the page and the app's output.
  status | stop`

const root = resolve(import.meta.dirname, '..')
// One copy per checkout, so worktrees don't disturb each other.
const home = join(tmpdir(), `photoearth-drive-${createHash('sha256').update(root).digest('hex').slice(0, 10)}`)
const build = join(home, 'out')
const profile = join(home, 'profile')
const log = join(home, 'app.log')
const stateFile = join(home, 'state.json')

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function fail(message) {
  console.error(message)
  process.exit(1)
}

const readState = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null)
const saveState = (state) => writeFileSync(stateFile, JSON.stringify(state))
const readLog = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')

// ───────────────────────────── the page ─────────────────────────────

/** Connects to the running app's page over the DevTools protocol. */
async function connect(port) {
  const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json())
  const page = pages.find((p) => p.type === 'page' && p.url.startsWith('app://'))
  if (!page) throw new Error('The app has no page yet')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((done, failed) => {
    socket.onopen = done
    socket.onerror = () => failed(new Error('Could not connect to the page'))
  })
  let id = 0
  const waiting = new Map()
  const errors = []
  socket.onmessage = ({ data }) => {
    const { id: answered, result, error, method, params } = JSON.parse(data)
    if (answered) {
      const { done, failed } = waiting.get(answered)
      waiting.delete(answered)
      if (error) failed(new Error(error.message))
      else done(result)
    } else if (method === 'Runtime.exceptionThrown') {
      errors.push(describe(params.exceptionDetails))
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      errors.push(params.args.map((a) => a.value ?? a.description).join(' '))
    }
  }
  socket.onclose = () => {
    for (const { failed } of waiting.values()) failed(new Error('The app closed the connection (crashed or quit?); see `logs`'))
  }
  const send = (method, params = {}) =>
    new Promise((done, failed) => {
      waiting.set(++id, { done, failed })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (exceptionDetails) throw new Error(describe(exceptionDetails))
    return result.value
  }
  /** Calls a function of the test API (src/renderer/src/testHooks.ts). */
  const api = (name, ...args) => evaluate(`photoearthTest.${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`)
  // Also reports the errors from before this connection.
  await send('Runtime.enable')
  return { send, evaluate, api, errors, close: () => socket.close() }
}

const describe = (details) => details.exception?.description ?? details.exception?.value ?? details.text

async function settle(page) {
  const missing = await page.api('settled')
  if (missing.length > 0) console.error(`After 30 s still waiting for ${missing.join(', ')}; carrying on.`)
}

// ───────────────────────────── the app ─────────────────────────────

function isRunning(state) {
  try {
    process.kill(state.pid, 0)
    return true
  } catch {
    return false
  }
}

async function stop() {
  const state = readState()
  if (!state) return false
  rmSync(stateFile)
  // The pid may belong to something else by now: only kill what still answers as our app.
  if (!isRunning(state)) return false
  if (state.port && !(await fetch(`http://127.0.0.1:${state.port}/json/version`).then((r) => r.ok, () => false))) return false
  const signal = (name) => {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(state.pid), '/t', '/f'])
      else process.kill(-state.pid, name)
    } catch {}
  }
  signal('SIGTERM')
  for (let i = 0; i < 30 && isRunning(state); i++) await sleep(100)
  if (isRunning(state)) signal('SIGKILL')
  return true
}

function buildApp() {
  const electronVite = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
  if (!existsSync(electronVite)) fail('node_modules is missing; run `npm ci` first.')
  const { status, stdout, stderr } = spawnSync(process.execPath, [electronVite, 'build'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, VITE_PHOTOEARTH_TEST: '1', PHOTOEARTH_OUT_DIR: build }
  })
  if (status !== 0) fail(`The build failed:\n${stdout}\n${stderr}`)
}

async function start({ world, latency, settings, build: shouldBuild }) {
  if (!['tiles', 'terrain', 'none'].includes(world)) fail(`There is no world "${world}": use tiles, terrain or none`)
  let extra
  try {
    extra = JSON.parse(settings)
  } catch (error) {
    fail(`--settings isn't valid JSON: ${error.message}`)
  }
  await stop()
  mkdirSync(home, { recursive: true })
  if (shouldBuild) buildApp()
  else if (!existsSync(join(build, 'main', 'index.js'))) fail('There is no build yet; leave out --no-build.')

  rmSync(profile, { recursive: true, force: true })
  mkdirSync(profile)
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ onboardingComplete: world !== 'none', trees: false, ...extra }))

  const env = { ...process.env, PHOTOEARTH_USER_DATA: profile }
  for (const name of ['GOOGLE_CLOUD_API_TOKEN', 'CESIUM_ION_API_TOKEN', 'ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE']) delete env[name]
  const electron = createRequire(import.meta.url)('electron')
  // Port 0: a free one, which Chromium prints.
  let command = [electron, join(build, 'main', 'index.js'), '--remote-debugging-port=0']
  if (process.platform === 'linux') {
    if (spawnSync('which', ['xvfb-run']).status !== 0) fail('xvfb-run is missing; install it with `sudo apt install xvfb`.')
    // Node warns that it has to guess the module type of a .ts file here.
    process.removeAllListeners('warning')
    const { applyWslGpuEnv } = await import('../src/main/wslGpu.ts')
    applyWslGpuEnv(env)
    // A hidden window draws about once a second here, so it is shown where nobody sees it.
    command = ['xvfb-run', '-a', '-s', '-screen 0 2560x1600x24', ...command]
  } else {
    env.PHOTOEARTH_BACKGROUND = '1'
  }
  const output = openSync(log, 'w')
  const app = spawn(command[0], command.slice(1), { cwd: home, env, detached: true, stdio: ['ignore', output, output] })
  app.unref()
  saveState({ pid: app.pid })

  const page = await waitForPage(app)
  await page.api('ready')
  await page.api('loadWorld', world, Number(latency))
  // A fixed summer noon, so pictures don't depend on when they are taken.
  await setTime(page, '2027-06-21T12:00')
  await settle(page)
  return page
}

async function waitForPage(app) {
  for (let i = 0; i < 300; i++) {
    await sleep(100)
    if (app.exitCode !== null) break
    const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(readLog())?.[1]
    if (!port) continue
    try {
      const page = await connect(port)
      if (await page.evaluate('!!window.photoearthTest')) {
        saveState({ pid: app.pid, port })
        return page
      }
      page.close()
    } catch {}
  }
  const output = readLog()
  await stop()
  fail(`The app didn't start:\n${output}`)
}

async function attach() {
  const state = readState()
  if (!state?.port) fail('The app isn\'t running; run `node scripts/drive.mjs start` first.')
  try {
    return await connect(state.port)
  } catch {
    fail('The app stopped. Its last output:\n' + readLog().slice(-2000) + '\nRun `start` again.')
  }
}

// ───────────────────────────── commands ─────────────────────────────

async function setTime(page, time) {
  const [, date, hours, minutes] = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/.exec(time) ?? []
  if (!date) fail(`"${time}" isn't a time like 2027-06-21T18:30`)
  await page.evaluate(`photoearthTest.appState().patchSim(${JSON.stringify({ date, minutes: 60 * hours + +minutes, playing: false })})`)
}

function number(text, name) {
  const value = Number(text)
  if (text === undefined || text === '' || !Number.isFinite(value)) fail(`${name} must be a number, not "${text}"`)
  return value
}

async function go(page, [lat, lon], options) {
  await page.api('go', {
    latitude: number(lat, 'LAT'),
    longitude: number(lon, 'LON'),
    height: number(options.height, '--height'),
    heading: number(options.heading, '--heading'),
    pitch: number(options.pitch, '--pitch')
  })
  await settle(page)
  // After the jump: the clock keeps its wall-clock time in the new place's zone.
  if (options.time) {
    await setTime(page, options.time)
    await settle(page)
  }
}

/** In the page: the middle of the best match for a text among what can be clicked, or why there is none. */
function findTarget(text) {
  const wanted = text.trim().toLowerCase()
  const controls = [...document.querySelectorAll('button, a, input, select, textarea, label, summary, [role], [tabindex]')]
  const names = (el) =>
    [el.getAttribute('aria-label'), el.title, el.placeholder, el.innerText].filter(Boolean).map((t) => t.replace(/\s+/g, ' ').trim().toLowerCase())
  const visible = controls.filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length > 0)
  const target =
    visible.find((el) => names(el).includes(wanted)) ??
    visible.filter((el) => names(el).some((n) => n.includes(wanted))).sort((a, b) => a.innerText.length - b.innerText.length)[0]
  if (!target) return { problem: `Nothing to click is called "${text}"` }
  target.scrollIntoView({ block: 'nearest' })
  const box = target.getBoundingClientRect()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const top = document.elementFromPoint(x, y)
  if (!top || !(target.contains(top) || top.contains(target))) return { problem: `"${text}" is covered by <${top?.tagName.toLowerCase()} class="${top?.className}">` }
  return { x, y }
}

async function click(page, args) {
  const point =
    args.length === 2 && args.every((a) => a !== '' && Number.isFinite(Number(a)))
      ? { x: Number(args[0]), y: Number(args[1]) }
      : await page.evaluate(`(${findTarget})(${JSON.stringify(args.join(' '))})`)
  if (point.problem) throw new Error(point.problem)
  const mouse = (type, more) => page.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...more })
  await mouse('mouseMoved')
  await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', { button: 'left', clickCount: 1 })
  // The map waits this long to tell a click from a double click.
  await sleep(400)
}

const KEY_CODES = { Escape: 27, Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 }
const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 }

async function press(page, combo) {
  const parts = combo.split(/\+(?=.)/)
  const name = parts.pop()
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIERS[part.toLowerCase()]
    if (!bit) throw new Error(`There is no modifier "${part}": use Ctrl, Shift, Alt or Meta`)
    modifiers |= bit
  }
  const known = Object.keys(KEY_CODES).find((k) => k.toLowerCase() === name.toLowerCase())
  if (!known && name.length !== 1) throw new Error(`There is no key "${name}": use one character or ${Object.keys(KEY_CODES).join(', ')}`)
  const letter = /^[a-z]$/i.test(name)
  const key = known === 'Space' ? ' ' : (known ?? (letter && modifiers & MODIFIERS.shift ? name.toUpperCase() : name))
  const code = known ?? (letter ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : '')
  const windowsVirtualKeyCode = known ? KEY_CODES[known] : letter || /^\d$/.test(name) ? name.toUpperCase().charCodeAt(0) : 0
  const text = modifiers & ~MODIFIERS.shift ? undefined : known === 'Enter' ? '\r' : key.length === 1 ? key : undefined
  const event = { key, code, windowsVirtualKeyCode, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...event })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
  await sleep(100)
}

async function evaluateCode(page, args) {
  const source = args.join(' ')
  if (!source) fail('eval needs code or a .js file')
  const code = /\.m?js$/.test(source) && existsSync(source) ? readFileSync(source, 'utf8') : source
  const wrap = (body) => `(async () => { const E = window.__photoearth, T = window.photoearthTest; ${body}\n})()`
  // A single expression when it parses as one, otherwise statements with their own return.
  const expression = wrap(`return (${code.trim().replace(/;$/, '')}\n)`)
  const { exceptionDetails } = await page.send('Runtime.compileScript', { expression, sourceURL: '', persistScript: false })
  const value = await page.evaluate(exceptionDetails ? wrap(code) : expression)
  console.log(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? 'undefined'))
}

async function shot(page, file) {
  await settle(page)
  const path = resolve(file ?? join(home, 'shots', `${new Date().toISOString().replace(/[:.]/g, '-')}.png`))
  mkdirSync(dirname(path), { recursive: true })
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(path, Buffer.from(data, 'base64'))
  console.log(path)
}

async function main() {
  const { values, positionals } = parseArgs({
    args: protectNegativeNumbers(process.argv.slice(2)),
    allowPositionals: true,
    allowNegative: true,
    options: {
      world: { type: 'string', default: 'tiles' },
      latency: { type: 'string', default: '20' },
      settings: { type: 'string', default: '{}' },
      build: { type: 'boolean', default: true },
      height: { type: 'string', default: '1500' },
      heading: { type: 'string', default: '0' },
      pitch: { type: 'string', default: '-20' },
      time: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  const [command, ...rest] = positionals
  const args = rest.map((a) => a.replace(/^\0/, ''))
  if (values.help || !command || command === 'help') return console.log(HELP)
  if (command === 'stop') return console.log((await stop()) ? 'Stopped.' : 'It wasn\'t running.')

  const commands = {
    status: async (page) => console.log(await page.evaluate('((s) => `Running. Camera: ${JSON.stringify(s.camera)}`)(photoearthTest.appState())')),
    go: (page) => go(page, args, values),
    run: async (page) => {
      if (args[0]) return page.api('runCommand', args[0])
      for (const c of await page.api('commands')) console.log(`${c.id.padEnd(32)} ${c.group}: ${c.title}`)
    },
    click: (page) => click(page, args),
    key: (page) => press(page, args[0] ?? fail('key needs a key, such as Escape')),
    type: (page) => page.send('Input.insertText', { text: args.join(' ') }),
    eval: (page) => evaluateCode(page, args),
    shot: (page) => shot(page, args[0]),
    size: async (page) => {
      await page.evaluate(`window.resizeTo(${number(args[0], 'W')}, ${number(args[1], 'H')})`)
      await sleep(300)
      console.log(await page.evaluate('`${innerWidth} x ${innerHeight}`'))
    },
    logs: async (page) => console.log([...page.errors.map((e) => `page: ${e}`), readLog().trim()].join('\n'))
  }
  if (command !== 'start' && !Object.hasOwn(commands, command)) fail(`There is no command "${command}".\n\n${HELP}`)

  const page = command === 'start' ? await start(values) : await attach()
  try {
    await commands[command]?.(page)
    if (command === 'start') console.log(`Running (pid ${readState().pid}). Stop it with \`node scripts/drive.mjs stop\`.`)
    if (command !== 'logs' && page.errors.length > 0) console.error(`${page.errors.length} error(s) in the page so far; see \`logs\`.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    page.close()
  }
}

/** parseArgs takes -33.9 for an option: mark it as plain text, and join it to the option before it. */
function protectNegativeNumbers(argv) {
  const out = []
  for (const arg of argv) {
    if (!/^-\.?\d/.test(arg)) out.push(arg)
    else if (/^--[\w]+$/.test(out.at(-1) ?? '')) out.push(`${out.pop()}=${arg}`)
    else out.push(`\0${arg}`)
  }
  return out
}

await main()
