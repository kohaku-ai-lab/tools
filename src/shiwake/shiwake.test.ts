import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv } from "./csv.ts";
import { readOrders, splitByRate } from "./orders.ts";
import { readPayouts } from "./payouts.ts";
import { build, csvFor, monthsIn, defaultPeriod } from "./convert.ts";
import { signLicense, verifyLicense, covers } from "./license.ts";
import { kindOf, loadFiles } from "./load.ts";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

test("CSV: 引用符・カンマ入り・CRLF・BOM", () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n'), [["a", "b"], ["x, y", 'say "hi"']]);
});

test("税率ごとに分ける：合計は必ず一致", () => {
  assert.deepEqual(splitByRate(3260, [{ rate: 8, value: 160 }, { rate: 10, value: 100 }], 10), { 10: 1100, 8: 2160 });
  assert.deepEqual(splitByRate(1000, [], 10), { 10: 1000 });
  assert.deepEqual(splitByRate(1101, [{ rate: 10, value: 100 }], 10), { 10: 1101 }); // 1円の端数は寄せる
});

test("注文 CSV：取り消しを除き、返金・未入金・2行目を正しく扱う", () => {
  const r = readOrders(fx("orders.csv"));
  assert.equal(r.orders, 4);
  const refund = r.entries.find((e) => e.refund)!;
  assert.equal(refund.order, "#1002");
  assert.equal(Object.values(refund.byRate).reduce((s, n) => s + (n ?? 0), 0), 1080);
  assert.equal(r.entries.find((e) => e.order === "#1003")!.gateway, "bank_transfer");
  assert.ok(r.notes.some((n) => n.includes("返金")));
  assert.ok(r.notes.some((n) => n.includes("取り消された注文 1 件")));
});

test("入金 CSV：入金ごとに Net と手数料をまとめ、未入金は除く", () => {
  const p = readPayouts(fx("payouts.csv"));
  assert.equal(p.deposits.length, 1);
  assert.deepEqual({ amount: p.deposits[0].amount, fee: p.deposits[0].fee, date: p.deposits[0].date }, { amount: 5244, fee: 236, date: "2026-01-09" });
});

test("1月〜3月：Shopify ペイメントの売掛金は入金で0になり、銀行振込は残る", () => {
  const o = readOrders(fx("orders.csv"));
  const p = readPayouts(fx("payouts.csv"));
  const b = build(o.entries, p.deposits, { from: "2026-01", to: "2026-03" });
  assert.equal(b.sales, 3300 + 3260 - 1080 + 5500);
  assert.deepEqual(b.receivable, [{ label: "銀行振込", amount: 5500 }]);
  // 借方と貸方は各行で同額。伝票番号は1から連番
  assert.deepEqual(b.vouchers.map((v) => v.no), [1, 2, 3]);
  for (const sw of ["yayoi", "moneyforward", "freee"] as const) assert.ok(csvFor(sw, b.vouchers).includes("売掛金"));
});

test("期間の月数と初期の期間", () => {
  assert.equal(monthsIn({ from: "2026-01", to: "2026-12" }), 12);
  assert.equal(monthsIn({ from: "2025-11", to: "2026-01" }), 3);
  assert.deepEqual(defaultPeriod(["2025-03-01", "2026-04-01"]), { from: "2025-05", to: "2026-04" });
});

test("ライセンス：正しい署名だけ通り、年までを解除する", async () => {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const key = await signLicense({ p: "shiwake", y: 2026, i: "cs_test_1" }, kp.privateKey);
  const lic = await verifyLicense(key, kp.publicKey);
  assert.equal(lic?.y, 2026);
  assert.ok(covers(lic, "2026-12"));
  assert.ok(!covers(lic, "2027-01"));
  const forged = key.slice(0, -4) + (key.endsWith("AAAA") ? "BBBB" : "AAAA");
  assert.equal(await verifyLicense(forged, kp.publicKey), null);
  assert.equal(await verifyLicense("KL1.abc", kp.publicKey), null);
});

test("違うファイルを選んだとき：読み込みを止め、どの欄に何を選び直すかを案内する", () => {
  const orders = fx("orders.csv");
  const payouts = fx("payouts.csv");
  const products = "Handle,Title,Body (HTML),Vendor,Variant SKU,Variant Price\ntshirt,Tシャツ,,,TS-1,3300\n";
  const opt = { defaultRate: 10 as const };
  // 1. 注文の欄に入金の取引CSV
  const a = loadFiles({ orders: payouts, payouts: null }, opt);
  assert.equal(a.loaded, false);
  assert.equal(a.entries.length, 0);
  assert.match(a.error ?? "", /「1\. 注文のCSV」に入金の取引CSV/);
  assert.match(a.error ?? "", /エクスポート/);
  // 2. 注文の欄に商品の CSV（別の種類）
  const b = loadFiles({ orders: products, payouts: null }, opt);
  assert.match(b.error ?? "", /注文の CSV ではないようです/);
  assert.match(b.error ?? "", /orders_export\.csv/);
  // 3. 入金の欄に注文のCSV（欄の取り違え）
  const c = loadFiles({ orders, payouts: orders }, opt);
  assert.equal(c.entries.length, 0);
  assert.match(c.error ?? "", /「2\. 入金の取引CSV」に注文のCSV/);
  // 空のファイル
  assert.match(loadFiles({ orders: "", payouts: null }, opt).error ?? "", /空です/);
  // 正しいファイルに選び直すと、案内が消えて集計に戻る
  const ok = loadFiles({ orders, payouts }, opt);
  assert.equal(ok.error, null);
  assert.equal(ok.loaded, true);
  assert.ok(ok.entries.length > 0 && ok.deposits.length > 0);
  // 何も選んでいないときは案内も集計も出さない
  assert.deepEqual(loadFiles({ orders: null, payouts: null }, opt), { entries: [], deposits: [], notes: [], error: null, loaded: false });
});

test("CSV の種類を見出しで見分ける", () => {
  assert.equal(kindOf(fx("orders.csv")), "orders");
  assert.equal(kindOf(fx("payouts.csv")), "payouts");
  assert.equal(kindOf("Handle,Title\nx,y\n"), "other");
  assert.equal(kindOf(""), "empty");
});
