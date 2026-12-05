// 注文と入金をまとめて、会計ソフトに取り込む伝票にする。期間で絞り、無料の範囲（3か月）を判定する。

import { salesJournal, type SaleEntry, type Deposit, GATEWAY_LABEL, type GatewayKind } from "./lib/receivables.ts";
import { toCsv, type Software, type Voucher } from "./lib/export.ts";
import type { TaxCategory } from "./lib/journal.ts";
import { depositLines } from "./payouts.ts";

export const FREE_MONTHS = 3;

export type Period = { from: string; to: string }; // YYYY-MM（両端を含む）

export const inPeriod = (date: string, p: Period) => date.slice(0, 7) >= p.from && date.slice(0, 7) <= p.to;

export function monthsIn(p: Period): number {
  const [fy, fm] = p.from.split("-").map(Number);
  const [ty, tm] = p.to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

export type Built = {
  vouchers: Voucher[];
  /** 期間内の売上（税込、返金を引いた額）と入金 */
  sales: number;
  deposits: number;
  /** Shopify ペイメントの売上 − 入金・手数料（期間末の入金待ちの目安） */
  receivable: { label: string; amount: number }[];
};

export function build(entries: SaleEntry[], deposits: Deposit[], p: Period, opt: { feeTax?: TaxCategory } = {}): Built {
  const es = entries.filter((e) => inPeriod(e.date, p));
  const ds = deposits.filter((d) => inPeriod(d.date, p));
  const days = new Map<string, { sales: boolean; deposits: Deposit[] }>();
  for (const e of es) days.set(e.date, { sales: true, deposits: days.get(e.date)?.deposits ?? [] });
  for (const d of ds) {
    const v = days.get(d.date) ?? { sales: false, deposits: [] };
    v.deposits.push(d);
    days.set(d.date, v);
  }
  const vouchers: Voucher[] = [];
  let no = 1;
  for (const date of [...days.keys()].sort()) {
    const v = days.get(date)!;
    if (v.sales) {
      const lines = salesJournal(date, es);
      if (lines.length) vouchers.push({ no: no++, date, lines });
    }
    for (const d of v.deposits) {
      const lines = depositLines(d, opt.feeTax);
      if (lines.length) vouchers.push({ no: no++, date, lines });
    }
  }
  const total = (e: SaleEntry) => (e.refund ? -1 : 1) * Object.values(e.byRate).reduce((s, n) => s + (n ?? 0), 0);
  const per = new Map<GatewayKind, number>();
  for (const e of es) if (e.gateway !== "cash" && e.gateway !== "gift_card") per.set(e.gateway, (per.get(e.gateway) ?? 0) + total(e));
  for (const d of ds) per.set(d.gateway, (per.get(d.gateway) ?? 0) - d.amount - d.fee);
  return {
    vouchers,
    sales: es.reduce((s, e) => s + total(e), 0),
    deposits: ds.reduce((s, d) => s + d.amount, 0),
    receivable: [...per.entries()].filter(([, a]) => a !== 0).map(([g, amount]) => ({ label: GATEWAY_LABEL[g], amount })),
  };
}

export function csvFor(software: Software, vouchers: Voucher[]): string {
  return toCsv(software, vouchers) + "\r\n";
}

/** データの最初と最後の月から、初期の期間を決める（最大12か月、最後の月から逆算） */
export function defaultPeriod(dates: string[]): Period | null {
  if (!dates.length) return null;
  const sorted = [...dates].sort();
  const to = sorted[sorted.length - 1].slice(0, 7);
  const from = sorted[0].slice(0, 7);
  const [ty, tm] = to.split("-").map(Number);
  const back = new Date(Date.UTC(ty, tm - 12, 1)).toISOString().slice(0, 7);
  return { from: from > back ? from : back, to };
}
