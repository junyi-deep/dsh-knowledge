import { join } from 'node:path'
import { execute, SyncFailure } from './process.ts'

// Windows PowerShell 5.1 ships with the WinRT bridge. The program text is
// constant. Only an already decoded, re-encoded page travels on stdin.
const setup = String.raw`
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
$available = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
`
const languages =
  setup +
  String.raw`
foreach ($language in $available) { [Console]::WriteLine($language.LanguageTag) }
`
const recognize =
  setup +
  String.raw`
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1
function Wait-RecognitionOperation($operation, [Type] $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}
$language = $available | Where-Object { $_.LanguageTag -like 'zh-Hans*' -or $_.LanguageTag -like 'zh-CN*' } | Select-Object -First 1
if (-not $language) { $language = $available | Select-Object -First 1 }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
while ($null -ne ($line = [Console]::ReadLine())) {
  if (!$line.Length) { break }
  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  $writer = [Windows.Storage.Streams.DataWriter]::new($stream.GetOutputStreamAt(0))
  $bitmap = $null
  try {
    $writer.WriteBytes([Convert]::FromBase64String($line))
    $null = Wait-RecognitionOperation ($writer.StoreAsync()) ([uint32])
    $stream.Seek(0)
    $decoder = Wait-RecognitionOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-RecognitionOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-RecognitionOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $text = ($result.Lines | ForEach-Object { $_.Text }) -join [char]10
    [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$text)))
    [Console]::Out.Flush()
  } finally {
    if ($bitmap) { $bitmap.Dispose() }
    $writer.Dispose()
    $stream.Dispose()
  }
}
`

async function invoke(
  program: string,
  signal: AbortSignal,
  exchange?: Parameters<typeof execute>[2]['exchange'],
  pages = 0,
) {
  const root = process.env.SystemRoot || 'C:\\Windows'
  return execute(
    join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', program],
    {
      signal,
      env: { SystemRoot: root, windir: root, TEMP: process.env.TEMP || join(root, 'Temp') },
      cwd: root,
      label: 'Windows 本地文字识别',
      timeout: exchange ? 60000 + pages * 15000 : 15000,
      maxBytes: 8192,
      exchange,
    },
  )
}

export async function windowsOcrLanguages(signal: AbortSignal) {
  const output = await invoke(languages, signal)
  return output
    .toString('utf8')
    .split(/\s+/)
    .filter((v) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(v))
}

// Keep only one page in flight. A blank request closes the process, while
// a blank response is a valid page without text. Base64 preserves line breaks.
export async function windowsOcr(
  pages: number[],
  raster: (page: number) => Promise<string>,
  signal: AbortSignal,
  onPage?: (page: number, text: string) => void,
) {
  const output: string[] = []
  await invoke(
    recognize,
    signal,
    async (stream, send) => {
      const next = async () => {
        signal.throwIfAborted()
        send((output.length === pages.length ? '' : await raster(pages[output.length])) + '\n')
      }
      await next()
      let pending = ''
      for await (const chunk of stream) {
        pending += chunk.toString('ascii')
        if (pending.length > 3 * 1024 * 1024) throw new SyncFailure('单页识别结果过大')
        if (!pending.endsWith('\n')) continue
        const encoded = pending.trim()
        const bytes = Buffer.from(encoded, 'base64')
        if (output.length >= pages.length || bytes.toString('base64') !== encoded)
          throw new SyncFailure('识别结果无效')
        const text = bytes.toString('utf8').replaceAll('\0', ' ').trim()
        onPage?.(pages[output.length], text)
        output.push(text)
        pending = ''
        await next()
      }
    },
    pages.length,
  )
  if (output.length !== pages.length) throw new SyncFailure('Windows 文字识别结果不完整')
  return output
}
