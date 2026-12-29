[English](./README.md) | **日本語**

<p align="center"><img src="./assets/logo.svg" width="360" alt="Paplico"></p>

# Paplico

![Paplico のスクリーンショット](./assets/app-screenshot-ja.png)

**どこまでも描ける。いつまでも磨ける。— ベジェの精密さと、イマドキの使い心地で。**

WebGPUで動く、リアルタイム共同編集対応の無限キャンバスベクターお絵かきアプリ。

## 特徴

- **無限キャンバス** — 境界のないキャンバスを自由にパン・ズームして描画
- **高速レンダリング** — 大きなキャンバスでもなめらかに描ける
- **描いたあとも直せるブラシ** — いつものお絵描きアプリと同じ感覚で塗って、線はあとから何度でも曲げ直せる
- **リアルタイム共同編集** — みんなで描くのはもちろん、ひとりで同じキャンバスを複数の端末から開いて描くのにも使える
- **ベクターパス編集** — 描いた線を、あとから好きなだけ描き直せる
- **シェイプ・テキストツール** — 図形プリミティブ、パス沿いテキスト、Google Fonts連携
- **メッシュ変形とグラデーション** — メッシュベースの変形、線形・放射・メッシュグラデーション
- **ポストプロセスフィルタ** — ブラー、すりガラス、ドロップシャドウなど
- **自動化スクリプト** — Syrupで書いたスクリプトで操作を自動化できる
- **Undo/Redo** — どこまでも戻れる完全な履歴
- **インポート/エクスポート** — PNG / AVIF (HDR) / PSD 書き出しと `.papf` ドキュメント形式
- **コンパニオンモード** — スマホやタブレットをつないで、ブラシ・色・ツール・レイヤーを操作するリモートパネルにできる
- **デスクトップアプリ** — ネイティブのデスクトップアプリとして使える

## 技術スタック

| カテゴリ       | 技術                          |
| -------------- | ----------------------------- |
| フレームワーク | Next.js, React                |
| レンダリング   | WebGPU (WGSLシェーダ)         |
| スタイリング   | Tailwind CSS                  |
| 状態管理       | Valtio                        |
| 共同編集       | Yjs, y-websocket, PartyServer |
| 認証           | Supabase Auth                 |
| シリアライズ   | CBOR                          |
| デスクトップ   | Tauri v2                      |
| テスト         | Vitest                        |
| Lint           | Biome                         |

## パッケージ構成

Yarn 4のmonorepoです。

| パッケージ                    | 説明                                                                      |
| ----------------------------- | ------------------------------------------------------------------------- |
| `pkgs/web`                    | メインアプリケーション (Next.js)                                          |
| `pkgs/core`                   | 描画エンジン (`@paplico/core`)                                            |
| `pkgs/migrations`             | 旧バージョンのドキュメントのマイグレーション (`@paplico/migrations`)      |
| `pkgs/desktop`                | Tauri v2 デスクトップアプリラッパー                                       |
| `pkgs/syrup`                  | Syrupスクリプト言語: パーサ・型検査器・JSエミッタ・ワーカーサンドボックス |
| `pkgs/avif-hdr`               | AVIF HDRのエンコード/デコード                                             |
| `pkgs/partyserver-collab-server` | クラウド共同編集モード用のPartyServerサーバ                               |

## はじめかた

### 必要なもの

- Node.js 24+
- Yarn 4 (Corepack経由)
- WebGPU対応ブラウザ (Chrome / Edge 113+)

### SSL証明書

開発サーバはHTTPSで動きます。Next.js + WebSocketサーバとwrangler devで動く共同編集サーバの両方が、リポジトリルートの `.certs/` ディレクトリから証明書を読み込みます。

```
.certs/
├── localhost-key.pem   # 秘密鍵
└── localhost-cert.pem  # 証明書
```

[mkcert](https://github.com/FiloSottile/mkcert) で生成できます。

```bash
mkcert -install
mkdir -p .certs
mkcert -key-file .certs/localhost-key.pem -cert-file .certs/localhost-cert.pem localhost
```

### インストールと起動

```bash
yarn install

# 開発環境を起動 (Supabase + Next.js dev server + Storybook + wrangler devの共同編集サーバ)
yarn dev
```

開発サーバは `https://localhost:5005` で動きます。

### テストとLint

```bash
# テスト実行
yarn workspace pap test

# ビジュアルリグレッションテスト
yarn workspace pap test:visual

# 型チェック
yarn workspace pap typecheck

# Lintと自動修正
yarn lint:fix
```

## アーキテクチャ概要

### 座標系

1. **Screen Space** — ブラウザビューポートのピクセル座標 (原点: 左上、Y軸下向き)
2. **World Space** — 論理描画座標 (原点: 中央、Y軸上向き、ズーム非依存)
3. **NDC** — WebGPUシェーダ用の正規化デバイス座標

全ての要素データはWorld座標で保存されます。

### データフロー

```
User Input → Tool → PaplicoCommands → YjsProvider → Yjs Doc
                                                       ↓
                              React ← Valtio ← syncYjsToValtio
                                                       ↓
                                              WebSocket → Remote peers
```

### レンダリング

ビューポートベースのWebGPUレンダリングで、ビューポートカリング・レイヤーテクスチャキャッシュ・ダーティフラグによる差分更新を行います。詳細な技術仕様は `specification.md` を参照してください。

## ライセンス

ライセンスはパッケージごとに違います。使うパッケージのライセンスファイルを読んでください。

| パッケージ                            | ライセンス        | ライセンスファイル                                                     |
| ------------------------------------- | ----------------- | ---------------------------------------------------------------------- |
| `pkgs/core`                           | AGPL-3.0-or-later | [LICENSE](./pkgs/core/LICENSE)                                         |
| `pkgs/migrations`                     | AGPL-3.0-or-later | [LICENSE](./pkgs/migrations/LICENSE)                                   |
| `pkgs/web`                            | AGPL-3.0-or-later | [LICENSE](./pkgs/web/LICENSE)                                          |
| `pkgs/desktop`                        | AGPL-3.0-or-later | [LICENSE](./pkgs/desktop/LICENSE)                                      |
| `pkgs/partyserver-collab-server`         | AGPL-3.0-or-later | [LICENSE](./pkgs/partyserver-collab-server/LICENSE)                       |
| `pkgs/syrup`                          | MIT               | [LICENSE](./pkgs/syrup/LICENSE)                                        |
| `pkgs/tauri-plugin-query-local-fonts` | MIT               | [LICENSE](./pkgs/tauri-plugin-query-local-fonts/LICENSE)               |
| `pkgs/avif-hdr`                       | BSD-2-Clause      | [LICENSE](./pkgs/avif-hdr/LICENSE)、[PATENTS](./pkgs/avif-hdr/PATENTS) |

パッケージに含まれる第三者のコードと素材には、それぞれの条件が適用されます。条件は、対象のファイルのそばに書いてあります。
