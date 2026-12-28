// Turns the findings into a CSV or a real Excel file, in the browser and without a library.
const HEAD = ["First seen", "Last seen", "Times seen", "Where", "Found by", "Topic", "Violation", "Severity", "Risk (of 25)", "What was seen", "Fix", "Marked"];
const WIDTHS = [17, 17, 11, 28, 14, 24, 34, 11, 12, 48, 48, 12];
const MARKED = { right: "Right", wrong: "False alarm", missed: "Missed by the tool" };

export const table = (rows) => [HEAD, ...rows.map((r) => [new Date(r.first), new Date(r.last), r.seen, r.source, r.kind, r.topic, r.title,
  r.severity, r.risk ?? "", r.evidence, r.action, MARKED[r.verdict] ?? ""])];

const pad = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const cell = (v) => {
  let s = v instanceof Date ? stamp(v) : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // model text must not run as a spreadsheet formula
  return `"${s.replaceAll('"', '""')}"`;
};
export const toCsv = (cells) => cells.map((r) => r.map(cell).join(",")).join("\r\n");

const xml = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "").replace(/[<>&"]/g, (c) => `&#${c.charCodeAt()};`);
const column = (i) => String.fromCharCode(65 + i); // shortcut: 26 columns, use two letters beyond Z
/** An .xlsx is a zip of small XML files. Text goes in as text, so nothing can run as a formula. */
export function toXlsx(cells) {
  const last = `${column(cells[0].length - 1)}${cells.length}`;
  const rows = cells.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
    const at = `r="${column(x)}${y + 1}"`;
    if (v instanceof Date) return `<c ${at} s="2"><v>${(v - v.getTimezoneOffset() * 60000) / 86400000 + 25569}</v></c>`;
    if (typeof v === "number") return `<c ${at}><v>${v}</v></c>`;
    return `<c ${at} t="inlineStr" s="${y ? 3 : 1}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  }).join("")}</row>`).join("");
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pack = "http://schemas.openxmlformats.org/package/2006", type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zip({
    "[Content_Types].xml": `<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${pack}/relationships"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Findings" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pack}/relationships"><Relationship Id="r1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="${office}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf><xf applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`,
  });
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (bytes) => { let c = ~0; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = new TextEncoder().encode(path), data = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${content}`);
    // Not compressed. Date fixed at 1 January 1980, the earliest a zip allows.
    const info = (view, o) => { view.setUint16(o, 20, true); view.setUint16(o + 2, 0x800, true); view.setUint16(o + 8, 0x21, true); view.setUint32(o + 10, crc32(data), true);
      view.setUint32(o + 14, data.length, true); view.setUint32(o + 18, data.length, true); view.setUint16(o + 22, name.length, true); };
    const local = new DataView(new ArrayBuffer(30)), central = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true); info(local, 4);
    central.setUint32(0, 0x02014b50, true); central.setUint16(4, 20, true); info(central, 6); central.setUint32(42, at, true);
    parts.push(local, name, data); index.push(central, name);
    at += 30 + name.length + data.length;
  }
  const size = index.reduce((n, b) => n + b.byteLength, 0), end = new DataView(new ArrayBuffer(22)), count = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...index, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
