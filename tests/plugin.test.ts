import { describe, expect, it } from 'vitest'
import { parseByteRange, safeStaticRelativePath } from '../src/index.ts'
import {
  basename, extensionOf, isPreviewable, producedForClosing, resolveWorkspacePath,
  selectProducedFiles,
} from '../src/client.tsx'

describe('static runtime routing', () => {
  it('accepts only normalized paths below the runtime root', () => {
    expect(safeStaticRelativePath('/dsh-file-viewer/runtime/renderers/pdf.iife.js', '/dsh-file-viewer/runtime'))
      .toBe('renderers/pdf.iife.js')
    expect(safeStaticRelativePath('/dsh-file-viewer/runtime/../package.json', '/dsh-file-viewer/runtime'))
      .toBeNull()
    expect(safeStaticRelativePath('/dsh-file-viewer/runtime//x.js', '/dsh-file-viewer/runtime'))
      .toBeNull()
    expect(safeStaticRelativePath('/dsh-file-viewer/runtime/%2e%2e/x.js', '/dsh-file-viewer/runtime'))
      .toBeNull()
  })
})

describe('byte ranges', () => {
  it('parses normal, suffix, and bounded ranges', () => {
    expect(parseByteRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 })
    expect(parseByteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(parseByteRange('bytes=3-', 10)).toEqual({ start: 3, end: 9 })
  })

  it('rejects malformed and out-of-bounds ranges', () => {
    expect(parseByteRange('chunks=0-1', 10)).toBe('invalid')
    expect(parseByteRange('bytes=9-10', 10)).toBe('invalid')
    expect(parseByteRange(undefined, 10)).toBeUndefined()
  })
})

describe('File Viewer support and deliverable matching', () => {
  it('recognizes supported extensions without treating dotfiles as extensions', () => {
    expect(isPreviewable('/tmp/report.PDF')).toBe(true)
    expect(isPreviewable('archive.zip')).toBe(true)
    expect(isPreviewable('.gitignore')).toBe(false)
    expect(isPreviewable('/tmp/app.exe')).toBe(false)
    expect(extensionOf('/tmp/a/b/report.docx')).toBe('docx')
    expect(basename('/tmp/a\\b/report.docx')).toBe('report.docx')
  })

  it('derives produced paths from the deliverables turn data', () => {
    const owner = {
      seq: 20,
      openFile: () => {},
      turn: {
        data: {
          get: () => ({
            produced: [
              { seq: 1, path: 'a.pdf' },
              { seq: 2, path: 'a.pdf' },
              { seq: 21, path: 'later.pdf' },
              { seq: 3, path: 'b.md' },
            ],
          }),
        },
      },
    }
    expect(producedForClosing(owner)).toEqual(['a.pdf', 'b.md'])
    expect(selectProducedFiles(owner)).toEqual(['a.pdf', 'b.md'])
    expect(selectProducedFiles({ ...owner, turn: { data: { get: () => undefined } } })).toBeNull()
  })

  it('resolves produced paths against a workspace cwd', () => {
    expect(resolveWorkspacePath('/tmp/ws', 'docs/a.pdf')).toBe('/tmp/ws/docs/a.pdf')
    expect(resolveWorkspacePath('/tmp/ws/', '/absolute/a.pdf')).toBe('/absolute/a.pdf')
  })
})
