// accounting-app（kohaku-ai-lab/accounting-app）の app/lib/accounting/journal.ts をそのまま写したもの。直すときは両方そろえる。
// 2本目（会計連携）の中心：Shopify ペイメントの入金1回分を、銀行の入金と1対1で消し込める仕訳にする。
// API（freee・マネーフォワード）に依存しない純粋な計算だけをここに置く。

export type SalesRate = 10 | 8 | 0; // 0 = 非課税・対象外（ギフトカード販売など）

/** 入金に含まれる取引1件（金額は税込・円の整数） */
export type PayoutTransaction =
  | { type: "charge"; order: string; byRate: Partial<Record<SalesRate, number>>; fee: number }
  | { type: "refund"; order: string; byRate: Partial<Record<SalesRate, number>>; fee: number } // fee は返ってくる手数料（あれば正の数）
  | { type: "adjustment"; memo: string; amount: number }; // チャージバックなど。入金を増やすなら正

export type Payout = { id: string; date: string; amount: number; transactions: PayoutTransaction[] };

export type Account = "売掛金" | "売上高" | "支払手数料" | "普通預金" | "雑損失" | "雑収入" | "現金" | "前受金";
export type TaxCategory = "課税売上10%" | "課税売上8%（軽）" | "対象外" | "課税仕入10%";

export type JournalLine = {
  debit: Account;
  credit: Account;
  amount: number;
  debitTax: TaxCategory;
  creditTax: TaxCategory;
  memo: string;
  /** 補助科目（売掛金を決済方法ごとに分けるときなど） */
  debitSub?: string;
  creditSub?: string;
};

export type JournalOptions = {
  /** 決済手数料の税区分。Shopify ペイメントの手数料の扱いは税理士に確認する前提で、初期値は対象外 */
  feeTax?: TaxCategory;
  /** 売掛金の補助科目などに使う名前 */
  receivableLabel?: string;
};

const SALES_TAX: Record<SalesRate, TaxCategory> = { 10: "課税売上10%", 8: "課税売上8%（軽）", 0: "対象外" };
const RATES: SalesRate[] = [10, 8, 0];

export class PayoutMismatchError extends Error {
  readonly expected: number;
  readonly actual: number;
  constructor(expected: number, actual: number) {
    super(`入金額が合いません（取引から計算 ${expected}円、実際の入金 ${actual}円）`);
    this.expected = expected;
    this.actual = actual;
  }
}

const int = (n: number, what: string) => {
  if (!Number.isInteger(n)) throw new Error(`${what}が整数の円ではありません: ${n}`);
  return n;
};

/**
 * 入金1回分の仕訳を作る（税込経理）。
 * 売上と返金は税率ごとにまとめ、最後に「普通預金 / 売掛金」で入金額と一致させる。
 * 取引の合計と入金額がずれていたら仕訳を作らず PayoutMismatchError を投げる（二重計上や取りこぼしを防ぐ）。
 */
export function journalFromPayout(p: Payout, opt: JournalOptions = {}): JournalLine[] {
  const feeTax = opt.feeTax ?? "対象外";
  const tag = `Shopify入金 ${p.id}`;
  const sales: Record<SalesRate, number> = { 10: 0, 8: 0, 0: 0 };
  const refunds: Record<SalesRate, number> = { 10: 0, 8: 0, 0: 0 };
  let fees = 0;
  let adjust = 0;

  for (const t of p.transactions) {
    if (t.type === "adjustment") {
      adjust += int(t.amount, "調整額");
      continue;
    }
    const bucket = t.type === "charge" ? sales : refunds;
    for (const r of RATES) bucket[r] += int(t.byRate[r] ?? 0, `${t.order} の金額`);
    fees += t.type === "charge" ? int(t.fee, "手数料") : -int(t.fee, "返金された手数料");
  }

  const expected = RATES.reduce<number>((s, r) => s + sales[r] - refunds[r], 0) - fees + adjust;
  if (expected !== int(p.amount, "入金額")) throw new PayoutMismatchError(expected, p.amount);

  const lines: JournalLine[] = [];
  const push = (debit: Account, credit: Account, amount: number, debitTax: TaxCategory, creditTax: TaxCategory, memo: string) => {
    if (amount > 0) lines.push({ debit, credit, amount, debitTax, creditTax, memo: `${memo}（${tag}）` });
  };
  for (const r of RATES) push("売掛金", "売上高", sales[r], "対象外", SALES_TAX[r], `売上 ${r ? r + "%" : "対象外"}`);
  for (const r of RATES) push("売上高", "売掛金", refunds[r], SALES_TAX[r], "対象外", `返金 ${r ? r + "%" : "対象外"}`);
  if (fees > 0) push("支払手数料", "売掛金", fees, feeTax, "対象外", "決済手数料");
  if (fees < 0) push("売掛金", "支払手数料", -fees, "対象外", feeTax, "決済手数料の戻り");
  if (adjust > 0) push("売掛金", "雑収入", adjust, "対象外", "対象外", "調整");
  if (adjust < 0) push("雑損失", "売掛金", -adjust, "対象外", "対象外", "調整");
  if (p.amount > 0) push("普通預金", "売掛金", p.amount, "対象外", "対象外", "入金");
  if (p.amount < 0) push("売掛金", "普通預金", -p.amount, "対象外", "対象外", "引き落とし");
  return lines;
}

/** 売掛金が入金ごとに0になるか（テストと画面の確認用） */
export function receivableBalance(lines: JournalLine[]): number {
  return lines.reduce((s, l) => s + (l.debit === "売掛金" ? l.amount : 0) - (l.credit === "売掛金" ? l.amount : 0), 0);
}

const YAYOI_TAX: Record<TaxCategory, string> = {
  "課税売上10%": "課税売上込10%",
  "課税売上8%（軽）": "課税売上込軽減8%",
  対象外: "対象外",
  "課税仕入10%": "課対仕入込10%",
};

export const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * 弥生会計の仕訳インポート形式（25列）の行を作る。文字コード（Shift_JIS）への変換は呼び出し側で行う。
 * 日付は YYYY/MM/DD。1行で完結する仕訳なので識別フラグは 2000。
 */
export function toYayoiCsv(date: string, lines: JournalLine[]): string {
  const d = date.replace(/-/g, "/");
  return lines
    .map((l) =>
      [
        2000, "", "", d,
        l.debit, l.debitSub ?? "", "", YAYOI_TAX[l.debitTax], l.amount, "",
        l.credit, l.creditSub ?? "", "", YAYOI_TAX[l.creditTax], l.amount, "",
        l.memo, "", "", 0, "", "", 0, "", "no",
      ]
        .map(csvCell)
        .join(","),
    )
    .join("\r\n");
}
