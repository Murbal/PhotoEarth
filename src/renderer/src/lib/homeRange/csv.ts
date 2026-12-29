/** Fields of one CSV record (RFC 4180 quoting). */
export function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(',')
  const out: string[] = []
  let i = 0
  while (i <= line.length) {
    if (line[i] === '"') {
      let field = ''
      i++
      for (;;) {
        const quote = line.indexOf('"', i)
        if (quote < 0) {
          field += line.slice(i)
          i = line.length
          break
        }
        field += line.slice(i, quote)
        i = quote + 1
        if (line[i] !== '"') break
        field += '"'
        i++
      }
      out.push(field)
      // Past the comma (and anything malformed before it).
      const comma = line.indexOf(',', i)
      i = comma < 0 ? line.length + 1 : comma + 1
    } else {
      const comma = line.indexOf(',', i)
      const end = comma < 0 ? line.length : comma
      out.push(line.slice(i, end))
      i = end + 1
    }
  }
  return out
}

/** Whether a line ends inside a quoted field, so the record goes on in the next one. */
function openQuote(line: string): boolean {
  let open = false
  for (let i = line.indexOf('"'); i >= 0; i = line.indexOf('"', i + 1)) open = !open
  return open
}

/** Reads a field of the current record by column name; '' when the file doesn't have the column. */
export type Column = (record: string[]) => string

/**
 * Streams a CSV file: `header` picks the columns, and what it returns is called with each record.
 */
export async function readCsv(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  header: (column: (name: string) => Column) => (record: string[]) => void
): Promise<void> {
  let onRecord: ((record: string[]) => void) | null = null
  let pending = ''
  const line = (text: string) => {
    if (text.endsWith('\r')) text = text.slice(0, -1)
    if (pending) text = `${pending}\n${text}`
    if (text.includes('"') && openQuote(text)) {
      pending = text
      return
    }
    pending = ''
    if (text.trim() === '') return
    const record = splitCsv(text)
    if (onRecord) return onRecord(record)
    const names = record.map((n) => n.trim())
    onRecord = header((name) => {
      const at = names.indexOf(name)
      return at < 0 ? () => '' : (r) => r[at]?.trim() ?? ''
    })
  }
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const text = rest + value
    let from = 0
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', from)) {
      line(text.slice(from, end))
      from = end + 1
    }
    rest = text.slice(from)
  }
  if (rest) line(rest)
}
