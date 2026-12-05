// Shopify ペイメントの入金の取引 CSV（「入金」→「取引を表示」→「エクスポート」→「日付別のアイテム」）から、入金ごとの仕訳を作る。
// 列：Transaction Date, Type, Order, …, Payout Status, Payout Date, Payout ID, …, Amount, Fee, Net, …, Currency
// https://help.shopify.com/en/manual/payments/shopify-payments/getting-paid-with-shopify-payments/view-payouts/view-details
//
// 入金1回ごとに「普通預金 / 売掛金（Shopifyペイメント）」と「支払手数料 / 売掛金（Shopifyペイメント）」を作る。
// 口座に入った額は Net の合計、手数料は Amount − Net の合計。まだ入金されていない（paid 以外）取引は入れない。

import { depositName, GATEWAY_LABEL, type Deposit } from "./lib/receivables.ts";
import type { JournalLine, TaxCategory } from "./lib/journal.ts";
import { table, yen } from "./csv.ts";

export type PayoutsResult = { deposits: Deposit[]; notes: string[] };

export function readPayouts(text: string): PayoutsResult {
  const t = table(text);
  if (!t.header.some((h) => /payout id/i.test(h)) || !t.header.some((h) => /^\s*net\s*$/i.test(h)))
    throw new Error("Shopify ペイメントの入金の取引 CSV ではないようです（Payout ID・Net の列がありません）");
  const by = new Map<string, Deposit>();
  let unpaid = 0, foreign = 0;
  for (const row of t.rows) {
    const id = t.get(row, "Payout ID");
    const status = t.get(row, "Payout Status").toLowerCase();
    if (!id || (status && status !== "paid")) {
      unpaid++;
      continue;
    }
    const currency = t.get(row, "Currency");
    if (currency && currency.toUpperCase() !== "JPY") {
      foreign++;
      continue;
    }
    const date = t.get(row, "Payout Date").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`入金日が読めません: ${t.get(row, "Payout Date")}`);
    const d = by.get(id) ?? { id, date, gateway: "shopify_payments" as const, amount: 0, fee: 0 };
    // Fee の符号は書き出し方で揺れるので、手数料は Amount − Net で求める
    const net = yen(t.get(row, "Net"));
    d.amount += net;
    d.fee += yen(t.get(row, "Amount")) - net;
    by.set(id, d);
  }
  const notes: string[] = [];
  if (unpaid) notes.push(`まだ口座に入金されていない取引 ${unpaid} 件は入れていません。`);
  if (foreign) notes.push(`円以外の取引 ${foreign} 件は入れていません。`);
  return { deposits: [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)), notes };
}

export function depositLines(d: Deposit, feeTax: TaxCategory = "対象外"): JournalLine[] {
  const sub = GATEWAY_LABEL[d.gateway];
  const lines: JournalLine[] = [];
  if (d.amount > 0)
    lines.push({ debit: "普通預金", credit: "売掛金", creditSub: sub, amount: d.amount, debitTax: "対象外", creditTax: "対象外", memo: `${sub} 入金 ${depositName(d)}` });
  if (d.amount < 0)
    lines.push({ debit: "売掛金", debitSub: sub, credit: "普通預金", amount: -d.amount, debitTax: "対象外", creditTax: "対象外", memo: `${sub} 引き落とし ${depositName(d)}` });
  if (d.fee > 0)
    lines.push({ debit: "支払手数料", credit: "売掛金", creditSub: sub, amount: d.fee, debitTax: feeTax, creditTax: "対象外", memo: `${sub} 決済手数料 ${depositName(d)}` });
  if (d.fee < 0)
    lines.push({ debit: "売掛金", debitSub: sub, credit: "支払手数料", amount: -d.fee, debitTax: "対象外", creditTax: feeTax, memo: `${sub} 決済手数料の戻り ${depositName(d)}` });
  return lines;
}
