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
$buffer = New-Object System.IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($buffer)
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$writer = [Windows.Storage.Streams.DataWriter]::new($stream.GetOutputStreamAt(0))
$writer.WriteBytes($buffer.ToArray())
$null = Wait-RecognitionOperation ($writer.StoreAsync()) ([uint32])
$stream.Seek(0)
$decoder = Wait-RecognitionOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Wait-RecognitionOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Wait-RecognitionOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
foreach ($line in $result.Lines) { [Console]::WriteLine($line.Text) }
`

async function invoke(program: string, signal: AbortSignal, input?: Buffer) {
  const root = process.env.SystemRoot || 'C:\\Windows'
  return execute(
    join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', program],
    {
      signal,
      env: { SystemRoot: root, windir: root, TEMP: process.env.TEMP || join(root, 'Temp') },
      cwd: root,
      label: 'Windows 本地文字识别',
      timeout: input ? 60000 : 15000,
      maxBytes: input ? 2 * 1024 * 1024 : 8192,
      input,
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

export async function windowsOcr(input: Buffer, signal: AbortSignal) {
  try {
    return (await invoke(recognize, signal, input)).toString('utf8').trim()
  } catch {
    signal.throwIfAborted()
    throw new SyncFailure('Windows 文字识别失败，请检查是否安装了对应的 OCR 语言包，或选择支持图片的模型')
  }
}
