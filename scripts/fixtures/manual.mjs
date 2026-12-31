// A small ITSF v3 archive with a single uncompressed directory block.
// Its HHC deliberately orders the two identically named chapters b before a.
export function manual(extra = {}) {
  const content = {
    '/a.htm': '<p>检查备用泵。</p><script>hiddenActiveCode</script>',
    '/b.htm': Buffer.concat([
      Buffer.from('<meta charset="gb2312"><p>'),
      Buffer.from('d6d0cec4cad4d1e9', 'hex'),
      Buffer.from('</p>'),
    ]),
    '/contents.hhc':
      '<html><body><ul>' +
      ['b', 'a']
        .map(
          (name) =>
            '<li><object type="text/sitemap"><param name="Name" value="操作"><param name="Local" value="' +
            name +
            '.htm"></object>',
        )
        .join('') +
      '</ul></body></html>',
    ...extra,
  }
  const header = Buffer.alloc(96 + 24 + 84 + 4096)
  header.write('ITSF')
  const words = (start, ...vals) => vals.forEach((n, i) => header.writeUInt32LE(n >>> 0, start + i * 4))
  words(4, 3, 96, 1, 0, 0x804)
  words(56, 96, 0, 24, 0, 120, 0, 84 + 4096, 0, header.length, 0)
  words(96, 0x1fe)
  header.write('ITSP', 120)
  words(124, 1, 84, 10, 4096, 2, 1, -1, 0, 0, -1, 1, 0x804)
  words(188, 84, -1, -1, -1)
  header.write('PMGL', 204)
  words(216, -1, -1)
  let at = 224,
    offset = 0
  function integer(n) {
    if (n >= 128) integer(n >> 7)
    header[at++] = n & 127
    if (n >= 128) header[at - 2] |= 128
  }
  const parts = [header]
  for (const [path, body] of Object.entries(content).sort()) {
    integer(path.length)
    at += header.write(path, at)
    const bytes = Buffer.from(body)
    integer(0)
    integer(offset)
    integer(bytes.length)
    offset += bytes.length
    parts.push(bytes)
  }
  words(208, header.length - at)
  words(104, header.length + offset)
  header.writeUInt16LE(parts.length - 1, header.length - 2)
  return Buffer.concat(parts)
}
