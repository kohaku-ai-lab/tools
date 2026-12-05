// accounting-app（kohaku-ai-lab/accounting-app）の app/lib/accounting/export.ts をそのまま写したもの。直すときは両方そろえる。
// 会計ソフトに取り込む CSV（最初の版は API ではなく CSV。店がプレビューしてから自分で取り込む）。
// 仕様の出典：
//   マネーフォワード クラウド会計「仕訳帳のインポート」 https://biz.moneyforward.com/support/account/guide/import-books/ib01.html
//   freee会計「他の会計ソフトから仕訳データを移行する」 https://support.freee.co.jp/hc/ja/articles/204847430
//   弥生会計の仕訳インポート形式は journal.ts の toYayoiCsv。
// どのソフトも取り込み時に勘定科目・補助科目・税区分の対応付け画面が出るので、名前が少し違っても取り込める。
// 文字コード（Shift_JIS か UTF-8 か）は呼び出し側で決める。

import { csvCell, toYayoiCsv, type JournalLine, type TaxCategory } from "./journal.ts";

export type Voucher = { no: number; date: string; lines: JournalLine[] };
export type Software = "yayoi" | "moneyforward" | "freee";

const slash = (date: string) => date.replace(/-/g, "/");

const MF_TAX: Record<TaxCategory, string> = {
  "課税売上10%": "課税売上 10%",
  "課税売上8%（軽）": "課税売上 (軽)8%",
  対象外: "対象外",
  "課税仕入10%": "課税仕入 10%",
};

const MF_HEADER = [
  "取引No", "取引日", "借方勘定科目", "借方補助科目", "借方部門", "借方取引先", "借方税区分", "借方インボイス", "借方金額(円)", "借方税額",
  "貸方勘定科目", "貸方補助科目", "貸方部門", "貸方取引先", "貸方税区分", "貸方インボイス", "貸方金額(円)", "貸方税額",
  "摘要", "仕訳メモ", "タグ", "MF仕訳タイプ", "決算整理仕訳", "作成日時", "作成者", "最終更新日時", "最終更新者",
];

/** マネーフォワード クラウド会計の仕訳帳インポート（27列・1行目は見出し）。同じ取引No・同じ日付の行は1つの仕訳になる */
export function toMoneyForwardCsv(vouchers: Voucher[], tag = "Shopify"): string {
  const rows = [MF_HEADER];
  for (const v of vouchers) {
    for (const l of v.lines) {
      rows.push([
        String(v.no), slash(v.date),
        l.debit, l.debitSub ?? "", "", "", MF_TAX[l.debitTax], "", String(l.amount), "",
        l.credit, l.creditSub ?? "", "", "", MF_TAX[l.creditTax], "", String(l.amount), "",
        l.memo, "", tag, "", "", "", "", "", "",
      ]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

const FREEE_TAX: Record<TaxCategory, string> = {
  "課税売上10%": "課税売上10%",
  "課税売上8%（軽）": "課税売上8%（軽）",
  対象外: "対象外",
  "課税仕入10%": "課対仕入10%",
};

const FREEE_SIDE = ["勘定科目", "科目コード", "補助科目", "取引先", "取引先コード", "部門", "品目", "メモタグ", "セグメント1", "セグメント2", "セグメント3", "金額", "税区分", "税額"];
const FREEE_HEADER = ["[表題行]", "日付", "伝票番号", "決算整理仕訳", ...FREEE_SIDE.map((c) => "借方" + c), ...FREEE_SIDE.map((c) => "貸方" + c), "摘要"];

/** 税込金額に含まれる消費税（切り捨て）。対象外は0 */
export function includedTax(amount: number, tax: TaxCategory): number {
  if (tax === "課税売上10%" || tax === "課税仕入10%") return Math.floor((amount * 10) / 110);
  if (tax === "課税売上8%（軽）") return Math.floor((amount * 8) / 108);
  return 0;
}

/**
 * freee会計の他社会計ソフト（仕訳）インポート。1行目は [表題行]、仕訳の行は先頭に [明細行]。
 * 同じ伝票番号の行は1つの仕訳になる。補助科目は取り込み時に「口座・品目・取引先」のどれにするか選べる。
 * freee は同じ日付・同じ伝票番号がすでにあると取り込めないので、伝票番号は呼び出し側で重ならないように振る。
 */
export function toFreeeCsv(vouchers: Voucher[]): string {
  const side = (account: string, sub: string | undefined, amount: number, tax: TaxCategory) => [
    account, "", sub ?? "", "", "", "", "", "", "", "", "", String(amount), FREEE_TAX[tax], String(includedTax(amount, tax)),
  ];
  const rows = [FREEE_HEADER];
  for (const v of vouchers) {
    for (const l of v.lines) {
      rows.push([
        "[明細行]", slash(v.date), String(v.no), "",
        ...side(l.debit, l.debitSub, l.amount, l.debitTax),
        ...side(l.credit, l.creditSub, l.amount, l.creditTax),
        l.memo,
      ]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

/** 3社まとめての入口。弥生は伝票ごとの日付で出す */
export function toCsv(software: Software, vouchers: Voucher[]): string {
  if (software === "moneyforward") return toMoneyForwardCsv(vouchers);
  if (software === "freee") return toFreeeCsv(vouchers);
  return vouchers.map((v) => toYayoiCsv(v.date, v.lines)).filter(Boolean).join("\r\n");
}
