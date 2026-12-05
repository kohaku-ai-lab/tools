// 1年分の出力を解除するライセンスキー。
// 形式：KL1.<中身 base64url>.<署名 base64url>。中身は {"p":"shiwake","y":2026,"i":"購入ID"}。
// 署名は ECDSA P-256（SHA-256）。秘密鍵は発行サーバー（Fly の secret）だけが持ち、ページには公開鍵だけを置く。
// 確認は画面の中だけで行い、キーも CSV もどこにも送らない。

export type License = { p: string; y: number; i: string };

const b64urlToBytes = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
export const bytesToB64url = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function importPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

/** 正しいキーなら中身を、違えば null を返す */
export async function verifyLicense(key: string, pub: CryptoKey): Promise<License | null> {
  const parts = key.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "KL1") return null;
  try {
    const body = b64urlToBytes(parts[1]);
    const sig = b64urlToBytes(parts[2]);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, new TextEncoder().encode(`KL1.${parts[1]}`));
    if (!ok) return null;
    const lic = JSON.parse(new TextDecoder().decode(body)) as License;
    return lic.p === "shiwake" && Number.isInteger(lic.y) ? lic : null;
  } catch {
    return null;
  }
}

/** 発行側（テストと発行サーバー用）。秘密鍵で署名してキーを作る */
export async function signLicense(lic: License, priv: CryptoKey): Promise<string> {
  const body = bytesToB64url(new TextEncoder().encode(JSON.stringify(lic)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, new TextEncoder().encode(`KL1.${body}`)));
  return `KL1.${body}.${bytesToB64url(sig)}`;
}

/** そのキーで期間を出力できるか。キーの年までのデータが対象（2026年分のキーで2025年も出せる） */
export const covers = (lic: License | null, toMonth: string) => !!lic && Number(toMonth.slice(0, 4)) <= lic.y;
