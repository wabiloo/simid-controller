// Narration overlay shown over the player when the page is opened with ?osd=true (styles: #demo-caption in index.html)
export default class Caption {

  private element: HTMLElement
  private textElement: HTMLElement
  private hideTimer?: number
  private enabled: boolean

  constructor(container: HTMLElement) {
    // Overlays are only shown with ?osd=true
    this.enabled = new URL(window.location.href).searchParams.get('osd') === 'true'
    this.element = container.querySelector('#demo-caption') as HTMLElement
    this.textElement = this.element.querySelector('#demo-caption-text') as HTMLElement
  }

  public show(text: string, hideAfterMs?: number): void {
    if (!this.enabled) return
    window.clearTimeout(this.hideTimer)
    const wasVisible = this.element.classList.contains('visible')
    this.element.classList.add('visible')

    this.textElement.textContent = text
    if (wasVisible) {
      // New text slides up and fades in; the panel pulses so the change is noticeable
      this.textElement.animate(
        [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 420, easing: 'cubic-bezier(.2,.9,.3,1.15)' })
      this.element.animate([
        { transform: 'translateX(-50%) scale(1)', boxShadow: '0 8px 26px rgba(0,0,0,.55), 0 0 0 0 rgba(14,189,240,.9)' },
        { transform: 'translateX(-50%) scale(1.035)', boxShadow: '0 8px 26px rgba(0,0,0,.55), 0 0 0 10px rgba(14,189,240,0)' },
        { transform: 'translateX(-50%) scale(1)', boxShadow: '0 8px 26px rgba(0,0,0,.55), 0 0 0 0 rgba(14,189,240,0)' }
      ], { duration: 650, easing: 'ease-out' })
    }

    if (hideAfterMs) {
      this.hideTimer = window.setTimeout(() => this.hide(), hideAfterMs)
    }
  }

  public hide(): void {
    window.clearTimeout(this.hideTimer)
    this.element.classList.remove('visible')
  }
}
