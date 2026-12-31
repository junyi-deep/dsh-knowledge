import type { Sharp } from 'sharp'
import { ensure, SyncFailure } from '../process.ts'
import type { Parser } from './types.ts'

const maxPixels = 32_000_000
const invalid = '图片格式不符或文件损坏，请另存为 PNG 后重试'
function dimensions(width: number, height: number) {
  ensure(
    width > 0 && height > 0 && width <= 32768 && height <= 32768 && width * height <= maxPixels,
    '扫描图片超过 3200 万像素或单边超过 32768，请先缩小尺寸',
  )
}

// Accept only uncompressed BGR/BGRX. Do not pass arbitrary bitmap data,
// embedded profiles or executable paths to native image decoders.
async function bitmap(bytes: Buffer, signal: AbortSignal) {
  ensure(bytes.length >= 54 && bytes.readUInt16LE(0) === 0x4d42, invalid)
  const header = bytes.readUInt32LE(14)
  const offset = bytes.readUInt32LE(10)
  const width = bytes.readInt32LE(18)
  const signedHeight = bytes.readInt32LE(22)
  const height = Math.abs(signedHeight)
  const step = bytes.readUInt16LE(28) / 8
  ensure(
    [40, 52, 56, 108, 124].includes(header) &&
      bytes.readUInt16LE(26) === 1 &&
      (step === 3 || step === 4) &&
      bytes.readUInt32LE(30) === 0,
    '仅支持未压缩的 24 位或 32 位 BMP，请转换为 PNG 后重试',
  )
  dimensions(width, height)
  const stride = Math.ceil((width * step) / 4) * 4
  ensure(offset >= 14 + header && offset + height * stride <= bytes.length, invalid)
  const rgb = Buffer.allocUnsafe(width * height * 3)
  for (let y = 0; y < height; y++) {
    if (y % 128 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal.throwIfAborted()
    }
    let src = offset + (signedHeight > 0 ? height - 1 - y : y) * stride
    let dest = y * width * 3
    for (let x = 0; x < width; x++, src += step) {
      rgb[dest++] = bytes[src + 2]
      rgb[dest++] = bytes[src + 1]
      rgb[dest++] = bytes[src]
    }
  }
  const sharp = (await import('sharp')).default
  return sharp(rgb, { raw: { width, height, channels: 3 } })
}

async function tiff(bytes: Buffer, signal: AbortSignal) {
  ensure(['49492a00', '4d4d002a'].includes(bytes.subarray(0, 4).toString('hex')), invalid)
  const sharp = (await import('sharp')).default
  const image = sharp(bytes, {
    limitInputPixels: maxPixels,
    sequentialRead: true,
    failOn: 'warning',
  }).timeout({ seconds: 30 })
  const info = await image.metadata()
  signal.throwIfAborted()
  ensure(info.format === 'tiff', invalid)
  ensure((info.pages ?? 1) === 1, '仅支持单页 TIFF，请将多页扫描件导出为 PDF 后重试')
  dimensions(info.width, info.height)
  return image.rotate()
}

function preview(decode: (bytes: Buffer, signal: AbortSignal) => Promise<Sharp>) {
  return async (bytes: Buffer, signal: AbortSignal) => {
    signal.throwIfAborted()
    try {
      const image = await decode(bytes, signal)
      const png = await image
        .timeout({ seconds: 30 })
        .resize(2100, 2100, { fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer()
      signal.throwIfAborted()
      return png
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SyncFailure) throw error
      throw new SyncFailure(invalid)
    }
  }
}

export default [
  { label: 'TIFF', extensions: ['tif', 'tiff'], kind: 'image', version: 1, preview: preview(tiff) },
  { label: 'BMP', extensions: ['bmp'], kind: 'image', version: 1, preview: preview(bitmap) },
] satisfies Parser[]
