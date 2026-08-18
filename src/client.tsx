/** @jsxImportSource react */
import { useEffect, useSyncExternalStore } from 'react'
import { DEFAULT_SUPPORTED_EXTENSIONS } from '@file-viewer/core'
import type { FileViewerTarget, FileViewerWireConfig } from './shared.ts'

export const name = 'dsh-file-viewer-client'
export const inject = ['slots', 'locale']

const NS = 'dsh-file-viewer'
const CONFIG_URL = '/api/dsh-file-viewer/config'
const FILE_URL = '/api/dsh-file-viewer/file'
const RUNTIME_SCRIPT_ID = 'dsh-file-viewer-web-full'
const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set(DEFAULT_SUPPORTED_EXTENSIONS)

const zh = {
  'tail.label': '产物',
  'tail.open': '预览 {name}',
  'panel.title': '文件预览',
  'panel.close': '关闭预览',
  'panel.loading': '正在加载预览引擎…',
  'panel.openOriginal': '下载原文件',
  'panel.runtimeError': '预览引擎加载失败。',
}

const en: Record<keyof typeof zh, string> = {
  'tail.label': 'Produced',
  'tail.open': 'Preview {name}',
  'panel.title': 'File preview',
  'panel.close': 'Close preview',
  'panel.loading': 'Loading preview engine…',
  'panel.openOriginal': 'Download original file',
  'panel.runtimeError': 'The preview engine failed to load.',
}

type Translate = (key: keyof typeof zh, params?: Record<string, string>) => string

interface TurnTailOwner {
  turn: { data: { get(key: string): unknown } }
  seq: number
  openFile(path: string): void
}

interface ProducedRecord {
  seq: number
  path: string
}

interface ProducedData {
  produced?: readonly ProducedRecord[]
}

interface SlotRegistry {
  inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  register(options: Record<string, unknown>, component: (props: never) => unknown): () => void
}

interface LocaleService {
  register(ns: string, dictionaries: Record<string, Record<string, string>>): () => void
}

interface ClientContext {
  slots: SlotRegistry
  locale: LocaleService
  effect(factory: () => () => void, label?: string): () => void
}

interface GlobalViewerRuntime {
  defineFileViewerElement?: (tagName?: string) => unknown
  setDefaultFullAssetBaseUrl?: (baseUrl: string | URL) => void
}

interface BrowserWindow extends Window {
  FlyfishFileViewerWebFull?: GlobalViewerRuntime
}

declare global {
  namespace JSX {
    interface IntrinsicElements {
      'flyfish-file-viewer': Record<string, string | number | boolean | undefined>
    }
  }
}

type PanelStatus = 'loading' | 'ready' | 'error'

interface ViewerState {
  target: FileViewerTarget | undefined
  status: PanelStatus
  error: string | undefined
}

class ViewerController {
  private state: ViewerState = { target: undefined, status: 'loading', error: undefined }
  private readonly listeners = new Set<() => void>()
  private configPromise: Promise<FileViewerWireConfig> | undefined
  private runtimePromise: Promise<void> | undefined
  private scriptElement: HTMLScriptElement | undefined

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): ViewerState => this.state

  open(sessionId: string, path: string): void {
    const target: FileViewerTarget = {
      sessionId,
      path,
      filename: basename(path),
      url: `${FILE_URL}?${new URLSearchParams({ session: sessionId, path })}`,
    }
    this.set({ target, status: 'loading', error: undefined })
    this.prepare().catch((error: unknown) => {
      if (this.state.target?.url !== target.url) return
      this.set({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  close = (): void => {
    this.set({ target: undefined, status: 'loading', error: undefined })
  }

  dispose = (): void => {
    this.listeners.clear()
    this.scriptElement?.remove()
    this.scriptElement = undefined
  }

  private set(patch: Partial<ViewerState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  private async prepare(): Promise<void> {
    const config = await this.loadConfig()
    await this.loadRuntime(config)
    if (this.state.target !== undefined) this.set({ status: 'ready' })
  }

  private loadConfig(): Promise<FileViewerWireConfig> {
    this.configPromise ??= fetch(CONFIG_URL, { credentials: 'same-origin' }).then(async response => {
      if (!response.ok) throw new Error(`File Viewer config endpoint returned ${response.status}`)
      const value = await response.json() as Partial<FileViewerWireConfig>
      if (typeof value.runtimeUrl !== 'string' || typeof value.assetBaseUrl !== 'string') {
        throw new Error('File Viewer config response is incomplete')
      }
      validateUrl(value.runtimeUrl, 'runtimeUrl')
      validateUrl(value.assetBaseUrl, 'assetBaseUrl')
      return value as FileViewerWireConfig
    })
    return this.configPromise.catch(error => {
      this.configPromise = undefined
      throw error
    })
  }

  private loadRuntime(config: FileViewerWireConfig): Promise<void> {
    this.runtimePromise ??= (async () => {
      await loadScript(config.runtimeUrl)
      const runtime = (window as BrowserWindow).FlyfishFileViewerWebFull
      if (runtime === undefined) throw new Error('File Viewer runtime did not expose its global API')
      runtime.setDefaultFullAssetBaseUrl?.(config.assetBaseUrl)
      runtime.defineFileViewerElement?.()
    })().catch(error => {
      this.runtimePromise = undefined
      throw error
    })
    return this.runtimePromise
  }
}

function validateUrl(value: string, field: string): void {
  if (value.startsWith('/') && !value.startsWith('//')) return
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') return
  } catch {
    // Fall through to the shared error.
  }
  throw new Error(`${field} must be a root-relative http(s) URL`)
}

async function loadScript(src: string): Promise<HTMLScriptElement> {
  const existing = document.getElementById(RUNTIME_SCRIPT_ID) as HTMLScriptElement | null
  if (existing?.dataset.loaded === 'true') return existing
  // A failed element has already fired its error event and can never load.
  // Replace it so a later click retries instead of waiting forever.
  existing?.remove()
  const element = document.createElement('script')
  element.id = RUNTIME_SCRIPT_ID
  element.src = src
  element.crossOrigin = 'anonymous'
  document.head.appendChild(element)
  return new Promise<HTMLScriptElement>((resolve, reject) => {
    element.addEventListener('load', () => {
      element.dataset.loaded = 'true'
      resolve(element)
    }, { once: true })
    element.addEventListener('error', () => {
      reject(new Error(`Unable to load File Viewer runtime from ${src}`))
    }, { once: true })
  })
}

export function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

export function extensionOf(path: string): string {
  const filename = basename(path)
  const at = filename.lastIndexOf('.')
  return at <= 0 ? '' : filename.slice(at + 1).toLowerCase()
}

export function isPreviewable(path: string): boolean {
  const extension = extensionOf(path)
  return extension !== '' && SUPPORTED_EXTENSIONS.has(extension)
}

export function resolveWorkspacePath(cwd: string | undefined, path: string): string {
  if (path.startsWith('/') || /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')) return path
  if (cwd === undefined || cwd === '') return path
  return `${cwd.replace(/[/\\]+$/, '')}/${path.replace(/^[/\\]+/, '')}`
}

export function producedForClosing(owner: TurnTailOwner): readonly string[] {
  const data = owner.turn.data.get('deliverables') as ProducedData | undefined
  if (data === undefined) return []
  const paths: string[] = []
  const seen = new Set<string>()
  for (const produced of data.produced ?? []) {
    if (produced.seq > owner.seq || seen.has(produced.path)) continue
    seen.add(produced.path)
    paths.push(produced.path)
  }
  return paths
}

export function selectProducedFiles(owner: TurnTailOwner): readonly string[] | null {
  const paths = producedForClosing(owner)
  return paths.length === 0 ? null : paths
}

interface TailProps extends TurnTailOwner {
  matched: readonly string[]
  sessionId: string
  t: Translate
}

function ProducedFileLinks({ matched, openFile, sessionId, t }: TailProps): JSX.Element {
  return (
    <div style={tailRootStyle} data-dsh-file-viewer-tail>
      <span style={tailLabelStyle}>{t('tail.label')}</span>
      <div style={tailRowStyle}>
        {matched.map(path => (
          <button
            key={path}
            type="button"
            title={path}
            aria-label={t('tail.open', { name: path })}
            style={chipStyle}
            onClick={() => {
              if (isPreviewable(path)) viewer.open(sessionId, path)
              else openFile(path)
            }}
          >
            {basename(path)}
          </button>
        ))}
      </div>
    </div>
  )
}

interface OverlayProps {
  t: Translate
}

function FileViewerOverlay({ t }: OverlayProps): JSX.Element | null {
  const state = useSyncExternalStore(viewer.subscribe, viewer.getSnapshot)
  const target = state.target
  useEffect(() => {
    if (target === undefined) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') viewer.close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [target])
  if (target === undefined) return null
  return (
    <section style={panelStyle} role="dialog" aria-label={t('panel.title')} data-dsh-file-viewer-panel>
      <header style={headerStyle}>
        <div>
          <div style={titleStyle}>{t('panel.title')}</div>
          <div title={target.path} style={pathStyle}>{target.path}</div>
        </div>
        <div style={headerActionsStyle}>
          <a href={target.url} style={downloadStyle} target="_blank" rel="noreferrer">
            {t('panel.openOriginal')}
          </a>
          <button type="button" style={closeStyle} aria-label={t('panel.close')} onClick={viewer.close}>×</button>
        </div>
      </header>
      <div style={bodyStyle}>
        {state.status === 'loading' && <div style={messageStyle}>{t('panel.loading')}</div>}
        {state.status === 'error' && (
          <div style={messageStyle}>
            <div>{t('panel.runtimeError')}</div>
            {state.error !== undefined && <div style={errorDetailStyle}>{state.error}</div>}
          </div>
        )}
        {state.status === 'ready' && (
          <flyfish-file-viewer
            src={target.url}
            filename={target.filename}
            theme="system"
            toolbar-position="bottom-right"
          />
        )}
      </div>
    </section>
  )
}

const tailRootStyle = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  margin: '16px 0 0',
  font: '13px/22px inherit',
} as const

const tailLabelStyle = {
  color: 'var(--dsw-alias-label-tertiary)',
  flex: '0 0 auto',
} as const

const tailRowStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  minWidth: '0',
} as const

const chipStyle = {
  maxWidth: '320px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  margin: 0,
  padding: '0 8px',
  border: 'none',
  borderRadius: '6px',
  background: 'var(--dsw-alias-interactive-bg-hover)',
  color: 'var(--dsw-alias-label-secondary)',
  font: 'inherit',
  cursor: 'pointer',
} as const

const panelStyle = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  width: 'min(720px, 92vw)',
  display: 'flex',
  flexDirection: 'column',
  zIndex: 30,
  background: 'var(--dsw-alias-bg-base)',
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  boxShadow: '-18px 0 48px rgba(15, 23, 42, 0.18)',
} as const

const headerStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '12px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
} as const

const titleStyle = {
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
} as const

const pathStyle = {
  maxWidth: '48vw',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--dsw-alias-label-tertiary)',
  font: '12px/18px inherit',
} as const

const headerActionsStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flex: '0 0 auto',
} as const

const downloadStyle = {
  color: 'var(--dsw-alias-label-secondary)',
  font: '12px/18px inherit',
  textDecoration: 'none',
} as const

const closeStyle = {
  width: '28px',
  height: '28px',
  border: 'none',
  borderRadius: '6px',
  background: 'var(--dsw-alias-interactive-bg-hover)',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  fontSize: 18,
  lineHeight: 1,
} as const

const bodyStyle = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
} as const

const messageStyle = {
  margin: 'auto',
  padding: '24px',
  color: 'var(--dsw-alias-label-secondary)',
  textAlign: 'center',
} as const

const errorDetailStyle = {
  marginTop: 8,
  color: 'var(--dsw-alias-label-tertiary)',
  font: '12px/18px inherit',
  wordBreak: 'break-all',
} as const

const viewer = new ViewerController()

export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    // React owns the body style; the custom element must explicitly fill it.
    const globalStyle = document.createElement('style')
    globalStyle.dataset.dshFileViewer = 'true'
    globalStyle.textContent = 'flyfish-file-viewer{display:block;width:100%;height:100%;min-height:0}'
    document.head.appendChild(globalStyle)
    return () => { globalStyle.remove() }
  }, 'dsh-file-viewer: global styles')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-file-viewer: dictionaries')
  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register({
      name: 'conversation.chat.turnTail',
      priority: -10,
      select: selectProducedFiles,
      locale: NS,
    }, ProducedFileLinks as (props: never) => unknown))
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({
      name: 'shell.overlay',
      id: 'dsh-file-viewer',
      order: 1000,
      locale: NS,
    }, FileViewerOverlay as (props: never) => unknown))
  ctx.effect(() => () => { viewer.dispose() }, 'dsh-file-viewer: runtime resources')
}
