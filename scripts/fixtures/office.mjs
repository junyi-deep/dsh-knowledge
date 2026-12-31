// Synthetic public file formats. No Office installation or network access.
import { CFB, utils, write } from '@e965/xlsx'
export function workbook(bookType) {
  const book = utils.book_new()
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet([
      ['工艺', '校验'],
      ['二号泵', bookType === 'xls' ? '铂金机组' : '青铜机组'],
    ]),
    '设备',
  )
  return write(book, { type: 'buffer', bookType })
}
function archive(files, fileType) {
  const cfb = CFB.utils.cfb_new()
  for (const [path, data] of Object.entries(files)) CFB.utils.cfb_add(cfb, path, Buffer.from(data))
  return CFB.write(cfb, { type: 'buffer', fileType })
}
export function slides() {
  const slide = (term) =>
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>' +
    term +
    '</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
  return archive(
    {
      'ppt/presentation.xml':
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        [1, 2]
          .map(
            (n) =>
              '<Relationship Id="r' +
              n +
              '" Target="slides/slide' +
              n +
              '.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"/>',
          )
          .join('') +
        '</Relationships>',
      'ppt/slides/slide1.xml': slide('青瓦排水'),
      'ppt/slides/slide2.xml': slide('整体布局'),
    },
    'zip',
  )
}
export function legacySlides() {
  const ints = (...ns) => {
    const b = Buffer.alloc(ns.length * 4)
    ns.forEach((n, i) => b.writeUInt32LE(n, i * 4))
    return b
  }
  const record = (type, data, flags = 0) => Buffer.concat([ints(type * 65536 + flags, data.length), data])
  const container = (type, ...records) => record(type, Buffer.concat(records), 15)
  const doc = container(
    1000,
    record(1001, ints(7200, 5400, 5400, 7200, 0, 0, 0, 0, 1, 0)),
    container(
      4080,
      record(1011, ints(2, 0, 1, 256, 0)),
      record(3999, ints(0)),
      record(4000, Buffer.from('旧版水闸', 'utf16le')),
    ),
  )
  const slide = container(1006, record(1007, Buffer.alloc(24)))
  const directory = record(6002, ints(2 * 1048576 + 1, 0, doc.length))
  const edit = record(4085, ints(0, 0, 0, doc.length + slide.length, 1, 3, 0))
  return archive(
    {
      'Current User': record(4086, ints(20, 0xe391c05f, doc.length + slide.length + directory.length, 0, 0)),
      'PowerPoint Document': Buffer.concat([doc, slide, directory, edit]),
    },
    'cfb',
  )
}
