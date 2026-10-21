import Player from './Player'

const DEFAULT_STREAM_URL = 'https://dcv5s0ei7csoc.cloudfront.net/2ab56412b1163ee1f2c20f39d03e6ede/AVOD/Meridian_1920x1080_30fps_SDR/conditioned/stream.mpd?ooba-tag=multi-pause'

export default class App {

  private playerContainer: HTMLElement
  private playerElement: HTMLElement

  private resizeTimer: number = -1

  private player: Player

  constructor() {
    this.playerContainer = document.getElementById('player-container') as HTMLElement
    this.playerElement = document.getElementById('player') as HTMLElement

    this.player = new Player(this.playerContainer, this.playerElement)

    this.setResizeObserver()
  }

  public async init() {
    const urlParam = (new URL(window.location.href)).searchParams.get('url')
    const url = urlParam || DEFAULT_STREAM_URL

    setTimeout(() => this.loadStream(url), 2000)
  }

  public async reset() {
    await this.stopStream()
  }

  private async loadStream(url: string) {
    await this.player.load(url)
  }

  private async stopStream() {
    await this.player.stop()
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
