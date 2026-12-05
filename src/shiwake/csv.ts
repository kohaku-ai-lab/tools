// CSV の読み込み（RFC 4180：引用符・改行入りのセル・BOM・CRLF に対応）。
// Shopify の書き出しは UTF-8。Excel で開いて保存し直したものは Shift_JIS のことがあるので、読めなければ Shift_JIS で読み直す。

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

/** 見出し行を名前で引けるようにする。見出しの大文字小文字・前後の空白・綴りの揺れ（Canceled/Cancelled）を吸収する */
export function table(text: string): { header: string[]; get: (row: string[], name: string) => string; rows: string[][] } {
  const all = parseCsv(text);
  if (!all.length) throw new Error("CSV が空です");
  const norm = (s: string) => s.trim().toLowerCase().replace(/cancelled/g, "canceled").replace(/[\s_-]+/g, " ");
  const header = all[0];
  const index = new Map<string, number>();
  header.forEach((h, i) => {
    const k = norm(h);
    if (!index.has(k)) index.set(k, i);
  });
  const get = (row: string[], name: string) => {
    const i = index.get(norm(name));
    return i === undefined ? "" : (row[i] ?? "").trim();
  };
  return { header, get, rows: all.slice(1) };
}

/** バイト列を文字列にする。UTF-8 として壊れていれば Shift_JIS で読む */
export function decodeBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

/** "1,234.00" "¥1,234" "-500" → 円の整数 */
export function yen(s: string): number {
  const t = s.replace(/[¥,\s円]/g, "");
  if (t === "") return 0;
  const n = Number(t);
  if (Number.isNaN(n)) throw new Error(`金額が読めません: ${s}`);
  return Math.round(n);
}
