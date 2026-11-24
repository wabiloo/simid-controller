// Metadata of the content being played. It is injected into the ad parameters of every creative when it is initialised
// (see Player.injectContentMetadata): contentTitle becomes card.title, contentSubtitle card.text and
// contentPortraitImage card.imageUrl, the other values keep their name, and content.durationSec and content.positionSec are added, computed from the playhead.
export interface ContentMetadata {
  contentPath: string
  contentTitle: string
  contentSubtitle: string
  contentPortraitImage: string
  contentLandscapeImage: string
  lang: string
}

// Languages the creatives understand, as 3-letter codes
export const LANGUAGES: Array<{ code: string, label: string }> = [
  { code: 'eng', label: 'English' },
  { code: 'dut', label: 'Dutch' },
  { code: 'spa', label: 'Spanish' },
  { code: 'fra', label: 'French' },
  { code: 'por', label: 'Portuguese' },
  { code: 'cat', label: 'Catalan' }
]

const TWO_LETTER_LANGUAGES: Record<string, string> = { en: 'eng', nl: 'dut', es: 'spa', fr: 'fra', pt: 'por', ca: 'cat' }

// 2-letter codes (en, es...) are turned into the 3-letter ones; anything else is kept as it is
export function normalizeLang(value: string): string {
  const lang = value.trim().toLowerCase()
  return TWO_LETTER_LANGUAGES[lang] || lang
}

export const CONTENT_METADATA_KEYS: Array<keyof ContentMetadata> = [
  'contentPath',
  'contentTitle',
  'contentSubtitle',
  'contentPortraitImage',
  'contentLandscapeImage',
  'lang'
]

export const DEFAULT_CONTENT_METADATA: ContentMetadata = {
  contentPath: '/asset-vod-01/a3player1/usp_test/vod_storage/test1/manifest.mpd',
  contentTitle: 'La Teoría del Big Bang',
  contentSubtitle: 'Temporada 2 \nEpisodio 4',
  contentPortraitImage: 'https://bpkio-cs-demos.s3-eu-west-1.amazonaws.com/atres/teoria-big-bang.png',
  contentLandscapeImage: 'https://bpkio-cs-demos.s3-eu-west-1.amazonaws.com/atres/teoria-big-bang-16x9.png',
  lang: 'spa'
}

// A piece of content that can be played: its stream and the metadata injected into the creatives
export interface ContentItem {
  id: string
  name: string
  streamUrl: string
  metadata: ContentMetadata
  custom?: boolean
}

const BIG_BANG_STREAM_URL = 'https://stream.broadpeak.io/2ab56412b1163ee1d5043591b909aaf9/asset-vod-01/a3player1/usp_test/vod_storage/test1/manifest.mpd'

export const BUILTIN_CONTENTS: ContentItem[] = [
  {
    id: 'big-bang-theory',
    name: 'La Teoría del Big Bang (spanish)',
    streamUrl: BIG_BANG_STREAM_URL,
    metadata: DEFAULT_CONTENT_METADATA
  },
  {
    id: 'big-bang-theory-ca',
    name: 'La Teoria del Big Bang (catalan)',
    streamUrl: BIG_BANG_STREAM_URL,
    metadata: {
      ...DEFAULT_CONTENT_METADATA,
      contentTitle: 'La Teoria del Big Bang',
      contentSubtitle: 'Temporada 2 \nEpisodi 4',
      lang: 'cat'
    }
  },
  {
    id: 'meridian',
    name: 'Meridian',
    streamUrl: 'https://stream.broadpeak.io/2ab56412b1163ee1963f0d497a7eb98a/AVOD/Meridian_1920x1080_30fps_SDR/conditioned/stream.mpd',
    metadata: {
      contentPath: '/AVOD/Meridian_1920x1080_30fps_SDR/conditioned/stream.mpd',
      contentTitle: 'Meridian',
      contentSubtitle: '2025 \nDrama',
      contentPortraitImage: 'https://a.ltrbxd.com/resized/film-poster/3/5/1/1/9/6/351196-meridian-0-600-0-900-crop.jpg?v=49a76b17bc',
      contentLandscapeImage: 'https://a.ltrbxd.com/resized/film-poster/3/5/1/1/9/6/351196-meridian-0-600-0-900-crop.jpg?v=49a76b17bc',
      lang: 'eng'
    }
  }
]

const STORAGE_KEY = 'bpk-simid-demo.contents'

function isContentItem(value: any): value is ContentItem {
  return !!value && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.streamUrl === 'string'
    && !!value.metadata && CONTENT_METADATA_KEYS.every(key => typeof value.metadata[key] === 'string')
}

// The built-in contents, plus the ones added by the user, which are kept in the browser's localStorage
export class ContentLibrary {

  private custom: ContentItem[] = []

  constructor() {
    try {
      const list = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]')
      if (Array.isArray(list)) this.custom = list.filter(isContentItem).map(item => ({ ...item, custom: true, metadata: { ...item.metadata, lang: normalizeLang(item.metadata.lang) } }))
    } catch {
      // unreadable or unavailable storage: only the built-in contents
    }
  }

  public all(): ContentItem[] {
    return [...BUILTIN_CONTENTS, ...this.custom]
  }

  public get(id: string | null | undefined): ContentItem | undefined {
    return this.all().find(item => item.id === id)
  }

  public add(name: string, streamUrl: string, metadata: ContentMetadata): ContentItem {
    const slug = name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'content'
    const item: ContentItem = { id: `${slug}-${Date.now().toString(36)}`, name, streamUrl, metadata, custom: true }
    this.custom.push(item)
    this.save()
    return item
  }

  public remove(id: string): void {
    this.custom = this.custom.filter(item => item.id !== id)
    this.save()
  }

  private save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.custom))
    } catch {
      // storage full or unavailable: the content is only kept for this page
    }
  }
}
