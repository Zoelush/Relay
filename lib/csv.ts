/**
 * CSV (RFC 4180), read once for outbound's lists (phase 13 O4b; docs/OUTBOUND_STEP5.md): fields
 * separated by commas, or by semicolons or tabs when the header row has those and no comma (as
 * spreadsheets in some languages save them); quoted fields with `""` for a quote, holding commas
 * and line breaks; CRLF, LF or CR line ends; a byte-order mark ignored; blank lines skipped.
 * A quote left open is an error rather than a guess.
 */
export class CsvError extends Error {}

export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const firstLine = text.slice(0, text.search(/\r|\n|$/));
  const sep = firstLine.includes(",") ? "," : firstLine.includes(";") ? ";" : firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  let line = 1;
  let opened = 1;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.length > 1 || row[0].trim() !== "") rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      if (ch === "\n") line++;
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      opened = line;
      i++;
    } else if (ch === sep) {
      row.push(field);
      field = "";
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endRow();
      line++;
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (quoted) throw new CsvError(`A quoted field from line ${opened} never ends: check its quotes.`);
  if (field !== "" || row.length) endRow();
  return rows;
}

/** A header's name as a key: lower case, spaces and hyphens as underscores ("User ID" is `user_id`). */
export const headerKey = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, "_");

/** One field as a CSV cell: quoted when it holds a separator, a quote or a line break. */
export const csvCell = (v: string) => (/[",;\t\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Words someone else wrote, for a cell: a spreadsheet would run one starting with `=`, `+`, `-` or `@` as a formula. Numbers stay. */
export const csvText = (v: string) => (/^[\s]*[=+\-@]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? "'" + v : v);
