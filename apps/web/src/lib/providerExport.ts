export interface ExportRow {
  phone: string;
  status: string;
}

/** Splits one CSV line, honouring quotes. */
function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/**
 * Reads the provider's SMS history export (CSV). Finds the phone and status
 * columns by their headings; the file never leaves the browser except as
 * those two columns.
 */
export function parseProviderExport(text: string): { rows: ExportRow[]; phoneCol: string | null; statusCol: string | null } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return { rows: [], phoneCol: null, statusCol: null };
  const sep = [',', ';', '\t'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const head = splitLine(lines[0], sep).map((h) => h.toLowerCase());
  const pi = head.findIndex((h) => /recipient|phone|number|msisdn|mobile|destination|^to$/.test(h));
  const si = head.findIndex((h) => /status|state|delivery/.test(h));
  if (pi < 0 || si < 0) return { rows: [], phoneCol: pi >= 0 ? head[pi] : null, statusCol: si >= 0 ? head[si] : null };
  const rows = lines.slice(1).map((l) => {
    const cells = splitLine(l, sep);
    return { phone: cells[pi] ?? '', status: cells[si] ?? '' };
  });
  return { rows, phoneCol: head[pi], statusCol: head[si] };
}

