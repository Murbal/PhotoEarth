// The native side of the iOS app (ios/PhotoEarth/*.swift): a snapshot of the app's data handed
// to the page before any script runs, and asynchronous calls answered by WKScriptMessageHandlerWithReply.

import type { ApiKeys } from '@shared/types'

/** Injected at document start by WebViewController.swift. */
export interface NativeBoot {
  version: string
  /** Contents of the JSON files at the top of the data folder, by name. */
  files: Record<string, string>
  /** Every entry of the data folder, relative (`settings.json`, `photos/<file>`, …). */
  entries: string[]
  /** From the Keychain. */
  keys: ApiKeys
  /** Debug builds only: keys from the launch environment (GOOGLE_CLOUD_API_TOKEN, CESIUM_ION_API_TOKEN), never stored. */
  envKeys: Partial<ApiKeys>
  /** Debug builds only: PHOTOEARTH_NO_3D_TILES=1 in the launch environment. */
  disable3dTiles: boolean
}

interface MessageHandler {
  postMessage(message: unknown): Promise<unknown>
}

declare global {
  interface Window {
    __PHOTOEARTH_BOOT__?: NativeBoot
    webkit?: { messageHandlers?: { photoearth?: MessageHandler } }
  }
}

export function nativeBoot(): NativeBoot {
  const boot = window.__PHOTOEARTH_BOOT__
  if (!boot) throw new Error('PhotoEarth must run inside the iOS app (no native boot data).')
  return boot
}

/** Calls the native side; rejects with the error message the native side reported. */
export function callNative<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const handler = window.webkit?.messageHandlers?.photoearth
  if (!handler) return Promise.reject(new Error('The native bridge is not available.'))
  return handler.postMessage({ op, ...args }) as Promise<T>
}

/** Base64 of bytes, in chunks so large photos don't overflow the argument stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[])
  }
  return btoa(binary)
}
