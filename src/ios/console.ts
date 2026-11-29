import { callNative } from './native'

/**
 * Sends console warnings and errors (and uncaught errors) to the native log, where Xcode and
 * `log stream` show them; without Web Inspector attached they would be invisible.
 */
export function forwardConsole(): void {
  const format = (args: unknown[]) =>
    args
      .map((a) => {
        if (a instanceof Error) return `${a.name}: ${a.message}${a.stack ? `\n${a.stack}` : ''}`
        if (typeof a === 'string') return a
        try {
          return JSON.stringify(a)
        } catch {
          return String(a)
        }
      })
      .join(' ')
      .slice(0, 4000)
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      void callNative('log', { level, message: format(args) }).catch(() => undefined)
    }
  }
  window.addEventListener('error', (e) => console.error('Uncaught', e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => console.error('Unhandled rejection', e.reason))
}
