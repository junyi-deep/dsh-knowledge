import { execute, ensure, SyncFailure } from './process.ts'
import { isImage, renderMedia, imageTiles } from './media.ts'
import { windowsOcr, windowsOcrLanguages } from './windows-ocr.ts'

const windows = process.platform === 'win32'
const engine = windows ? 'Windows OCR' : 'macOS Vision'
const maxPages = 32

// osascript hosts the built-in Objective-C bridge, so this works without Xcode,
// a Swift toolchain or an extra runtime. Documents go to stdin only. Never
// interpolate a file name, page text or other document content into the script.
const setup = `
ObjC.import('AppKit')
ObjC.import('PDFKit')
ObjC.import('Vision')
var request = $.VNRecognizeTextRequest.alloc.init
request.recognitionLevel = 0
request.usesLanguageCorrection = false
var supported = ObjC.deepUnwrap(request.supportedRecognitionLanguagesAndReturnError(null))
var languages = ['zh-Hans', 'zh-Hant', 'en-US'].filter(function (l) { return supported.indexOf(l) !== -1 })
`
const recognize =
  setup +
  `
function run(argv) {
  var indices = JSON.parse(argv[0])
  var bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  var doc = argv[1] === 'pdf' ? $.PDFDocument.alloc.initWithData(bytes) : null
  if (doc && !doc.allowsCopying) return JSON.stringify({restricted:true})
  request.recognitionLanguages = $(languages)
  var output = []
  for (var n = 0; n < indices.length; n++) {
    var data = bytes
    if (doc) {
      if (indices[n] >= doc.pageCount) throw Error('invalid page')
      var p = doc.pageAtIndex(indices[n])
      var size = p.boundsForBox(0).size
      var factor = 2100 / Math.max(size.width, size.height)
      var image = p.thumbnailOfSizeForBox($.NSMakeSize(size.width * factor, size.height * factor), 0)
      data = image.TIFFRepresentation
    }
    var handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $.NSDictionary.alloc.init)
    if (!handler.performRequestsError($([request]), null)) throw Error('OCR unavailable')
    var lines = []
    for (var i = 0; i < request.results.count; i++) {
      var best = request.results.objectAtIndex(i).topCandidates(1).firstObject
      if (best) lines.push(ObjC.unwrap(best.string))
    }
    output.push(lines.join('\\n'))
  }
  return JSON.stringify(output)
}
`

export async function ocrStatus(signal = new AbortController().signal) {
  let languages: string[] = []
  if (process.platform === 'darwin') {
    try {
      const output = await execute(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', setup + 'JSON.stringify(languages)'],
        {
          signal,
          cwd: '/',
          label: '检测本地文字识别',
          timeout: 12000,
          maxBytes: 4096,
        },
      )
      languages = JSON.parse(output.toString('utf8'))
    } catch {
      signal.throwIfAborted()
    }
  }
  if (windows) {
    try {
      languages = await windowsOcrLanguages(signal)
    } catch {
      signal.throwIfAborted()
    }
  }
  const available = languages.length > 0
  const names = languages.map((l) =>
    l === 'zh-Hans' ? '简体中文' : l === 'zh-Hant' ? '繁体中文' : l === 'en-US' ? '英文' : l,
  )
  return {
    available,
    engine,
    languages,
    maxPages,
    message: available
      ? '本机使用 ' +
        engine +
        ' 识别图片和 PDF，已安装语言包括' +
        names.join('、') +
        '。每批最多识别 ' +
        maxPages +
        ' 页。识别不上传文件，不收取模型费用，结果请核对。'
      : windows
        ? '当前设备无法使用 Windows OCR。请在系统语言选项安装 OCR 语言包，或选择支持图片的模型。'
        : '当前设备无法使用 macOS Vision。可选择支持图片的模型，或在本机为 PDF 补上文字层后重新导入。',
  }
}

export async function recognizePages(
  bytes: Buffer,
  indices: number[],
  signal: AbortSignal,
): Promise<string[]> {
  return recognizeMedia(
    bytes,
    'pdf',
    indices.map((n) => n + 1),
    signal,
  )
}

// One bounded batch per call. The durable queue chooses batches and saves results.
export async function recognizeMedia(
  bytes: Buffer,
  format: string,
  pages: number[],
  signal: AbortSignal,
  onPage?: (page: number, text: string) => void,
): Promise<string[]> {
  signal.throwIfAborted()
  ensure(bytes.length > 0 && bytes.length <= 100 * 1024 * 1024, '文件大小异常')
  ensure(pages.length <= maxPages, '单批识别不能超过 ' + maxPages + ' 页')
  ensure(format === 'pdf' || isImage(format), '本地文字识别仅支持 PDF 或图片')
  ensure(
    pages.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= (format === 'pdf' ? 5000 : 1)),
    '页码无效',
  )
  if (!pages.length) return []
  if (isImage(format)) {
    const tiles = await imageTiles(bytes, signal, format)
    if (tiles) {
      const results: string[] = []
      if (windows) results.push(...(await windowsOcr(tiles.indices, tiles.raster, signal)))
      else
        for (const index of tiles.indices) {
          const jpeg = Buffer.from(await tiles.raster(index), 'base64')
          results.push(...(await recognizeMedia(jpeg, 'jpeg', [1], signal)))
        }
      const text = results.filter(Boolean).join('\n')
      return pages.map((page) => {
        onPage?.(page, text)
        return text
      })
    }
  }
  const raster = async (page: number) => (await renderMedia(bytes, format, page, signal)).data
  if (windows) return windowsOcr(pages, raster, signal, onPage)
  const info = await ocrStatus(signal)
  ensure(info.available, info.message)
  const indices = pages.map((page) => page - 1)
  const output = await execute(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', recognize, JSON.stringify(indices), format],
    {
      signal,
      cwd: '/',
      label: '本地文字识别',
      timeout: 100000 + pages.length * 5000,
      maxBytes: 20 * 1024 * 1024,
      input: format === 'pdf' ? bytes : Buffer.from(await raster(1), 'base64'),
    },
  )
  let rows: unknown
  try {
    rows = JSON.parse(output.toString('utf8'))
  } catch {}
  if (rows && typeof rows === 'object' && 'restricted' in rows)
    throw new SyncFailure('PDF 限制复制，请使用有权提取文字的版本')
  if (!Array.isArray(rows) || rows.length !== indices.length || rows.some((r) => typeof r !== 'string'))
    throw new SyncFailure('本地识别结果不完整，请拆分 PDF 或补上文字层后重试')
  return rows.map((v: string, k: number) => {
    const text = v.replaceAll('\0', ' ')
    onPage?.(pages[k], text)
    return text
  })
}
