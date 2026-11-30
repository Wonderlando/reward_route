// RFC 4180 CSV parser: quoted fields, escaped quotes (""), commas and newlines inside quotes, CRLF/LF/CR.
export const MAX_CSV_BYTES = 1_000_000;
export const MAX_CSV_ROWS = 5_000;

export type CsvResult = { ok: true; rows: string[][] } | { ok: false; error: string };

export function parseCsv(input: string): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  let i = 0;
  const pushRow = () => {
    row.push(field);
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
    field = "";
    fieldStarted = false;
  };
  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        const next = text[i];
        if (next !== undefined && next !== "," && next !== "\n" && next !== "\r") {
          return { ok: false, error: `Unexpected character after a closing quote on row ${rows.length + 1}.` };
        }
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && !fieldStarted && field === "") {
      inQuotes = true;
      fieldStarted = true;
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      fieldStarted = false;
      i++;
      continue;
    }
    if (c === "\r" || c === "\n") {
      pushRow();
      if (c === "\r" && text[i + 1] === "\n") i++;
      i++;
      if (rows.length > MAX_CSV_ROWS + 1) return { ok: false, error: `File has more than ${MAX_CSV_ROWS} rows.` };
      continue;
    }
    field += c;
    fieldStarted = true;
    i++;
  }
  if (inQuotes) return { ok: false, error: "The file ends inside a quoted field (unterminated quote)." };
  if (field !== "" || row.length > 0) pushRow();
  if (rows.length > MAX_CSV_ROWS + 1) return { ok: false, error: `File has more than ${MAX_CSV_ROWS} rows.` };
  return { ok: true, rows };
}
