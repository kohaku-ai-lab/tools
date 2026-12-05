// Shopify の「注文を書き出す」CSV（orders_export.csv）から、決済方法・税率ごとの売上を作る。
// 列の説明：https://help.shopify.com/ja/manual/orders/manage-orders/exporting-orders
//
// 方針
// - 1注文が複数行（明細ごと）になる。金額・日付・決済方法は注文の1行目にだけ入っているので、Name で束ねて1行目を使う。
// - 売上の日は Created at（店の時間帯で書かれている）の日付。
// - 税率は Tax 1〜5 の Name に書かれた「10%」「8%」から。税額から税込の額を戻し、残りは「税率の分からない分」として既定の税率に入れる。
// - 返金は Refunded Amount。CSV に返金の日が無いので、注文の日に「返金」として計上し、件数を知らせる。
// - 取り消し（voided）と円以外の注文は入れない。

import type { SalesRate } from "./lib/journal.ts";
import { classifyGateway, type SaleEntry } from "./lib/receivables.ts";
import { table, yen } from "./csv.ts";

export type OrdersResult = {
  entries: SaleEntry[];
  orders: number;
  /** 画面に出す注意（件数つき） */
  notes: string[];
};

const RATES: SalesRate[] = [10, 8, 0];

/** 税込の合計を、税率ごとの税額をもとに 10%・8%・その他に分ける。合計は必ず total と一致する */
export function splitByRate(total: number, taxes: { rate: number; value: number }[], fallback: SalesRate): Partial<Record<SalesRate, number>> {
  const out: Partial<Record<SalesRate, number>> = {};
  let left = total;
  for (const r of [10, 8] as const) {
    const tax = taxes.filter((t) => t.rate === r).reduce((s, t) => s + t.value, 0);
    if (tax <= 0) continue;
    const gross = Math.min(left, Math.round((tax * (100 + r)) / r));
    if (gross > 0) out[r] = gross;
    left -= gross;
  }
  if (left !== 0) {
    // 税の行が1つも無い注文は全額を既定の税率に。税の行があって残る分（端数・非課税品・送料の扱い違い）は、
    // 数円の端数なら一番大きい税率に寄せ、それ以上なら既定の税率に入れる
    const taxed = RATES.filter((r) => (out[r] ?? 0) > 0);
    const target: SalesRate = taxed.length && Math.abs(left) <= 3 ? taxed.sort((a, b) => (out[b] ?? 0) - (out[a] ?? 0))[0] : fallback;
    out[target] = (out[target] ?? 0) + left;
    if (out[target] === 0) delete out[target];
  }
  return out;
}

function scale(b: Partial<Record<SalesRate, number>>, part: number, whole: number): Partial<Record<SalesRate, number>> {
  const out: Partial<Record<SalesRate, number>> = {};
  if (whole <= 0) return out;
  let given = 0;
  const rates = RATES.filter((r) => (b[r] ?? 0) > 0);
  rates.forEach((r, i) => {
    const v = i === rates.length - 1 ? part - given : Math.floor(((b[r] ?? 0) * part) / whole);
    if (v) out[r] = v;
    given += v;
  });
  return out;
}

export function readOrders(text: string, opt: { defaultRate?: SalesRate } = {}): OrdersResult {
  const fallback = opt.defaultRate ?? 10;
  const t = table(text);
  if (!t.header.some((h) => h.trim() === "Name") || !t.header.some((h) => /created at/i.test(h)))
    throw new Error("Shopify の注文の CSV ではないようです（Name・Created at の列がありません）");

  const first = new Map<string, string[]>();
  for (const row of t.rows) {
    const name = t.get(row, "Name");
    if (!name) continue;
    // 1行目（金額の入った行）を採る。2行目以降は Total が空
    if (!first.has(name) || (t.get(first.get(name)!, "Total") === "" && t.get(row, "Total") !== "")) first.set(name, row);
  }

  const entries: SaleEntry[] = [];
  let voided = 0, foreign = 0, refunded = 0, multi = 0, noTax = 0, pending = 0;
  for (const [name, row] of first) {
    const status = t.get(row, "Financial Status").toLowerCase();
    if (status === "voided") {
      voided++;
      continue;
    }
    const currency = t.get(row, "Currency");
    if (currency && currency !== "JPY") {
      foreign++;
      continue;
    }
    const created = t.get(row, "Created at");
    const date = created.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${name} の日付が読めません: ${created}`);
    const total = yen(t.get(row, "Total"));
    if (total <= 0) continue;
    if (status === "pending" || status === "authorized" || status === "partially_paid") pending++;

    const taxes: { rate: number; value: number }[] = [];
    for (let k = 1; k <= 5; k++) {
      const n = t.get(row, `Tax ${k} Name`);
      const v = t.get(row, `Tax ${k} Value`);
      const m = n.match(/(\d+(?:\.\d+)?)\s*%/);
      if (n && v && m) taxes.push({ rate: Math.round(Number(m[1])), value: yen(v) });
    }
    if (!taxes.length) noTax++;
    const byRate = splitByRate(total, taxes, fallback);

    const methods = t.get(row, "Payment Method").split(/\s\+\s/).map((s) => s.trim()).filter(Boolean);
    if (methods.length > 1) multi++;
    const gateway = classifyGateway(methods[0] ?? "");
    entries.push({ order: name, date, gateway, byRate });

    const refund = Math.min(total, yen(t.get(row, "Refunded Amount")));
    if (refund > 0) {
      refunded++;
      entries.push({ order: name, date, gateway, byRate: scale(byRate, refund, total), refund: true });
    }
  }

  const notes: string[] = [];
  if (refunded) notes.push(`返金のある注文が ${refunded} 件あります。CSV に返金の日が無いため、注文の日に返金として計上しました。年をまたぐ返金は日付を直してください。`);
  if (multi) notes.push(`複数の決済方法で払われた注文が ${multi} 件あります。最初の決済方法の売掛金にまとめました。`);
  if (noTax) notes.push(`税の行が無い注文が ${noTax} 件あります。${fallback === 0 ? "対象外" : fallback + "%"}として計上しました。`);
  if (pending) notes.push(`まだ支払われていない注文（代引き・銀行振込など）が ${pending} 件あります。注文の日に売掛金として計上しています。`);
  if (voided) notes.push(`取り消された注文 ${voided} 件は入れていません。`);
  if (foreign) notes.push(`円以外の注文 ${foreign} 件は入れていません。`);
  return { entries, orders: entries.filter((e) => !e.refund).length, notes };
}
