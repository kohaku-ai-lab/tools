// accounting-app（kohaku-ai-lab/accounting-app）の app/lib/accounting/receivables.ts をそのまま写したもの。直すときは両方そろえる。
// 会計連携の差別化（2026-12-02 社長承認）：Shopify ペイメント以外も含めた「決済方法ごとの売掛金」と入金照合。
// 売上は注文の日に決済方法別の売掛金で計上し、入金が来たら古い順に消し込む。
// 未入金が残っている決済方法と日付が一目で分かる（KOMOJU・PayPay・代引き・銀行振込など、照合が面倒なものほど効く）。
// API に依存しない純粋な計算だけを置く。

import { PayoutMismatchError, type Account, type JournalLine, type SalesRate, type TaxCategory } from "./journal.ts";

export type GatewayKind =
  | "shopify_payments"
  | "komoju"
  | "paypay"
  | "cod"
  | "bank_transfer"
  | "cash"
  | "gift_card"
  | "other";

export const GATEWAY_LABEL: Record<GatewayKind, string> = {
  shopify_payments: "Shopifyペイメント",
  komoju: "KOMOJU",
  paypay: "PayPay",
  cod: "代金引換",
  bank_transfer: "銀行振込",
  cash: "現金",
  gift_card: "ギフトカード",
  other: "その他決済",
};

/** Shopify の注文取引の gateway 名から決済方法を判定する（表記の揺れを吸収） */
export function classifyGateway(gateway: string): GatewayKind {
  const g = gateway.toLowerCase().replace(/[\s_\-()（）]/g, "");
  if (g.includes("shopifypayments")) return "shopify_payments";
  if (g.includes("komoju")) return "komoju";
  if (g.includes("paypay")) return "paypay";
  if (g.includes("cod") || g.includes("cashondelivery") || g.includes("代引") || g.includes("代金引換")) return "cod";
  if (g.includes("bank") || g.includes("振込")) return "bank_transfer";
  if (g === "cash" || g.includes("現金")) return "cash";
  if (g.includes("giftcard") || g.includes("ギフト")) return "gift_card";
  return "other";
}

/** 決済方法ごとの計上先。現金はレジの現金、ギフトカード利用は販売時に受け取った前受金を取り崩す */
function settlement(kind: GatewayKind): { account: Account; sub?: string } {
  if (kind === "cash") return { account: "現金" };
  if (kind === "gift_card") return { account: "前受金", sub: GATEWAY_LABEL.gift_card };
  return { account: "売掛金", sub: GATEWAY_LABEL[kind] };
}

/** 注文1件の、ある決済方法で支払われた分（税込・円の整数）。返金は refund: true */
export type SaleEntry = {
  order: string;
  date: string; // YYYY-MM-DD
  gateway: GatewayKind;
  byRate: Partial<Record<SalesRate, number>>;
  refund?: boolean;
};

const RATES: SalesRate[] = [10, 8, 0];
const SALES_TAX: Record<SalesRate, TaxCategory> = { 10: "課税売上10%", 8: "課税売上8%（軽）", 0: "対象外" };

const int = (n: number, what: string) => {
  if (!Number.isInteger(n)) throw new Error(`${what}が整数の円ではありません: ${n}`);
  return n;
};

const total = (e: SaleEntry) => RATES.reduce<number>((s, r) => s + int(e.byRate[r] ?? 0, `${e.order} の金額`), 0);

/**
 * 1つの注文で複数の決済方法が使われたとき、税率別の金額を決済額の比で配分する。
 * 決済方法ごとの合計は決済額と、税率ごとの合計は元の金額と必ず一致する（端数は1円ずつ配る）。
 */
export function allocateByRate(
  byRate: Partial<Record<SalesRate, number>>,
  payments: { gateway: GatewayKind; amount: number }[],
): Partial<Record<SalesRate, number>>[] {
  const rem: Record<SalesRate, number> = { 10: 0, 8: 0, 0: 0 };
  for (const r of RATES) rem[r] = int(byRate[r] ?? 0, "税率別の金額");
  for (const p of payments) if (int(p.amount, "決済額") < 0) throw new Error(`決済額がマイナスです: ${p.amount}`);
  let remSum = RATES.reduce<number>((s, r) => s + rem[r], 0);
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  if (paid !== remSum) throw new Error(`決済額の合計（${paid}円）と税率別の合計（${remSum}円）が合いません`);

  return payments.map((p, i) => {
    const share: Record<SalesRate, number> = { 10: 0, 8: 0, 0: 0 };
    if (i === payments.length - 1) {
      for (const r of RATES) share[r] = rem[r];
    } else if (remSum > 0) {
      for (const r of RATES) share[r] = Math.floor((rem[r] * p.amount) / remSum);
      let left = p.amount - RATES.reduce<number>((s, r) => s + share[r], 0);
      for (const r of RATES) {
        const room = Math.min(left, rem[r] - share[r]);
        share[r] += room;
        left -= room;
      }
    }
    for (const r of RATES) rem[r] -= share[r];
    remSum -= p.amount;
    const out: Partial<Record<SalesRate, number>> = {};
    for (const r of RATES) if (share[r]) out[r] = share[r];
    return out;
  });
}

/**
 * 1日分の売上・返金を、決済方法×税率ごとにまとめた仕訳にする（税込経理）。
 * 例：売掛金（補助 KOMOJU）/ 売上高（課税売上10%）
 */
export function salesJournal(date: string, entries: SaleEntry[]): JournalLine[] {
  const key = (k: GatewayKind, r: SalesRate, refund: boolean) => `${k}|${r}|${refund ? 1 : 0}`;
  const sums = new Map<string, number>();
  for (const e of entries) {
    if (e.date !== date) continue;
    for (const r of RATES) {
      const v = int(e.byRate[r] ?? 0, `${e.order} の金額`);
      if (v) sums.set(key(e.gateway, r, !!e.refund), (sums.get(key(e.gateway, r, !!e.refund)) ?? 0) + v);
    }
  }
  const lines: JournalLine[] = [];
  const kinds = Object.keys(GATEWAY_LABEL) as GatewayKind[];
  for (const refund of [false, true]) {
    for (const k of kinds) {
      for (const r of RATES) {
        const amount = sums.get(key(k, r, refund)) ?? 0;
        if (amount <= 0) continue;
        const s = settlement(k);
        const what = `${refund ? "返金" : "売上"} ${GATEWAY_LABEL[k]} ${r ? r + "%" : "対象外"}（${date}）`;
        lines.push(
          refund
            ? { debit: "売上高", credit: s.account, creditSub: s.sub, amount, debitTax: SALES_TAX[r], creditTax: "対象外", memo: what }
            : { debit: s.account, debitSub: s.sub, credit: "売上高", amount, debitTax: "対象外", creditTax: SALES_TAX[r], memo: what },
        );
      }
    }
  }
  return lines;
}

/** 決済会社からの入金1件（店が入金明細から入力、または Shopify ペイメントの入金から作る） */
export type Deposit = {
  id: string;
  date: string;
  gateway: GatewayKind;
  amount: number; // 口座に入った額
  fee: number; // 差し引かれた決済手数料（税込）
  /** 店が画面で入力した入金か（摘要に ID ではなく「手入力」と書く） */
  manual?: boolean;
};

/** 仕訳の摘要に書く入金の呼び名。手入力は内部の ID を出さない */
export const depositName = (d: Deposit) => (d.manual ? `${d.date} 手入力` : `${d.id}（${d.date}）`);

export type OpenItem = { order: string; date: string; gateway: GatewayKind; amount: number };

export type MatchResult = {
  /** 入金の仕訳（普通預金・支払手数料 / 売掛金） */
  lines: JournalLine[];
  /** 消し込み後も残っている売掛金（未入金一覧） */
  open: OpenItem[];
  /** 消し込めた注文 */
  cleared: { deposit: string; order: string; amount: number }[];
  /** 入金ごとの仕訳（日付ごとの伝票を作るため） */
  byDeposit: { deposit: Deposit; lines: JournalLine[] }[];
  /** onMismatch: "skip" のとき、未入金を超えていて仕訳を作らなかった入金 */
  skipped: { deposit: Deposit; available: number; need: number }[];
};

export type MatchOptions = {
  feeTax?: TaxCategory;
  /** 入金＋手数料が未入金を超えたとき。throw（初期値）は止める、skip はその入金だけ飛ばして skipped に入れる */
  onMismatch?: "throw" | "skip";
};

/**
 * 売掛金を入金で古い順に消し込む。入金額＋手数料が、その決済方法の未入金の合計を超えたらエラー
 * （取り込み漏れか二重入力のどちらか。黙って仕訳を作らない）。
 * 注文の途中までしか入金されないときは、その注文の残りを未入金に残す。
 */
export function matchDeposits(sales: SaleEntry[], deposits: Deposit[], opt: MatchOptions = {}): MatchResult {
  const feeTax = opt.feeTax ?? "対象外";
  const open: OpenItem[] = [];
  // 返金は同じ注文の売掛金から差し引く（注文ごとの純額で持つ）
  const byOrder = new Map<string, OpenItem>();
  for (const e of [...sales].sort((a, b) => a.date.localeCompare(b.date))) {
    if (e.gateway === "cash" || e.gateway === "gift_card") continue;
    const k = `${e.gateway}|${e.order}`;
    const item = byOrder.get(k) ?? { order: e.order, date: e.date, gateway: e.gateway, amount: 0 };
    item.amount += (e.refund ? -1 : 1) * total(e);
    if (!byOrder.has(k)) {
      byOrder.set(k, item);
      open.push(item);
    }
  }

  const lines: JournalLine[] = [];
  const cleared: MatchResult["cleared"] = [];
  const byDeposit: MatchResult["byDeposit"] = [];
  const skipped: MatchResult["skipped"] = [];
  for (const d of [...deposits].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    int(d.amount, "入金額");
    int(d.fee, "手数料");
    let need = d.amount + d.fee;
    const candidates = open.filter((o) => o.gateway === d.gateway && o.amount > 0 && o.date <= d.date);
    const available = candidates.reduce((s, o) => s + o.amount, 0);
    if (need > available) {
      if (opt.onMismatch !== "skip") throw new PayoutMismatchError(available, need);
      skipped.push({ deposit: d, available, need });
      continue;
    }
    for (const o of candidates) {
      if (need === 0) break;
      const take = Math.min(o.amount, need);
      o.amount -= take;
      need -= take;
      cleared.push({ deposit: d.id, order: o.order, amount: take });
    }
    const sub = GATEWAY_LABEL[d.gateway];
    const mine: JournalLine[] = [];
    const memo = `${sub} 入金 ${depositName(d)}`;
    if (d.amount > 0)
      mine.push({ debit: "普通預金", credit: "売掛金", creditSub: sub, amount: d.amount, debitTax: "対象外", creditTax: "対象外", memo });
    if (d.fee > 0)
      mine.push({ debit: "支払手数料", credit: "売掛金", creditSub: sub, amount: d.fee, debitTax: feeTax, creditTax: "対象外", memo: `${sub} 決済手数料 ${depositName(d)}` });
    lines.push(...mine);
    byDeposit.push({ deposit: d, lines: mine });
  }
  return { lines, open: open.filter((o) => o.amount !== 0), cleared, byDeposit, skipped };
}

/** 未入金一覧を決済方法ごとに集計（画面の「入金待ち」表示用）。最も古い日付も返し、古いものから並べる */
export function openSummary(open: OpenItem[]): { gateway: GatewayKind; label: string; amount: number; count: number; oldest: string }[] {
  const m = new Map<GatewayKind, { amount: number; count: number; oldest: string }>();
  for (const o of open) {
    const v = m.get(o.gateway) ?? { amount: 0, count: 0, oldest: o.date };
    v.amount += o.amount;
    v.count += 1;
    if (o.date < v.oldest) v.oldest = o.date;
    m.set(o.gateway, v);
  }
  return [...m.entries()]
    .map(([gateway, v]) => ({ gateway, label: GATEWAY_LABEL[gateway], ...v }))
    .sort((a, b) => a.oldest.localeCompare(b.oldest));
}
