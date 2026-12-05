// accounting-app（kohaku-ai-lab/accounting-app）の app/lib/accounting/encoding.ts をそのまま写したもの。直すときは両方そろえる。
// CSV の文字コード。弥生・古い Excel は Shift_JIS（Windows の日本語）、マネーフォワード・freee は UTF-8 も読める。
// ブラウザにも Node にも Shift_JIS のエンコーダは無いので、標準の TextDecoder（WHATWG の Shift_JIS＝Windows-31J）から
// 逆引き表を作る。ライブラリを足さずに済み、サーバーでも画面でも同じ結果になる。

export type CsvEncoding = "shift_jis" | "utf-8";

let table: Map<string, number> | null = null;

function sjisTable(): Map<string, number> {
  if (table) return table;
  const dec = new TextDecoder("shift_jis", { fatal: false });
  const m = new Map<string, number>();
  const leads = [...Array.from({ length: 0x9f - 0x81 + 1 }, (_, i) => 0x81 + i), ...Array.from({ length: 0xfc - 0xe0 + 1 }, (_, i) => 0xe0 + i)];
  for (const lead of leads) {
    // 0xED・0xEE は NEC 選定 IBM 拡張文字。同じ字が 0xFA〜0xFC にもあり、WHATWG の符号化もそちらを使う
    if (lead === 0xed || lead === 0xee) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f) continue;
      const ch = dec.decode(Uint8Array.from([lead, trail]));
      if (ch.length !== 1 || ch === "�" || m.has(ch)) continue;
      m.set(ch, (lead << 8) | trail);
    }
  }
  // 半角カナ
  for (let b = 0xa1; b <= 0xdf; b++) m.set(dec.decode(Uint8Array.from([b])), b);
  table = m;
  return m;
}

/** Shift_JIS にできない文字は「?」にして、その文字を返す（画面で知らせる） */
export function encodeShiftJis(text: string): { bytes: Uint8Array; unmapped: string[] } {
  const t = sjisTable();
  const out: number[] = [];
  const unmapped = new Set<string>();
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) {
      out.push(c);
      continue;
    }
    const code = t.get(ch);
    if (code === undefined) {
      unmapped.add(ch);
      out.push(0x3f);
    } else if (code > 0xff) out.push(code >> 8, code & 0xff);
    else out.push(code);
  }
  return { bytes: Uint8Array.from(out), unmapped: [...unmapped] };
}

/** CSV をダウンロード用のバイト列にする。UTF-8 は Excel で文字化けしないよう BOM を付ける */
export function encodeCsv(csv: string, encoding: CsvEncoding): { bytes: Uint8Array; unmapped: string[] } {
  if (encoding === "shift_jis") return encodeShiftJis(csv);
  const body = new TextEncoder().encode(csv);
  const bytes = new Uint8Array(body.length + 3);
  bytes.set([0xef, 0xbb, 0xbf]);
  bytes.set(body, 3);
  return { bytes, unmapped: [] };
}
