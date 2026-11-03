import { CreativeData, MediaState } from '@broadpeak-tv/simid-controller'
import { SmartLib, StreamingSessionOptions } from '@broadpeak/smartlib'
import '@broadpeak/smartlib-ad'
import '@broadpeak/smartlib-analytics'
import '@broadpeak/smartlib-bitmovin'
import { GenericSimidControllerApi } from '@broadpeak/smartlib-simid'
import Caption from './Caption'
import SimidController from './SimidController'

declare const bitmovin: any


// How the pause ad carousel moves from one creative to the next
export type PauseAdTransition = 'fade' | 'overlap' | 'crossfade' | 'slide' | 'zoom' | 'parallax' | 'iris'
const PAUSE_AD_TRANSITION_MS: Record<PauseAdTransition, number> = {
  fade: 300, overlap: 600, crossfade: 600, slide: 600, zoom: 600, parallax: 800, iris: 800
}
// Transitions where the outgoing creative is animated out (the others leave it in place under the incoming one)
const OUTGOING_LEAVES: PauseAdTransition[] = ['crossfade', 'slide', 'zoom', 'parallax', 'iris']
// Transitions that also need the .simid-exit class for a dedicated exit animation
const OUTGOING_EXIT_CLASS: PauseAdTransition[] = ['slide', 'zoom', 'parallax']

export default class Player {

  private playerContainer: HTMLElement
  private playerElement: HTMLElement

  private player: any // BitmovinPlayer

  private smartlibSession?: any /* StreamingSession */
  private adDatas: Map<string, any> = new Map<string, any>()
  private simidControllers: Map<string, SimidController> = new Map<string, SimidController>()
  private simidIframes: Map<string, HTMLIFrameElement> = new Map<string, HTMLIFrameElement>()
  private bpkSimidController: any /* GenericSimidControllerApi */

  private activePauseAdBreak?: any /* AdBreakData */
  private activePauseAdId?: string
  private pauseAdTimer?: number
  private paused = false

  // Pause ad rotation
  private pauseAds: any[] = []
  private pauseAdIndex = 0
  private rotationTimer?: number
  private rotating = false
  private caption: Caption
  private firstPauseAdShown = false
  private pausePressCaptionShown = false
  private pauseAdBackdrop: HTMLElement | null
  private rotationToken = 0
  private transition: PauseAdTransition = 'fade'
  private adDurationMs = 10000
  private pauseDelayMs = 2000
  private pendingExit?: { adId: string, token: number }
  private trackedAdIds: Set<string> = new Set<string>()
  private handledBreakIds: Set<string> = new Set<string>()

  private contentMetadata: Record<string, string> = {
    contentPosterUrl: 'https://a.ltrbxd.com/resized/film-poster/3/5/1/1/9/6/351196-meridian-0-600-0-900-crop.jpg?v=49a76b17bc',
    contentTitle: 'Meridian'
  }

  constructor(playerContainer: HTMLElement, playerElement: HTMLElement) {
    this.playerContainer = playerContainer
    this.playerElement = playerElement
    this.pauseAdBackdrop = playerContainer.querySelector('#pause-ad-backdrop') as HTMLElement | null
    this.caption = new Caption(playerContainer)
    this.setTransition(this.transition)

    SmartLib.getInstance().init('', '', '')

    this.loadPlayer()
  }

  public setTransition(mode: PauseAdTransition): void {
    this.transition = mode
    this.playerContainer.dataset.transition = mode
    this.playerContainer.style.setProperty('--simid-fade-ms', `${PAUSE_AD_TRANSITION_MS[mode]}ms`)
  }

  public setAdDuration(seconds: number): void {
    this.adDurationMs = seconds * 1000
    // Apply immediately to a running carousel (the current ad gets a full new period)
    if (this.rotationTimer !== undefined) {
      this.stopRotationTimer()
      this.rotationTimer = window.setInterval(() => this.rotatePauseAd(), this.adDurationMs)
    }
  }

  public setPauseDelay(seconds: number): void {
    this.pauseDelayMs = seconds * 1000
  }

  public async load(url: string, startOffset?: number) {

    await this.stop()

    // Split the URL into base URL + query params, so that query params
    // can be passed via setAdParameter() instead of being embedded in the URL
    const parsedUrl = new URL(url)
    const queryParams = new URLSearchParams(parsedUrl.search)
    const baseUrl = parsedUrl.origin + parsedUrl.pathname

    // Create SmartLib session
    this.smartlibSession = SmartLib.getInstance().createStreamingSession()
    this.smartlibSession.setOption(StreamingSessionOptions.AD_TRACKERS_NON_LINEAR_AUTO_SEND, false)
    this.setAdDataListeners(this.smartlibSession)
    this.setAdEventsListeners(this.smartlibSession)

    this.bpkSimidController = new GenericSimidControllerApi()

    // Attach player to smartlib session
    this.smartlibSession.attachPlayer(this.player)

    // Attach bpkSimidController to the session
    this.smartlibSession.attachSimidController(this.bpkSimidController)

    // Set ad parameters from the original URL's query params (must be done before getURL)
    queryParams.forEach((value, name) => {
      console.log(`[Player] setAdParameter: ${name}=${value}`)
      this.smartlibSession.setAdParameter(name, value)
    })

    const result = await this.smartlibSession.getURL(baseUrl)

    const playUrl = result.url || url
    const source: any = playUrl.includes('.m3u8') ? { hls: playUrl } : { dash: playUrl }
    if (startOffset) {
      source.options = { startOffset }
    }

    await this.player.load(source)
    this.player.play()
  }

  public async stop() {
    this.simidControllers.forEach(controller => controller.reset())
    this.smartlibSession?.stopStreamingSession()
    await this.player.unload()
  }

  private injectContentMetadata(adParameters: string): string {
    let params: Record<string, any> = {}
    try {
      params = JSON.parse(adParameters)
    } catch {
      // adParameters was not valid JSON — start from empty object
    }
    Object.assign(params, this.contentMetadata)
    params.durationRemaining = this.getRemainingDuration()
    return JSON.stringify(params)
  }

  private getRemainingDuration(): string {
    const duration = this.player.getDuration()
    if (!duration || !isFinite(duration) || isNaN(duration)) return '...'
    const remaining = Math.max(0, duration - this.player.getCurrentTime())
    if (remaining < 60) return '< 1 min'
    return `${Math.floor(remaining / 60)} min`
  }

  public loadSimid(adId: string, creativeUri: string, adParameters: string, clickThruUrl: string, duration: number, autoStart = false) {

    // Consider player container dimensions as initial creative dimensions
    const playerRect: DOMRect = this.getElementDimensions(this.playerContainer)

    console.log(`[Player] Load SIMID - uri:${creativeUri} duration:${duration}`)
    const creativeData: CreativeData = {
      adParameters,
      clickThruUrl
    }
    const simidController = new SimidController(playerRect, playerRect, creativeUri, creativeData, duration, false, -1)

    simidController.onGetMediaState = () => this.getMediaState()
    simidController.onAddSimid = (iframe: HTMLIFrameElement) => this.addSimidIframe(adId, iframe)
    simidController.onShowSimid = (show: boolean) => this.showSimidIframe(adId, show)
    simidController.onResizeSimid = (dimensions: DOMRect) => this.resizeSimid(adId, dimensions)
    simidController.onResizePlayer = (dimensions: DOMRect) => this.resizePlayer(dimensions)
    simidController.onPauseMedia = () => this.pauseMedia()
    simidController.onPlayMedia = () => this.playMedia()
    simidController.onOpenPage = (uri: string) => this.openPage(uri)
    simidController.onComplete = (skipped: boolean) => this.completeAd(adId, skipped)

    simidController.simidControllerApi = this.bpkSimidController

    console.log(`[Player] Load SIMID controller v${simidController.getVersion()}`)
    simidController.load(autoStart)

    this.simidControllers.set(adId, simidController)
  }

  public handleResize() {
    const playerRect: DOMRect = this.getElementDimensions(this.playerContainer)
    console.log('[Player] Notify resize SIMID:', playerRect)
    this.simidControllers.forEach(controller => controller.notifyResize(playerRect, playerRect, false))
  }

  private loadPlayer() {
    const playerConfig = {
      key: '8ccd9a07-2076-4d36-b8e6-40c412fc90ba',
      style: {
        uiManagerFactory: (playerAPI: any, config: any) =>
          bitmovin.playerui.UIFactory.buildUI(playerAPI, config)
      },
      playback: {
        muted: true,
        autoplay: false
      }
    }

    this.player = new bitmovin.player.Player(this.playerElement, playerConfig)

    // React to pause events to show pause ads
    this.player.on(bitmovin.player.PlayerEvent.Paused, () => this.onVideoPaused())
    // React to play events to hide pause ads
    this.player.on(bitmovin.player.PlayerEvent.Playing, () => this.onVideoPlay())
  }

  private setAdDataListeners(session: any/*: SmartLib.Session*/) {
    session.setAdDataListener({
      onAdData: (adData: any) => {
        console.log('[Player] onAdData:', adData)
      },

      onOutOfBandAdData: (adBreaks: any[]) => {
        console.log('[Player] onOutOfBandAdData:', adBreaks)
        this.onPauseAdBreaksReceived(adBreaks)
      }
    })
  }

  private setAdEventsListeners(session: any/*: SmartLib.Session*/) {
    session.activateAdvertising()
    session.setAdEventsListener({
        onPrepareAdBreak: (adBreakData: any) => {
            console.log('[Player] onPrepareAdBreak:', adBreakData)
        },
        onAdBreakBegin: (adBreakData: any) => {
          console.log('[Player] onAdBreakBegin:', adBreakData)

          if (this.isPauseAdBreak(adBreakData)) {
            console.log('[Player] Pause ad break detected')
            this.activePauseAdBreak = adBreakData
            this.pauseAds = adBreakData.ads || []
            this.pauseAdIndex = 0
            this.firstPauseAdShown = false
          }
        },
        onPrepareAd: (adData: any, adBreakData: any) => {
          console.log('[Player] onPrepareAd:', adData)
          this.adDatas.set(adData.adId, adData)
          // SmartLib prepares/begins all ads of a pause break at once: creatives are loaded one at a time by the rotation
          if (this.isPauseAdBreak(adBreakData)) return
          if (adData.nonLinearIframeResources && adData.nonLinearIframeResources.length) {
            const iframeResource = adData.nonLinearIframeResources[0]
            const adParameters = this.injectContentMetadata(iframeResource.parameters)
            const duration = adData.duration ? (adData.duration / 1000) : 0
            this.loadSimid(adData.adId, iframeResource.url, adParameters, adData.clickURL, duration)
          }
        },
        onAdBegin: (adData: any, adBreakData: any) => {
          console.log('[Player] onAdBegin:', adData)
          if (this.isPauseAdBreak(adBreakData)) {
            if (adData.adId === this.pauseAds[0]?.adId) this.startRotation()
            return
          }
          const simidController = this.simidControllers.get(adData.adId)
          if (simidController) {
            simidController.start()
          }
        },
        onAdSkippable: (adData: any, adBreakData: any, adSkippablePosition: any, adEndPosition: any, adBreakEndPosition: any) => {
          console.log('[Player] onAdSkippable:', adData)
        },
        onAdEnd: (adData: any, adBreakData: any) => {
          console.log('[Player] onAdEnd:', adData)
          this.trackedAdIds.delete(adData.adId)
          const simidController = this.simidControllers.get(adData.adId)
          if (simidController) {
            simidController.reset()
            this.simidControllers.delete(adData.adId)
          }
          this.adDatas.delete(adData.adId)
        },
        onAdBreakEnd: (adBreakData: any) => {
          console.log('[Player] onAdBreakEnd:', adBreakData)
        }
    })
  }

  private getMediaState(): MediaState {
    return {
      currentTime: this.player.getCurrentTime()
    }
  }

  private addSimidIframe(adId: string, iframe: HTMLIFrameElement): boolean {
    if (this.activePauseAdBreak) iframe.classList.add('simid-fade')
    this.playerContainer.appendChild(iframe)
    this.simidIframes.set(adId, iframe)
    return true
  }

  private showSimidIframe(adId: string, show: boolean) {
    const simidIframe = this.simidIframes.get(adId)
    if (!simidIframe) {
      return
    }
    // ensure the pause ad is on top of any other nonlinear ad
    if (this.activePauseAdId) {
      simidIframe.style.zIndex = '20'
    }
    simidIframe.style.display = show ? 'block' : 'none'
    if (show) {
      void simidIframe.offsetWidth // commit display:block so that the opacity transition runs
      simidIframe.classList.add('simid-visible')
    } else {
      simidIframe.classList.remove('simid-visible')
    }

    if (show && this.activePauseAdBreak && adId === this.activePauseAdId) this.onPauseAdShown()

    // trigger trackers (explicitly, AD_TRACKERS_NON_LINEAR_AUTO_SEND is off), once per ad
    if (show && this.activePauseAdBreak) this.announcePauseAd(adId)

    if (show && !this.trackedAdIds.has(adId)) {
      this.trackedAdIds.add(adId)
      console.log(`[Player] Send impression + creativeView for ad ${adId}`)
      this.smartlibSession?.sendTracker('impression', adId)
      this.smartlibSession?.sendTracker('creativeView', adId)
    }
  }

  private resizeSimid(adId: string, dimensions: DOMRect): boolean {
    const simidIframe = this.simidIframes.get(adId)
    if (!simidIframe) {
      return false
    }
    console.log('[Player] Resize SIMID:', dimensions)

    // Check if requested SIMID dimensions is not outside original player container dimensions
    const playerRect: DOMRect = this.getElementDimensions(this.playerContainer)

    const widthFits = dimensions.x + dimensions.width <= Math.ceil(playerRect.width)
    const heightFits = dimensions.y + dimensions.height <= Math.ceil(playerRect.height)
    if (!widthFits || !heightFits) {
      return false;
    }

    this.setElementDimensions(simidIframe, dimensions)
    return true
  }

  private resizePlayer(dimensions: DOMRect) {
    console.log('[Player] Resize player:', dimensions)
    this.setElementDimensions(this.playerElement, dimensions)
  }

  private pauseMedia(): boolean {
    console.log('[Player] Pause media')
    this.player.pause()
    return true
  }

  private playMedia(): boolean {
    console.log('[Player] Play media')

    if (this.rotating) return true
    this.endPauseAd()

    this.player.play()
    return true
  }

  private openPage(uri: string) {
    console.log('[Player] Open page:', uri)
    window.open(uri, '_blank')
  }

  private completeAd(adId: string, skipped: boolean) {
    console.log('[Player] Complete ad, skipped:', skipped)
    const adData = this.adDatas.get(adId)
    if (skipped && this.activePauseAdBreak) {
      // Pause ad dismissed without resuming: stop rotating, keep the player paused
      this.stopRotationTimer()
      this.showBackdrop(false)
      return
    }
    if (skipped && adData) {
      this.skipCurrentAd(adData)
    }
  }

  private getElementDimensions(element: HTMLElement): DOMRect {
    const containerRect = this.playerContainer.getBoundingClientRect()
    const elementRect = element.getBoundingClientRect()
    elementRect.x -= containerRect.x
    elementRect.y -= containerRect.y
    return elementRect
  }

  private setElementDimensions(element: HTMLElement, dimensions: DOMRect) {
    console.log(`[Player] Resize ${element.id} x:${dimensions.x} y:${dimensions.y} w:${dimensions.width} h:${dimensions.height}`)
    const containerRect = this.playerContainer.getBoundingClientRect()
    element.style.height =  (dimensions.height * 100 / containerRect.height).toFixed(2) + '%'
    element.style.width = (dimensions.width * 100 / containerRect.width).toFixed(2) + '%'
    element.style.left = (dimensions.x * 100 / containerRect.width).toFixed(2) + '%'
    element.style.top = (dimensions.y * 100 / containerRect.height).toFixed(2) + '%'
  }

  private skipCurrentAd(adData: any) {
    if (!adData) {
      return
    }
    this.player.seek((adData.startPosition + adData.duration) / 1000)
  }

  private onVideoPaused(): void {
    console.log('[Player] Video paused')
    if (this.smartlibSession) {
      this.caption.show('User presses pause')
      this.pausePressCaptionShown = true
    }
    this.paused = true
    window.clearTimeout(this.pauseAdTimer)
    this.pauseAdTimer = window.setTimeout(() => {
      this.pauseAdTimer = undefined
      if (this.smartlibSession) {
        console.log('[Player] Request pause ads')
        // autoBegin=false: the app begins the break once the ads are received, then rotates them
        this.smartlibSession.requestOutOfBandAds('pause', 0, false, {})
      }
    }, this.pauseDelayMs)
  }

  private onVideoPlay(): void {
    console.log('[Player] Video play event')
    this.paused = false
    window.clearTimeout(this.pauseAdTimer)
    this.pauseAdTimer = undefined
    this.endPauseAd()
  }

  private endPauseAd(): void {
    console.log('[Player] Hide pause ad')
    this.rotationToken++
    this.pendingExit = undefined
    if (this.activePauseAdBreak) {
      this.caption.show('User resumes playback, the carousel stops', 5000)
      this.pausePressCaptionShown = false
    } else if (this.pausePressCaptionShown) {
      // resumed before any ad was shown
      this.caption.hide()
      this.pausePressCaptionShown = false
    }
    this.stopRotationTimer()
    this.showBackdrop(false)
    if (this.activePauseAdBreak) {
      console.log('[Player] Pause ad break found, removing it')
      const breakId = this.activePauseAdBreak.id
      this.activePauseAdBreak = undefined
      this.activePauseAdId = undefined
      this.pauseAds = []
      this.smartlibSession?.endOutOfBandAdBreak(breakId)
    }
  }

  private isPauseAdBreak(adBreakData: any): boolean {
    return adBreakData?.ooba?.name === 'pause'
  }

  private onPauseAdBreaksReceived(adBreaks: any[]): void {
    const newBreak = (adBreaks || []).find(b =>
      this.isPauseAdBreak(b) && b.ads?.length && !this.handledBreakIds.has(b.id))
    if (!newBreak) {
      console.log('[Player] No new pause ad break received')
      return
    }
    this.handledBreakIds.add(newBreak.id)
    if (!this.paused) {
      console.log('[Player] Pause ads received but playback already resumed, ignoring')
      return
    }
    console.log(`[Player] Begin pause ad break ${newBreak.id} with ${newBreak.ads.length} ads`)
    this.smartlibSession.beginOutOfBandAdBreak(newBreak.id)
  }

  private announcePauseAd(adId: string): void {
    const index = this.pauseAds.findIndex(a => a.adId === adId)
    if (index < 0) return
    const n = this.pauseAds.length
    const counter = `Ad ${index + 1}/${n}`
    this.pausePressCaptionShown = false
    if (!this.firstPauseAdShown) {
      this.firstPauseAdShown = true
      this.caption.show(n > 1 ? `${counter} · Ad server returns ${n} ads, carousel starts` : `${counter} · Ad server returns 1 ad`)
    } else if (index === 0) {
      this.caption.show(`${counter} · Back to start of carousel`)
    } else {
      this.caption.show(counter)
    }
  }

  private showBackdrop(show: boolean): void {
    this.pauseAdBackdrop?.classList.toggle('visible', show)
  }

  private startRotation(): void {
    this.stopRotationTimer()
    this.showBackdrop(true)
    this.pauseAdIndex = 0
    this.showPauseAd(0)
    if (this.pauseAds.length > 1) {
      this.rotationTimer = window.setInterval(() => this.rotatePauseAd(), this.adDurationMs)
    }
  }

  private stopRotationTimer(): void {
    window.clearInterval(this.rotationTimer)
    this.rotationTimer = undefined
  }

  private rotatePauseAd(): void {
    if (!this.activePauseAdBreak || this.pauseAds.length < 2) return
    this.pauseAdIndex = (this.pauseAdIndex + 1) % this.pauseAds.length
    console.log(`[Player] Rotate to pause ad #${this.pauseAdIndex}`)
    this.showPauseAd(this.pauseAdIndex)
  }

  private async showPauseAd(index: number): Promise<void> {
    const token = ++this.rotationToken

    if (this.transition !== 'fade') {
      this.showPauseAdWithTransition(index, token)
      return
    }
    this.pendingExit = undefined

    // Fade out the creative currently displayed (CSS transition driven by the .simid-visible class)
    const fadingOut = Array.from(this.simidIframes.values()).filter(i => i.classList.contains('simid-visible'))
    if (fadingOut.length) {
      fadingOut.forEach(i => i.classList.remove('simid-visible'))
      await new Promise(resolve => window.setTimeout(resolve, PAUSE_AD_TRANSITION_MS.fade))
      if (token !== this.rotationToken || !this.activePauseAdBreak) return // pause ended meanwhile
    }

    // Remove the creative currently displayed. Resetting a SIMID controller asks the player to resume
    // playback, which must be ignored here since the pause is still ongoing.
    this.rotating = true
    try {
      this.simidControllers.forEach(controller => controller.reset())
      this.simidControllers.clear()
    } finally {
      this.rotating = false
    }

    const adData = this.pauseAds[index]
    if (!adData) return
    this.activePauseAdId = adData.adId
    this.loadPauseSimid(adData, true)
  }

  // overlap / crossfade / slide: the next creative is preloaded (hidden) and starts while the current one is still
  // displayed. The current one is only removed once the transition is over (see onPauseAdShown).
  private showPauseAdWithTransition(index: number, token: number): void {
    const adData = this.pauseAds[index]
    if (!adData) return
    if (!this.simidControllers.has(adData.adId) && !this.loadPauseSimid(adData, false)) return

    const outgoingId = this.activePauseAdId
    this.pendingExit = outgoingId && outgoingId !== adData.adId ? { adId: outgoingId, token } : undefined
    this.activePauseAdId = adData.adId
    this.simidControllers.get(adData.adId)?.start()
  }

  // Called when a pause ad creative becomes visible
  private onPauseAdShown(): void {
    if (this.transition === 'fade') return
    const exit = this.pendingExit
    this.pendingExit = undefined
    if (!exit || exit.token !== this.rotationToken) {
      this.preloadNextPauseAd()
      return
    }

    // overlap: the incoming creative fades in on top of the outgoing one, which stays as is
    const outgoing = this.simidIframes.get(exit.adId)
    if (OUTGOING_LEAVES.includes(this.transition)) outgoing?.classList.remove('simid-visible')
    if (OUTGOING_EXIT_CLASS.includes(this.transition)) outgoing?.classList.add('simid-exit')

    window.setTimeout(() => {
      if (exit.token !== this.rotationToken || !this.activePauseAdBreak) return // pause ended meanwhile
      this.resetPauseController(exit.adId)
      this.preloadNextPauseAd()
    }, PAUSE_AD_TRANSITION_MS[this.transition])
  }

  private preloadNextPauseAd(): void {
    if (this.transition === 'fade' || !this.activePauseAdBreak || this.pauseAds.length < 2) return
    const next = this.pauseAds[(this.pauseAdIndex + 1) % this.pauseAds.length]
    if (!next || this.simidControllers.has(next.adId)) return
    this.loadPauseSimid(next, false)
  }

  // Resetting a SIMID controller asks the player to resume playback, which must be ignored while the pause is ongoing
  private resetPauseController(adId: string): void {
    this.rotating = true
    try {
      this.simidControllers.get(adId)?.reset()
      this.simidControllers.delete(adId)
    } finally {
      this.rotating = false
    }
  }

  private loadPauseSimid(adData: any, autoStart: boolean): boolean {
    const iframeResource = adData?.nonLinearIframeResources?.[0]
    if (!iframeResource) {
      console.warn('[Player] Pause ad has no SIMID resource:', adData)
      return false
    }
    const adParameters = this.injectContentMetadata(iframeResource.parameters)
    this.loadSimid(adData.adId, iframeResource.url, adParameters, adData.clickURL, 0, autoStart)
    return true
  }
}
