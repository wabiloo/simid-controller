import { CONTENT_METADATA_KEYS, ContentItem, ContentLibrary, ContentMetadata, LANGUAGES, normalizeLang } from './ContentMetadata'
import Player, { DeviceInfo, PauseAdTransition } from './Player'
import { mountRemote } from './Remote'

// Accepts hh:mm:ss, mm:ss or a number of seconds; returns seconds
function parseTimecode(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = value.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  return isFinite(seconds) && seconds > 0 ? seconds : undefined
}

export default class App {

  private playerContainer: HTMLElement
  private playerElement: HTMLElement

  private resizeTimer: number = -1

  // Size of the browser viewport (the player container) when the user resized the Web device
  private webSize?: { width: number, height: number }

  private player: Player

  private library = new ContentLibrary()
  private content: ContentItem = this.library.all()[0]

  constructor() {
    this.playerContainer = document.getElementById('player-container') as HTMLElement
    this.playerElement = document.getElementById('player') as HTMLElement

    this.player = new Player(this.playerContainer, this.playerElement)
    this.player.setDeviceProvider(() => this.getDeviceInfo())
    this.setContentSelector()
    this.setTransitionSelector()
    this.setSimulatedPages()
    this.setDeviceSelector()

    this.setResizeObserver()
  }

  public async init() {
    const params = (new URL(window.location.href)).searchParams
    const url = params.get('url') || this.content.streamUrl
    const startOffset = parseTimecode(params.get('start'))

    setTimeout(() => this.loadStream(url, startOffset), 2000)
  }

  public async reset() {
    await this.stopStream()
  }

  private async loadStream(url: string, startOffset?: number) {
    await this.player.load(url, startOffset)
  }

  private async stopStream() {
    await this.player.stop()
  }

  // Content selector: each content has its own stream and metadata. The user can add some, which are kept in localStorage.
  private setContentSelector() {
    const select = document.getElementById('content-select') as HTMLSelectElement | null
    const addButton = document.getElementById('content-add')
    const deleteButton = document.getElementById('content-delete')
    const dialog = document.getElementById('content-dialog') as HTMLDialogElement | null
    const form = document.getElementById('content-form') as HTMLFormElement | null
    if (!select || !addButton || !deleteButton || !dialog || !form) return

    const params = new URL(window.location.href).searchParams
    const fillList = () => {
      select.innerHTML = ''
      this.library.all().forEach(item => {
        const option = document.createElement('option')
        option.value = item.id
        option.textContent = item.name
        select.appendChild(option)
      })
    }
    const choose = (item: ContentItem, reload: boolean) => {
      this.content = item
      select.value = item.id
      deleteButton.hidden = !item.custom
      this.player.setContentMetadata(item.metadata)
      this.renderContent()
      this.setQueryParam('content', item === this.library.all()[0] ? undefined : item.id)
      if (reload) {
        this.closeSimulatedPage?.()
        this.player.load(item.streamUrl).catch(e => console.error('[App] Could not load the content', e))
      }
    }

    fillList()
    choose(this.library.get(params.get('content')) || this.library.all()[0], false)

    // The metadata can still be overridden in the page URL (?contentTitle=...&lang=en)
    const overrides: Partial<ContentMetadata> = {}
    CONTENT_METADATA_KEYS.forEach(key => {
      const value = params.get(key)
      if (value !== null) overrides[key] = key === 'lang' ? normalizeLang(value) : value
    })
    if (Object.keys(overrides).length) {
      this.player.setContentMetadata(overrides)
      this.renderContent()
    }

    select.addEventListener('change', () => {
      const item = this.library.get(select.value)
      if (item) choose(item, true)
      select.blur()
    })

    deleteButton.addEventListener('click', () => {
      if (!this.content.custom || !window.confirm(`Delete "${this.content.name}"?`)) return
      this.library.remove(this.content.id)
      fillList()
      choose(this.library.all()[0], true)
    })

    // Form to add a content, pre-filled with the current one
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement
    LANGUAGES.forEach(({ code, label }) => {
      const option = document.createElement('option')
      option.value = code
      option.textContent = `${label} (${code})`
      field('lang').appendChild(option)
    })
    addButton.addEventListener('click', () => {
      form.reset()
      field('streamUrl').value = this.content.streamUrl
      CONTENT_METADATA_KEYS.forEach(key => { field(key).value = this.player.getContentMetadata()[key] })
      dialog.showModal()
      field('name').focus()
    })
    document.getElementById('content-cancel')?.addEventListener('click', () => dialog.close())
    form.addEventListener('submit', event => {
      event.preventDefault()
      const value = (name: string) => field(name).value.trim()
      const streamUrl = value('streamUrl')
      const metadata = {} as ContentMetadata
      CONTENT_METADATA_KEYS.forEach(key => { metadata[key] = key === 'contentSubtitle' ? field(key).value.replace(/\r\n/g, '\n') : value(key) })
      if (!metadata.contentPath) {
        try {
          // https://host/<service id>/<path>: the path is what comes after the service id
          metadata.contentPath = new URL(streamUrl).pathname.replace(/^\/[^/]+/, '')
        } catch {
          // the form checks that the stream URL is valid
        }
      }
      const item = this.library.add(value('name') || metadata.contentTitle, streamUrl, metadata)
      dialog.close()
      fillList()
      choose(item, true)
    })
  }

  // The device the creatives are told about. Without a fake device, or with the browser, it is a desktop; the
  // orientation of a desktop or a TV follows the shape of its screen (the browser window can be resized)
  private getDeviceInfo(): DeviceInfo {
    const device = document.body.dataset.device
    if (device === 'mobile') {
      return { class: 'mobile', orientation: document.body.dataset.orientation === 'landscape' ? 'landscape' : 'portrait' }
    }
    const landscape = this.playerContainer.offsetWidth >= this.playerContainer.offsetHeight
    return { class: device === 'ctv' ? 'ctv' : 'desktop', orientation: landscape ? 'landscape' : 'portrait' }
  }

  // The fake devices show the current content
  private renderContent() {
    const metadata = this.player.getContentMetadata()
    const setText = (selector: string, text: string) => {
      const element = document.querySelector(selector)
      if (element) element.textContent = text
    }
    setText('.phone-page h2', metadata.contentTitle)
    setText('.phone-page .meta', metadata.contentSubtitle.replace(/\s*\n\s*/g, ' - '))
    setText('.browser-tab:not(.page-tab) span', `${metadata.contentTitle} - Broadpeak`)
    const poster = document.querySelector('.phone-page .poster') as HTMLElement | null
    if (poster) poster.style.backgroundImage = metadata.contentPortraitImage ? `url("${metadata.contentPortraitImage}")` : ''
  }

  private setTransitionSelector() {
    const select = document.getElementById('transition-select') as HTMLSelectElement | null
    if (!select) return
    const fromUrl = new URL(window.location.href).searchParams.get('transition')
    if (fromUrl && Array.from(select.options).some(o => o.value === fromUrl)) select.value = fromUrl
    const apply = () => this.player.setTransition(select.value as PauseAdTransition)
    select.addEventListener('change', () => {
      apply()
      select.blur()
    })
    apply()

    this.bindNumberInput('ad-duration-input', 'adDuration', v => this.player.setAdDuration(v))
    this.bindNumberInput('pause-delay-input', 'pauseDelay', v => this.player.setPauseDelay(v))
  }

  private setDeviceSelector() {
    const group = document.getElementById('device-select')
    const remoteElement = document.getElementById('remote')
    if (!group || !remoteElement) return
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button[data-device]'))

    const remote = mountRemote(remoteElement, key => this.player.pressRemoteKey(key))

    const apply = (device: string) => {
      const ctv = device === 'ctv'
      buttons.forEach(button => {
        const selected = button.dataset.device === device
        button.classList.toggle('active', selected)
        button.setAttribute('aria-checked', String(selected))
      })
      document.body.dataset.device = device
      this.player.setSameOriginCreatives(ctv)
      remote.setKeyboardEnabled(ctv)
      this.applyWebSize()
      this.closeSimulatedPage?.()
      this.setQueryParam('device', device === 'none' ? undefined : device)
      this.setQueryParam('orientation', device === 'mobile' ? document.body.dataset.orientation : undefined)
      // The player container changes size with the device
      window.requestAnimationFrame(() => this.player.handleResize())
    }
    buttons.forEach(button => button.addEventListener('click', () => {
      apply(button.dataset.device as string)
      button.blur()
    }))

    const orientation = new URL(window.location.href).searchParams.get('orientation')
    document.body.dataset.orientation = orientation === 'landscape' ? 'landscape' : 'portrait'

    const fromUrl = new URL(window.location.href).searchParams.get('device')
    apply(fromUrl && buttons.some(b => b.dataset.device === fromUrl) ? fromUrl : 'none')

    this.setRotateButton()
    this.setPhoneClock()
    this.setBrowserResize()
  }

  // The size the user gave to the browser window is applied to the player container (its viewport)
  private applyWebSize() {
    const container = this.playerContainer
    if (document.body.dataset.device !== 'web' || !this.webSize) {
      container.style.width = ''
      container.style.height = ''
      container.style.aspectRatio = ''
      return
    }
    const size = this.clampWebSize(this.webSize.width, this.webSize.height)
    this.webSize = size
    container.style.width = `${size.width}px`
    container.style.height = `${size.height}px`
    container.style.aspectRatio = 'auto'
  }

  private clampWebSize(width: number, height: number) {
    const MARGIN = 24
    const CHROME = 82
    const app = document.querySelector('.app') as HTMLElement
    const maxWidth = Math.max(320, app.clientWidth - 2 * MARGIN)
    const maxHeight = Math.max(200, app.clientHeight - 2 * MARGIN - CHROME)
    return {
      width: Math.round(Math.min(Math.max(width, 320), maxWidth)),
      height: Math.round(Math.min(Math.max(height, 180), maxHeight))
    }
  }

  private setBrowserResize() {
    const readout = document.getElementById('size-readout')
    const RATIOS: Array<[number, string]> = [[16 / 9, '16:9'], [4 / 3, '4:3'], [21 / 9, '21:9'], [1, '1:1'], [3 / 2, '3:2'], [16 / 10, '16:10'], [9 / 16, '9:16'], [3 / 4, '3:4']]
    const describe = (width: number, height: number) => {
      const ratio = width / height
      const known = RATIOS.find(([value]) => Math.abs(value - ratio) < 0.015)
      return `${width} × ${height}  ·  ${known ? known[1] : ratio.toFixed(2)}`
    }
    let hideTimer = -1
    const showReadout = (width: number, height: number) => {
      if (!readout) return
      readout.textContent = describe(width, height)
      readout.classList.add('visible')
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => readout.classList.remove('visible'), 1200)
    }

    document.querySelectorAll<HTMLElement>('.resize-handle').forEach(handle => {
      const edge = handle.dataset.edge || ''

      handle.addEventListener('dblclick', () => {
        this.webSize = undefined
        this.applyWebSize()
        window.requestAnimationFrame(() => {
          const rect = this.playerContainer.getBoundingClientRect()
          showReadout(Math.round(rect.width), Math.round(rect.height))
          this.player.handleResize()
        })
      })

      handle.addEventListener('pointerdown', (down: PointerEvent) => {
        down.preventDefault()
        const start = this.playerContainer.getBoundingClientRect()
        handle.setPointerCapture(down.pointerId)

        // The window stays centered, so an edge follows the pointer when the size changes by twice the movement
        const onMove = (move: PointerEvent) => {
          const dx = move.clientX - down.clientX
          const dy = move.clientY - down.clientY
          let width = start.width
          let height = start.height
          if (edge.includes('e')) width += 2 * dx
          if (edge.includes('w')) width -= 2 * dx
          if (edge.includes('s')) height += 2 * dy
          if (edge.includes('n')) height -= 2 * dy
          this.webSize = { width, height }
          this.applyWebSize()
          showReadout(this.webSize.width, this.webSize.height)
        }
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove)
          handle.removeEventListener('pointerup', onUp)
          handle.removeEventListener('pointercancel', onUp)
          this.player.handleResize()
        }
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('pointerup', onUp)
        handle.addEventListener('pointercancel', onUp)
      })
    })
  }

  // Click-through on the Web and Mobile devices: the page opens in a new tab of the fake browser, or in a web view over
  // the fake phone's screen, instead of in a real browser tab
  private setSimulatedPages() {
    const overlay = document.getElementById('page-overlay')
    const pageFrame = document.getElementById('page-frame') as HTMLIFrameElement | null
    const hostLabel = document.getElementById('page-host')
    const tabs = document.querySelector('.browser-tabs') as HTMLElement | null
    const address = document.querySelector('.browser-address > span') as HTMLElement | null
    const mainTab = tabs?.querySelector('.browser-tab.active') as HTMLElement | null
    const newTabButton = tabs?.querySelector('.new-tab') as HTMLElement | null
    if (!overlay || !pageFrame || !tabs || !address || !mainTab || !newTabButton) return

    const mainAddress = address.innerHTML
    let pageTab: HTMLElement | undefined

    const setAddress = (host: string, path: string) => {
      address.textContent = host
      const pathElement = document.createElement('span')
      pathElement.className = 'path'
      pathElement.textContent = path
      address.appendChild(pathElement)
    }
    const showPage = (show: boolean) => {
      overlay.classList.toggle('open', show)
      mainTab.classList.toggle('active', !show)
      pageTab?.classList.toggle('active', show)
      if (show && pageTab) setAddress(pageTab.dataset.host || '', pageTab.dataset.path || '')
      else address.innerHTML = mainAddress
    }
    const close = () => {
      overlay.classList.remove('open')
      pageTab?.remove()
      pageTab = undefined
      pageFrame.src = 'about:blank'
      mainTab.classList.add('active')
      address.innerHTML = mainAddress
    }
    this.closeSimulatedPage = close

    mainTab.addEventListener('click', () => { if (pageTab) showPage(false) })
    document.getElementById('page-done')?.addEventListener('click', close)

    this.player.setPageOpener(uri => {
      const device = document.body.dataset.device
      if (device !== 'web' && device !== 'mobile') return false
      let url: URL
      try {
        url = new URL(uri, window.location.href)
      } catch {
        return false
      }
      pageFrame.src = url.href
      if (device === 'mobile') {
        if (hostLabel) hostLabel.textContent = url.host
        overlay.classList.add('open')
        return true
      }

      if (!pageTab) {
        pageTab = document.createElement('div')
        pageTab.className = 'browser-tab page-tab'
        pageTab.innerHTML = '<i class="favicon"></i><span></span><b class="close">&times;</b>'
        pageTab.addEventListener('click', () => showPage(true))
        pageTab.querySelector('.close')?.addEventListener('click', e => {
          e.stopPropagation()
          close()
        })
        tabs.insertBefore(pageTab, newTabButton)
      }
      pageTab.dataset.host = url.host
      pageTab.dataset.path = url.pathname === '/' ? '' : url.pathname
      const label = pageTab.querySelector('span')
      if (label) label.textContent = url.host
      showPage(true)
      return true
    })
  }

  private closeSimulatedPage?: () => void

  private setPhoneClock() {
    const clock = document.getElementById('phone-clock')
    if (!clock) return
    const update = () => {
      const now = new Date()
      clock.textContent = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`
    }
    update()
    window.setInterval(update, 1000)
  }

  // Keeps the page URL in line with the settings, so that it can be shared or reloaded as is
  private setQueryParam(name: string, value?: string) {
    const url = new URL(window.location.href)
    if (value === undefined) url.searchParams.delete(name)
    else url.searchParams.set(name, value)
    window.history.replaceState(null, '', url)
  }

  private setRotateButton() {
    const button = document.getElementById('rotate')
    const frame = document.getElementById('frame')
    if (!button || !frame) return

    const notifyResize = () => window.requestAnimationFrame(() => this.player.handleResize())
    button.addEventListener('click', () => {
      document.body.dataset.orientation = document.body.dataset.orientation === 'landscape' ? 'portrait' : 'landscape'
      frame.classList.remove('rotating')
      void frame.offsetWidth // restart the animation
      frame.classList.add('rotating')
      this.setQueryParam('orientation', document.body.dataset.orientation)
      // Creatives are told right away (the layout size does not depend on the turn animation), and again once it is over
      notifyResize()
      window.setTimeout(notifyResize, 500)
      button.blur()
    })
    frame.addEventListener('animationend', () => frame.classList.remove('rotating'))
  }

  private bindNumberInput(id: string, param: string, apply: (seconds: number) => void) {
    const input = document.getElementById(id) as HTMLInputElement | null
    if (!input) return
    const fromUrl = Number(new URL(window.location.href).searchParams.get(param))
    if (fromUrl > 0) input.value = String(fromUrl)
    const update = () => {
      const seconds = Number(input.value)
      if (isFinite(seconds) && seconds >= Number(input.min)) apply(seconds)
    }
    input.addEventListener('input', update)
    update()
  }

  private setResizeObserver() {
    window.addEventListener('resize', () => {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = window.setTimeout(() => {
        console.log('Window resized:', window.innerWidth, window.innerHeight)
        this.applyWebSize()
        this.player?.handleResize()
      }, 200)
    })
  }
}
