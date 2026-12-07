// 選んだファイルを読み込む。違う種類の CSV を選んだときは、どの欄にどのファイルを選び直せばよいかを返す。
// 画面（main.ts）から分けてあるのは、案内の出し方をテストで確かめるため。
import { readOrders } from "./orders.ts";
import { readPayouts } from "./payouts.ts";
import { table } from "./csv.ts";
import type { SaleEntry, Deposit } from "./lib/receivables.ts";

export type LoadResult = {
  entries: SaleEntry[];
  deposits: Deposit[];
  notes: string[];
  /** 読み込めなかったときの案内。読み込めたら null */
  error: string | null;
  loaded: boolean;
};

const ORDERS_HOW = "Shopify の管理画面の「注文管理」→「エクスポート」で書き出したファイル（orders_export.csv）";
const PAYOUTS_HOW = "「財務」→「入金」→「取引を表示」→「エクスポート」で書き出したファイル";

type Kind = "orders" | "payouts" | "empty" | "other";

/** 見出しから、どの種類の CSV かを見分ける */
export function kindOf(text: string): Kind {
  let header: string[];
  try {
    header = table(text).header.map((h) => h.trim().toLowerCase());
  } catch {
    return "empty";
  }
  if (header.includes("name") && header.some((h) => h.includes("created at"))) return "orders";
  if (header.some((h) => h.includes("payout id")) && header.includes("net")) return "payouts";
  return "other";
}

function wrongFile(slot: "orders" | "payouts", kind: Kind): string {
  if (slot === "orders") {
    if (kind === "payouts")
      return `「1. 注文のCSV」に入金の取引CSVが選ばれています。入金のファイルは「2.」の欄に選び、「1.」には${ORDERS_HOW}を選び直してください。`;
    if (kind === "empty") return `「1. 注文のCSV」に選んだファイルが空です。${ORDERS_HOW}を選び直してください。`;
    return `「1. 注文のCSV」に選んだファイルは、Shopify の注文の CSV ではないようです（商品や顧客の CSV ではありませんか）。${ORDERS_HOW}を選び直してください。`;
  }
  if (kind === "orders")
    return `「2. 入金の取引CSV」に注文のCSVが選ばれています。注文のファイルは「1.」の欄に選び、「2.」には${PAYOUTS_HOW}を選び直してください（入金の仕訳が要らなければ空のままで構いません）。`;
  if (kind === "empty") return `「2. 入金の取引CSV」に選んだファイルが空です。${PAYOUTS_HOW}を選び直してください。`;
  return `「2. 入金の取引CSV」に選んだファイルは、Shopify ペイメントの入金の取引 CSV ではないようです。${PAYOUTS_HOW}を選び直してください（入金の仕訳が要らなければ空のままで構いません）。`;
}

export function loadFiles(files: { orders: string | null; payouts: string | null }, opt: { defaultRate: 10 | 8 }): LoadResult {
  const out: LoadResult = { entries: [], deposits: [], notes: [], error: null, loaded: false };
  const fail = (error: string): LoadResult => ({ entries: [], deposits: [], notes: [], error, loaded: false });
  // 種類が違うものは、読み込む前に見分けて、選び直す欄とファイルを案内する
  if (files.orders !== null) {
    const k = kindOf(files.orders);
    if (k !== "orders") return fail(wrongFile("orders", k));
  }
  if (files.payouts !== null) {
    const k = kindOf(files.payouts);
    if (k !== "payouts") return fail(wrongFile("payouts", k));
  }
  try {
    if (files.orders !== null) {
      const r = readOrders(files.orders, { defaultRate: opt.defaultRate });
      out.entries = r.entries;
      out.notes.push(`注文 ${r.orders} 件を読み込みました。`, ...r.notes);
    }
    if (files.payouts !== null) {
      const r = readPayouts(files.payouts);
      out.deposits = r.deposits;
      out.notes.push(`Shopify ペイメントの入金 ${r.deposits.length} 回分を読み込みました。`, ...r.notes);
    }
  } catch (e) {
    // 種類は合っているが中身が読めない（日付や金額の形が違う）とき
    return fail(`ファイルの中身を読み取れませんでした：${e instanceof Error ? e.message : String(e)}。Shopify から書き出したままのファイル（Excel で開いて保存し直していないもの）を選んでください。`);
  }
  out.loaded = files.orders !== null || files.payouts !== null;
  return out;
}
