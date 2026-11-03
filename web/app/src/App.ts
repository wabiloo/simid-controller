import Player, { PauseAdTransition } from './Player'

const DEFAULT_STREAM_URL = 'https://dcv5s0ei7csoc.cloudfront.net/2ab56412b1163ee1f2c20f39d03e6ede/AVOD/Meridian_1920x1080_30fps_SDR/conditioned/stream.mpd?ooba-tag=multi-pause'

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

  private player: Player

  constructor() {
    this.playerContainer = document.getElementById('player-container') as HTMLElement
    this.playerElement = document.getElementById('player') as HTMLElement

    this.player = new Player(this.playerContainer, this.playerElement)
    this.setTransitionSelector()

    this.setResizeObserver()
  }

  public async init() {
    const params = (new URL(window.location.href)).searchParams
    const url = params.get('url') || DEFAULT_STREAM_URL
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
        this.player?.handleResize()
      }, 200)
    })
  }
}
