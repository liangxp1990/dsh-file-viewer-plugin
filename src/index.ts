/**
 * File Viewer Host half.
 *
 * The endpoint deliberately treats the session cwd as the security root: a
 * request must name a live session, and the resolved real path must remain
 * inside that session's canonical cwd. This keeps the convenience endpoint
 * from becoming an arbitrary-file reader when the Web UI listens on a network
 * interface.
 */
import { createReadStream } from 'node:fs'
import { stat, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import Schema from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import type { FileViewerWireConfig } from './shared.ts'

export const name = 'dsh-file-viewer-host'
export const inject = ['webServer', 'sessions']

export interface Config {
  maxFileSizeMb: number
  serveRuntime: boolean
  runtimeUrl: string
  assetBaseUrl: string
}

export const Config: Schema<Config> = Schema.object({
  maxFileSizeMb: Schema.number().min(1).max(2048).default(100),
  serveRuntime: Schema.boolean().default(true),
  runtimeUrl: Schema.string().default('/dsh-file-viewer/runtime.js'),
  assetBaseUrl: Schema.string().default('/dsh-file-viewer/runtime/'),
})

interface SessionLike {
  header?: { cwd?: unknown }
}

interface SessionsLike {
  get(sessionId: string): SessionLike | undefined
}

interface RouteLike {
  register(route: { kind: 'exact' | 'prefix'; path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }): () => void
}

const API_CONFIG = '/api/dsh-file-viewer/config'
const API_FILE = '/api/dsh-file-viewer/file'
const RUNTIME_SCRIPT = '/dsh-file-viewer/runtime.js'
const RUNTIME_PREFIX = '/dsh-file-viewer/runtime'

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  wasm: 'application/wasm',
  otf: 'font/otf',
  ttf: 'font/ttf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

const require = createRequire(import.meta.url)

function webServerOf(ctx: Context): RouteLike {
  const value = (ctx as Context & { webServer?: RouteLike }).webServer
  if (value === undefined) throw new Error('dsh-file-viewer: ctx.webServer is unavailable')
  return value
}

function sessionsOf(ctx: Context): SessionsLike {
  const value = (ctx as Context & { sessions?: SessionsLike }).sessions
  if (value === undefined) throw new Error('dsh-file-viewer: ctx.sessions is unavailable')
  return value
}

function sendJson(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(body)
}

function fail(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { code, message })
}

function contentTypeFor(path: string): string {
  const extension = path.includes('.') ? path.split('.').pop()!.toLowerCase() : ''
  return CONTENT_TYPES[extension] ?? 'application/octet-stream'
}

/** Validate a URL path underneath a static route against traversal and NUL bytes. */
export function safeStaticRelativePath(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(`${prefix}/`)) return null
  const relative = pathname.slice(prefix.length + 1)
  if (relative.length === 0 || relative.includes('\0')) return null
  const decoded = decodeURIComponent(relative)
  const parts = decoded.split('/')
  if (parts.some(part => part.length === 0 || part === '.' || part === '..')) return null
  return parts.join('/')
}

function isInside(root: string, candidate: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return candidate === root || candidate.startsWith(prefix)
}

/** Parse a single, well-formed byte range as required by media/PDF fetchers. */
export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | undefined {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return 'invalid'
  let start: number
  let end: number
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    if (!Number.isSafeInteger(start) || start < 0 || start >= size) return 'invalid'
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isSafeInteger(end) || end < start || end >= size) return 'invalid'
  }
  return { start, end }
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

async function streamFile(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  size: number,
  options: { type: string; cacheControl: string; filename?: string; range?: boolean },
): Promise<void> {
  const range = options.range ? parseByteRange(req.headers.range, size) : undefined
  if (range === 'invalid') {
    res.writeHead(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' })
    res.end()
    return
  }
  const selected = range === undefined ? undefined : range
  const length = selected === undefined ? size : selected.end - selected.start + 1
  const headers: Record<string, string | number> = {
    'content-type': options.type,
    'content-length': length,
    'cache-control': options.cacheControl,
    'accept-ranges': 'bytes',
  }
  if (options.filename !== undefined) headers['content-disposition'] = contentDisposition(options.filename)
  if (selected !== undefined) {
    headers['content-range'] = `bytes ${selected.start}-${selected.end}/${size}`
  }
  res.writeHead(selected === undefined ? 200 : 206, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  await new Promise<void>((resolveStream, rejectStream) => {
    const stream = createReadStream(path, selected === undefined ? undefined : { start: selected.start, end: selected.end })
    stream.on('error', rejectStream)
    stream.on('end', resolveStream)
    stream.pipe(res)
  })
}

function requireFrom(base: string | undefined): NodeJS.Require | undefined {
  if (base === undefined || base === '') return undefined
  try {
    return createRequire(base.startsWith('file:') ? base : join(base, 'package.json'))
  } catch {
    return undefined
  }
}

function packageDirectory(baseUrl: string | undefined): string | null {
  try {
    const requirers = [require, requireFrom(baseUrl)]
    let packageJson: string | undefined
    for (const requirer of requirers) {
      if (requirer === undefined) continue
      try {
        packageJson = requirer.resolve('@file-viewer/web-full/package.json') as string
        break
      } catch {
        // Try the profile-root fallback.
      }
    }
    if (packageJson === undefined) return null
    return resolve(packageJson, '..')
  } catch {
    return null
  }
}

async function serveRuntime(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  baseUrl: string | undefined,
): Promise<void> {
  const packageDir = packageDirectory(baseUrl)
  if (packageDir === null) {
    fail(res, 404, 'RUNTIME_NOT_INSTALLED', 'Install @file-viewer/web-full@2.2.9, or configure runtimeUrl/assetBaseUrl to a trusted CDN deployment.')
    return
  }
  const dist = join(packageDir, 'dist')
  let target: string
  if (pathname === RUNTIME_SCRIPT) {
    target = join(dist, 'flyfish-file-viewer-web-full.iife.js')
  } else {
    const relative = safeStaticRelativePath(pathname, RUNTIME_PREFIX)
    target = relative === null ? '' : join(dist, relative)
  }
  if (target === '') {
    fail(res, 404, 'RUNTIME_NOT_FOUND', 'Unknown File Viewer runtime path.')
    return
  }
  const [realTarget, realDist] = await Promise.all([realpath(target), realpath(dist)])
  if (!isInside(realDist, realTarget)) {
    fail(res, 404, 'RUNTIME_NOT_FOUND', 'Unknown File Viewer runtime path.')
    return
  }
  const info = await stat(realTarget)
  if (!info.isFile()) {
    fail(res, 404, 'RUNTIME_NOT_FOUND', 'File Viewer runtime path is not a file.')
    return
  }
  await streamFile(req, res, realTarget, info.size, {
    type: contentTypeFor(realTarget),
    cacheControl: pathname === RUNTIME_SCRIPT ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
}

export function apply(ctx: Context, config: Config): void {
  const sessions = sessionsOf(ctx)
  const webServer = webServerOf(ctx)
  const baseUrl = (ctx as Context & { baseUrl?: string }).baseUrl
  const publicConfig: FileViewerWireConfig = {
    runtimeUrl: config.runtimeUrl,
    assetBaseUrl: config.assetBaseUrl,
  }

  const fileHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        fail(res, 405, 'METHOD_NOT_ALLOWED', 'Use GET or HEAD.')
        return
      }
      const url = new URL(req.url ?? '/', 'http://local')
      const sessionId = url.searchParams.get('session') ?? ''
      const requestedPath = url.searchParams.get('path') ?? ''
      if (sessionId === '' || requestedPath === '') {
        fail(res, 400, 'INVALID_REQUEST', 'Both session and path query parameters are required.')
        return
      }
      const cwd = sessions.get(sessionId)?.header?.cwd
      if (typeof cwd !== 'string' || cwd === '') {
        fail(res, 403, 'SESSION_NOT_FOUND', 'The named session has no readable workspace root.')
        return
      }
      const root = await realpath(resolve(cwd))
      const candidate = resolve(root, requestedPath)
      if (!isInside(root, candidate)) {
        fail(res, 403, 'OUTSIDE_WORKSPACE', 'Preview files must stay inside the session workspace.')
        return
      }
      let realCandidate: string
      try {
        realCandidate = await realpath(candidate)
      } catch {
        fail(res, 404, 'FILE_NOT_FOUND', 'The produced file no longer exists.')
        return
      }
      if (!isInside(root, realCandidate)) {
        fail(res, 403, 'SYMLINK_ESCAPE', 'The produced file resolves outside the session workspace.')
        return
      }
      const info = await stat(realCandidate)
      if (!info.isFile()) {
        fail(res, 404, 'NOT_A_FILE', 'The produced path is not a file.')
        return
      }
      const limit = config.maxFileSizeMb * 1024 * 1024
      if (info.size > limit) {
        fail(res, 413, 'FILE_TOO_LARGE', `The file exceeds the configured ${config.maxFileSizeMb} MiB preview limit.`)
        return
      }
      const filename = basename(realCandidate)
      await streamFile(req, res, realCandidate, info.size, {
        type: contentTypeFor(realCandidate),
        cacheControl: 'no-store',
        filename,
        range: true,
      })
    } catch (error) {
      if (!res.headersSent) {
        fail(res, 404, 'PREVIEW_FAILED', error instanceof Error ? error.message : 'Unable to read the file.')
      } else {
        res.destroy(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  const configHandler = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', 'Use GET or HEAD.')
      return
    }
    sendJson(res, 200, publicConfig)
  }

  const runtimeHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !config.serveRuntime) {
      fail(res, 405, 'RUNTIME_DISABLED', 'The local File Viewer runtime is disabled.')
      return
    }
    try {
      await serveRuntime(req, res, new URL(req.url ?? '/', 'http://local').pathname, baseUrl)
    } catch {
      if (!res.headersSent) fail(res, 404, 'RUNTIME_NOT_FOUND', 'File Viewer runtime asset not found.')
      else res.destroy()
    }
  }

  ctx.effect(() => {
    const disposers = [
      webServer.register({ kind: 'exact', path: API_CONFIG, handler: configHandler }),
      webServer.register({ kind: 'exact', path: API_FILE, handler: fileHandler }),
      webServer.register({ kind: 'exact', path: RUNTIME_SCRIPT, handler: runtimeHandler }),
      webServer.register({ kind: 'prefix', path: RUNTIME_PREFIX, handler: runtimeHandler }),
    ]
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }, 'dsh-file-viewer: HTTP routes')
}
