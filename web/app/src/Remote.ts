export type RemoteKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'playpause' | 'rew' | 'ff'

// KeyboardEvent values a TV remote's buttons produce in a browser
const REMOTE_KEYS: Record<RemoteKey, { key: string, code: string, keyCode: number }> = {
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ok: { key: 'Enter', code: 'Enter', keyCode: 13 },
  back: { key: 'BrowserBack', code: 'BrowserBack', keyCode: 166 },
  playpause: { key: 'MediaPlayPause', code: 'MediaPlayPause', keyCode: 179 },
  rew: { key: 'MediaRewind', code: 'MediaRewind', keyCode: 227 },
  ff: { key: 'MediaFastForward', code: 'MediaFastForward', keyCode: 228 }
}

// Physical keyboard keys that act as remote buttons
const KEYBOARD_MAP: Record<string, RemoteKey> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'ok',
  Escape: 'back',
  Backspace: 'back'
}

const lastFocused = new WeakMap<HTMLIFrameElement, HTMLElement>()

/**
 * Presses a remote-control button on a creative: keydown then keyup on whatever the creative has focused
 * (or on its document). Only possible for same-origin iframes: returns false otherwise.
 */
export function pressRemoteKey(iframe: HTMLIFrameElement | null | undefined, key: RemoteKey): boolean {
  let doc: Document | null | undefined
  let win: (Window & typeof globalThis) | null | undefined
  try {
    doc = iframe?.contentDocument
    win = iframe?.contentWindow as (Window & typeof globalThis) | null
  } catch {
    return false
  }
  if (!iframe || !doc || !win) return false

  const k = REMOTE_KEYS[key]
  // Giving the focus to a button of the page makes the browser drop the focused element inside the iframe: put it back
  const remembered = lastFocused.get(iframe)
  if ((!doc.activeElement || doc.activeElement === doc.body) && remembered?.isConnected) {
    remembered.focus({ preventScroll: true })
  }
  // The creative's :focus styles only apply while its frame has the focus
  win.focus()
  const target: EventTarget = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : doc
  for (const type of ['keydown', 'keyup']) {
    target.dispatchEvent(new win.KeyboardEvent(type, {
      key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, bubbles: true, cancelable: true
    } as KeyboardEventInit))
  }
  if (doc.activeElement && doc.activeElement !== doc.body) lastFocused.set(iframe, doc.activeElement as HTMLElement)
  return true
}

const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6l7 11H5z"/></svg>'
const ICONS = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  playpause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6l8 6-8 6zM13 6h3v12h-3zM18 6h3v12h-3z"/></svg>',
  rew: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6v12L2 12zM22 6v12l-9-6z"/></svg>',
  ff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 6v12l9-6zM2 6v12l9-6z"/></svg>'
}

const REMOTE_HTML = `
  <div class="remote-body">
    <i class="remote-led"></i>
    <div class="remote-dpad">
      <button type="button" class="dpad up" data-key="up" title="Up">${ARROW}</button>
      <button type="button" class="dpad down" data-key="down" title="Down">${ARROW}</button>
      <button type="button" class="dpad left" data-key="left" title="Left">${ARROW}</button>
      <button type="button" class="dpad right" data-key="right" title="Right">${ARROW}</button>
      <button type="button" class="ok" data-key="ok" title="OK / Enter">OK</button>
    </div>
    <div class="remote-row">
      <button type="button" class="round" data-key="back" title="Back">${ICONS.back}</button>
      <button type="button" class="round" data-key="playpause" title="Play / Pause">${ICONS.playpause}</button>
    </div>
    <div class="remote-row">
      <button type="button" class="round" data-key="rew" title="Rewind">${ICONS.rew}</button>
      <button type="button" class="round" data-key="ff" title="Fast forward">${ICONS.ff}</button>
    </div>
  </div>`

export interface RemoteHandle {
  // Enables or disables the physical keyboard as a remote
  setKeyboardEnabled(enabled: boolean): void
}

/** Fills the container with the remote; onPress is called for every button press (clicks and physical keys). */
export function mountRemote(container: HTMLElement, onPress: (key: RemoteKey) => void): RemoteHandle {
  container.innerHTML = REMOTE_HTML

  const flash = (key: RemoteKey) => {
    const button = container.querySelector<HTMLElement>(`[data-key="${key}"]`)
    if (!button) return
    button.classList.add('pressed')
    window.setTimeout(() => button.classList.remove('pressed'), 150)
  }

  // A click on a remote button must not take the keyboard focus away from the creative (a real remote doesn't move focus)
  container.addEventListener('mousedown', e => {
    if ((e.target as HTMLElement).closest('[data-key]')) e.preventDefault()
  })
  container.addEventListener('click', e => {
    const button = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')
    if (button) onPress(button.dataset.key as RemoteKey)
  })

  let keyboardEnabled = false
  document.addEventListener('keydown', e => {
    if (!keyboardEnabled || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
    const target = e.target as HTMLElement | null
    if (target?.closest('input, select, textarea, #toolbar, dialog')) return
    const key = KEYBOARD_MAP[e.key]
    if (!key) return
    e.preventDefault()
    flash(key)
    onPress(key)
  })

  return {
    setKeyboardEnabled: enabled => { keyboardEnabled = enabled }
  }
}
