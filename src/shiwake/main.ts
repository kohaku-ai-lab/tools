// 画面。ファイルは読み込んだブラウザの中だけで処理し、どこにも送らない（fetch は一切しない）。
import { decodeBytes } from "./csv.ts";
import { readOrders } from "./orders.ts";
import { readPayouts } from "./payouts.ts";
import { build, csvFor, defaultPeriod, FREE_MONTHS, monthsIn, type Period } from "./convert.ts";
import { encodeCsv, type CsvEncoding } from "./lib/encoding.ts";
import type { Software } from "./lib/export.ts";
import type { SaleEntry, Deposit } from "./lib/receivables.ts";
import { covers, importPublicKey, verifyLicense, type License } from "./license.ts";
import { BUY_URL, PRICE_LABEL, PUBLIC_KEY } from "./config.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const yenFmt = (n: number) => n.toLocaleString("ja-JP") + "円";
const track = (name: string) => {
  try {
    (window as unknown as { umami?: { track: (n: string) => void } }).umami?.track(name);
  } catch {
    /* 計測に失敗しても画面は止めない */
  }
};

const state: { entries: SaleEntry[]; deposits: Deposit[]; notes: string[]; license: License | null } = {
  entries: [],
  deposits: [],
  notes: [],
  license: null,
};

async function readFile(input: HTMLInputElement): Promise<string | null> {
  const f = input.files?.[0];
  if (!f) return null;
  return decodeBytes(new Uint8Array(await f.arrayBuffer()));
}

function period(): Period {
  return { from: $<HTMLInputElement>("from").value, to: $<HTMLInputElement>("to").value };
}

function render() {
  const out = $("result");
  const err = $("error");
  err.textContent = "";
  if (!state.entries.length && !state.deposits.length) {
    out.hidden = true;
    return;
  }
  const p = period();
  if (!p.from || !p.to || p.from > p.to) {
    err.textContent = "期間の始まりと終わりを確認してください。";
    out.hidden = true;
    return;
  }
  const b = build(state.entries, state.deposits, p);
  out.hidden = false;
  $("sum-sales").textContent = yenFmt(b.sales);
  $("sum-deposits").textContent = state.deposits.length ? yenFmt(b.deposits) : "入金のCSVなし";
  $("sum-vouchers").textContent = `${b.vouchers.length}件`;
  $("receivable").textContent = b.receivable.length
    ? "期間の終わりで入金待ちの売掛金：" + b.receivable.map((r) => `${r.label} ${yenFmt(r.amount)}`).join("、")
    : "";
  const notes = $("notes");
  notes.replaceChildren(...state.notes.map((n) => Object.assign(document.createElement("li"), { textContent: n })));

  const months = monthsIn(p);
  const free = months <= FREE_MONTHS;
  const unlocked = free || covers(state.license, p.to);
  $<HTMLButtonElement>("download").disabled = !unlocked || !b.vouchers.length;
  $("locked").hidden = unlocked;
  $("locked-months").textContent = String(months);

  // 先頭の数行を見せる（取り込む前に形を確かめられるように）
  const preview = $("preview");
  const rows = b.vouchers.flatMap((v) => v.lines.map((l) => ({ v, l }))).slice(0, 8);
  preview.replaceChildren(
    ...rows.map(({ v, l }) => {
      const tr = document.createElement("tr");
      for (const c of [v.date, l.debit + (l.debitSub ? `（${l.debitSub}）` : ""), l.credit + (l.creditSub ? `（${l.creditSub}）` : ""), yenFmt(l.amount), l.memo]) {
        tr.append(Object.assign(document.createElement("td"), { textContent: c }));
      }
      return tr;
    }),
  );
}

async function load() {
  const err = $("error");
  err.textContent = "";
  state.notes = [];
  try {
    const orders = await readFile($<HTMLInputElement>("orders"));
    const payouts = await readFile($<HTMLInputElement>("payouts"));
    state.entries = [];
    state.deposits = [];
    if (orders) {
      const r = readOrders(orders, { defaultRate: Number($<HTMLSelectElement>("rate").value) as 10 | 8 });
      state.entries = r.entries;
      state.notes.push(`注文 ${r.orders} 件を読み込みました。`, ...r.notes);
    }
    if (payouts) {
      const r = readPayouts(payouts);
      state.deposits = r.deposits;
      state.notes.push(`Shopify ペイメントの入金 ${r.deposits.length} 回分を読み込みました。`, ...r.notes);
    }
    const dp = defaultPeriod([...state.entries.map((e) => e.date), ...state.deposits.map((d) => d.date)]);
    if (dp) {
      $<HTMLInputElement>("from").value = dp.from;
      $<HTMLInputElement>("to").value = dp.to;
    }
    if (orders || payouts) track("shiwake_load");
  } catch (e) {
    state.entries = [];
    state.deposits = [];
    err.textContent = e instanceof Error ? e.message : String(e);
  }
  render();
}

function download() {
  const p = period();
  const software = $<HTMLSelectElement>("software").value as Software;
  const encoding = (software === "yayoi" ? "shift_jis" : $<HTMLSelectElement>("encoding").value) as CsvEncoding;
  const b = build(state.entries, state.deposits, p);
  const { bytes, unmapped } = encodeCsv(csvFor(software, b.vouchers), encoding);
  if (unmapped.length) $("error").textContent = `Shift_JIS にない文字を「?」にしました：${unmapped.join(" ")}`;
  // ファイル名は英数字にする（日本語名を無視して "download" にしてしまうブラウザがあるため）
  const name = { yayoi: "yayoi", moneyforward: "moneyforward", freee: "freee" }[software];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "text/csv" }));
  a.download = `shiwake_${name}_${p.from}_${p.to}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  track(`shiwake_download_${software}`);
}

async function applyKey(key: string, silent = false) {
  const msg = $("key-msg");
  if (!PUBLIC_KEY) return;
  const lic = await verifyLicense(key, await importPublicKey(PUBLIC_KEY));
  if (lic) {
    state.license = lic;
    try {
      localStorage.setItem("shiwake_key", key.trim());
    } catch {
      /* 保存できなくても今回は使える */
    }
    msg.textContent = `${lic.y}年分までの出力が使えます。`;
  } else if (!silent) msg.textContent = "キーが正しくありません。コピーし直してください。";
  render();
}

function init() {
  for (const id of ["orders", "payouts", "rate"]) $(id).addEventListener("change", load);
  for (const id of ["from", "to"]) $(id).addEventListener("change", render);
  $("software").addEventListener("change", () => {
    $("encoding-row").hidden = $<HTMLSelectElement>("software").value === "yayoi";
  });
  $("encoding-row").hidden = true;
  $("download").addEventListener("click", download);
  $("price").textContent = PRICE_LABEL;
  const buy = $<HTMLAnchorElement>("buy");
  if (BUY_URL && PUBLIC_KEY) {
    buy.href = BUY_URL;
    buy.addEventListener("click", () => track("shiwake_buy_click"));
    $("key-form").hidden = false;
  } else {
    buy.hidden = true;
    $("buy-soon").hidden = false;
  }
  $("key-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void applyKey($<HTMLInputElement>("key").value);
  });
  // 購入後の発行ページから #key= で戻ってきたとき、または前回入れたキー。
  // キーはアクセス解析やサーバーのログに残らないよう、クエリではなく # の後ろで受け取る
  const fromUrl = new URLSearchParams(location.hash.slice(1)).get("key");
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("shiwake_key");
  } catch {
    saved = null;
  }
  const k = fromUrl ?? saved;
  if (k) {
    $<HTMLInputElement>("key").value = k;
    void applyKey(k, !fromUrl);
    if (fromUrl) history.replaceState(null, "", location.pathname + location.search);
  }
}

init();
