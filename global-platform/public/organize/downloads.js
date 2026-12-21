// Small store-only ZIP writer. The archive is assembled in the organizer's
// browser so private attachments never pass through an export service.
const encoder = new TextEncoder()
const bytes = data => typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data)
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1
  return i
})

function crc32(data) {
  let crc = -1
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
  return (crc ^ -1) >>> 0
}

function fields(...values) {
  const result = new Uint8Array(values.reduce((length, field) => length + (Array.isArray(field) ? 4 : 2), 0))
  const view = new DataView(result.buffer)
  let i = 0
  for (const field of values) {
    if (Array.isArray(field)) {
      view.setUint32(i, field[0], true)
      i += 4
    } else {
      view.setUint16(i, field, true)
      i += 2
    }
  }
  return result
}

export function zipBlob(files) {
  if (!files.length || files.length >= 65535) throw new Error('Choose between 1 and 65,534 files.')
  const local = [], central = [], used = new Set()
  let offset = 0, size = 0
  for (const file of files) {
    const clean = file.name.normalize('NFKC').replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(-180) || 'file'
    let name = clean
    for (let i = 2; used.has(name.toLowerCase()); i++) name = i + '-' + clean
    used.add(name.toLowerCase())
    const data = bytes(file.data)
    const path = bytes(name)
    const common = [20, 0x0800, 0, 0, 33, [crc32(data)], [data.length], [data.length], path.length, 0]
    const header = fields([0x04034b50], ...common)
    const index = fields([0x02014b50], 20, ...common, 0, 0, 0, [0], [offset])
    local.push(header, path, data)
    central.push(index, path)
    offset += header.length + path.length + data.length
    size += index.length + path.length
    if (offset + size > 0xffffffff) throw new Error('Choose a smaller set of files.')
  }
  const end = fields([0x06054b50], 0, 0, files.length, files.length, [size], [offset], 0)
  return new Blob([...local, ...central, end], { type: 'application/zip' })
}

export function download(name, data, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export function downloadZip(name, files) {
  download(name, zipBlob(files))
}

export function csv(rows) {
  return '\ufeff' + rows.map(row => row.map(value => {
    const raw = String(value ?? '').replace(/[\t\r\n]/g, ' ')
    return '"' + (/^\s*[=+@\-＝＋＠－]/u.test(raw) ? "'" : '') + raw.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n')
}
