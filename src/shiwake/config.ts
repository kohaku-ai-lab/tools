// 公開前に埋める設定。空のあいだは購入ボタンを出さず「準備中」と表示する。
// PUBLIC_KEY：ライセンス発行サーバーの公開鍵（JWK）。秘密鍵はここに置かない。
// BUY_URL：Stripe の決済リンク（成功時に発行ページへ戻る設定にする）。
export const PUBLIC_KEY: JsonWebKey | null = null;
export const BUY_URL = "";
export const PRICE_LABEL = "1,980円（税込・買い切り）";
