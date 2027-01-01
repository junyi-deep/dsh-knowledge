// Release inputs and installed digests are pinned together. Never trust a
// digest supplied by the download server, PATH or a writable install marker.
export const xerjRelease = '1.0.0-rc.107'
export const graphRelease = '1.6.0'
export const modelRevision = '1110a243fdf4706b3f48f1d95db1a4f5529b4d41'
export const distribution = 'components-v2'
export const platform = process.platform + '-' + process.arch
// v1's GNU binaries require atan2f@GLIBC_2.43. Keep a verified, already
// installed v1 engine usable on compatible machines. No new download or
// external installation may substitute one of these for a v2 archive.
const previousLinux: Record<string, { name: string; installed: string; digest: string }> = {
  'linux-arm64': {
    name: 'xerj-1.0.0-rc.107-aarch64-unknown-linux-gnu.tar.gz',
    installed: 'f58303c4ae61a2e30a54c964b2d88474a92c65959acaeda22c94e41c8850c19e',
    digest: '12792b857c79d2bc5aba6440c3b6f2c67f0b897c85d44fa84952c68cfb417947',
  },
  'linux-x64': {
    name: 'xerj-1.0.0-rc.107-x86_64-unknown-linux-gnu.tar.gz',
    installed: 'f575eb95a8527ddf059757c2f30f2a54d6ce7daabe1b160f70ad666ee37d0d92',
    digest: 'c3fe98c59d105f79fbc31a1ffde6d19b22bde8bb9d51b556bb0bcc8d18b8d1b7',
  },
}
export const previousEngine = previousLinux[platform]
const targets: Record<string, { xerj: [string, string, number, string]; graph: [string, number, string] }> = {
  'darwin-arm64': {
    xerj: [
      'aarch64-apple-darwin.tar.gz',
      '2ef85fe123f7d48d7bd64860081ede081623d01e41ac35c64b8ce341968c5d89',
      35315916,
      '1857b4e79ec220bc193f3a754ca4b51cbed127a1b94196066c30bebe0ded89cf',
    ],
    graph: [
      '1c73033512d55f67be04717e81532e8beaf7be6fb8531f51a179fa23064ad480',
      56818676,
      '173a59e1fbd6b4e519deccc16b8c59b5ee849264057d50583fd6eb5990bb4b84',
    ],
  },
  'darwin-x64': {
    xerj: [
      'x86_64-apple-darwin.tar.gz',
      'abb7677f9083213934926c8b9be907e017117de95ab8acf21462de67f4654ac9',
      37958863,
      '98200eeb900ec0561e2317e74a330e0924f30cb79584f843926428c4ec9c29ec',
    ],
    graph: [
      'cb86a2b62ee676b62a56bf8423600e7d867e752e57f323cdc98c0f6236efd908',
      57914548,
      '03f92c68d64bf7c1d6941bd2f594ab5d3f226c8a5724b5af0e33a90404285fde',
    ],
  },
  'win32-x64': {
    xerj: [
      'x86_64-pc-windows-msvc.zip',
      '77e55cba140c2c9d94d98b27ae2f9d5880f16850c92e2bec7d124049c0edd627',
      37024829,
      '59fa4ad765a7775e1ad7c782de3f76ee4f8764272702447b6c4b1a8532603cba',
    ],
    graph: [
      'cd76c3c3391f2d40abef12b142151950b6d77abc2d8429e648f89eaa90f5b68a',
      52593717,
      'f23a3c87dcc7e60a82b3c2f636f75b9fd247c20ca6ba585edbe0645c01389b92',
    ],
  },
  'win32-arm64': {
    xerj: [
      'aarch64-pc-windows-msvc.zip',
      'c1982e3885e58991dafca5993c6e5eac123ee4c68091257258f35ca2c62e3e3f',
      34128406,
      'f00988e3214f26d3bc2f0cdcc52c6082d2c64c7b2db1e88cc501d9f526aba7e5',
    ],
    graph: [
      '3ca980010bd718a6b5e75be1145806ae6491afb1a59a2cec6cee4bf5c39f1b3a',
      48590687,
      '2ec8514bd742d626b6e63b751e912e96e0faf714140fec04a0617ea9d54f1dc7',
    ],
  },
  'linux-arm64': {
    xerj: [
      'aarch64-unknown-linux-musl.tar.gz',
      'fef722bb02a0b7a847a1ff60500a122080cc184e6855294bc7a32845f0f3bcb7',
      36556172,
      '71426300e75e15ff9bf700cb747a03325b4fa6ad15c8a0c871c3e5ac03bed8c4',
    ],
    graph: [
      '6dc935a7b8f1a61e688a578b98ea34680eb2e36d7b91db079d64f4011f1a668f',
      61524387,
      '42b2cab11954e205d49e26fc918cfeec430f5bfc440a6a4be0b4232ba34688a4',
    ],
  },
  'linux-x64': {
    xerj: [
      'x86_64-unknown-linux-musl.tar.gz',
      '9db2b69303c52b6a08475633fefa42b286f311280fd3a45c0e7aef91dd840c02',
      39945071,
      'a70c68625f774b4cb52f0237b2c5f05b08fa9c9b72e15f31cc80639155d12bc9',
    ],
    graph: [
      'de3391f79ed42622d937e6cd5b7642a7ea8bb7d1473607e80b879ba73ef216b0',
      61943882,
      '267fc6cd7984fd999335f8335879c14958d4df4293a78d2d06f1f4afbc6ff609',
    ],
  },
}
export const platforms = Object.keys(targets)
export const models: Record<string, string> = {
  'config.json': '953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41',
  'tokenizer.json': 'be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037',
  'model.safetensors': '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db',
}

export type Asset = { name: string; bytes: number; digest: string; upstream: string; installed?: string }
export function manifest(key = platform) {
  const target = targets[key]
  if (!target) return
  const [suffix, engineDigest, engineSize, engineHash] = target.xerj
  const [graphDigest, graphSize, graphHash] = target.graph
  const engine = 'xerj-' + xerjRelease + '-' + suffix
  const graph = 'codegraph-' + key + (key.startsWith('win32-') ? '.zip' : '.tar.gz')
  const sizes: Record<string, number> = {
    'config.json': 612,
    'tokenizer.json': 466247,
    'model.safetensors': 90868376,
  }
  return {
    engine: {
      name: engine,
      digest: engineDigest,
      bytes: engineSize,
      installed: engineHash,
      upstream: 'https://github.com/xerj-org/xerj/releases/download/v' + xerjRelease + '/' + engine,
    },
    graph: {
      name: graph,
      digest: graphDigest,
      bytes: graphSize,
      installed: graphHash,
      upstream: 'https://github.com/colbymchenry/codegraph/releases/download/v' + graphRelease + '/' + graph,
    },
    model: Object.entries(models).map(([name, digest]) => ({
      name,
      digest,
      bytes: sizes[name],
      upstream:
        'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/' + modelRevision + '/' + name,
    })),
  }
}
export const assets = manifest()
