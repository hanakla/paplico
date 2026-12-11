# Release Notes

## [Unreleased]

### 🛠️ Fixes / 不具合修正

- Fix opening a document with a timelapse failing and leaving the home screen stuck open over the loaded canvas.

  タイムラプス付きのドキュメントを開くとエラーになり、裏で開いたキャンバスの上にホーム画面が残って閉じられなくなる問題を修正しました。

- Fix reconnecting in Connect Other Devices reporting reconnected even when the sharing device was gone, dropping edits made during a brief disconnect, or ending the session immediately on a short drop on the sharing device.

  「他の端末とつなぐ」で再接続したとき、共有元の端末がすでに終了していても再接続できた表示のままになる問題、切断中の編集が共有元に反映されない問題、共有元の通信が一瞬切れただけで即座に切断されてしまう問題を修正しました。

- Fix disconnecting from Connect Other Devices while signed in immediately starting a new sharing session instead of staying disconnected.

  サインイン中に「他の端末とつなぐ」の接続をやめても、すぐに新しい共有が始まって切断できない問題を修正しました。

## [26.12.0] - 2026-12-11

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- 🎉 **Layer folders / レイヤーフォルダ**

  Group layers into folders to keep your canvas tidy, and toggle visibility or lock a whole folder at once.

  増えたレイヤーをフォルダにまとめて整理できるようになりました。<br />
  フォルダごとの表示切り替えやロックにも対応しました。

- 🎉 **Bleed / 裁ち落とし**

  Set bleed on documents and artboards for print-ready artwork.

  ドキュメントやアートボードに、印刷・入稿用の裁ち落としを設定できるようになりました。

- ⚡️ **Home screen / ホーム画面**

  Share your canvas straight to other devices signed in to the same account — no QR code needed.

  同じアカウントでサインインしている別の端末へ、QRコードなしでそのままキャンバスを共有できるようになりました。

- ⚡️ **Connect Other Devices / 他の端末とつなぐ**

  Save files on the sharing device's side, and use fonts installed only on that device from connected devices too (when font embedding is allowed).

  共有元の端末にファイルを保存できるようになりました。<br />
  共有元にだけ入っているフォントも、つないだ端末からそのまま使えるようになりました（埋め込みが許可されているフォントのみ）。

#### 🖌️ Tools / ツール

- 🎉 **Reflect tool / リフレクトツール**

  Drag to draw an axis and flip your selection across it.

  ドラッグで引いた軸に沿って、選んだオブジェクトを反転できるようになりました。

- ⚡️ **Skew / スキュー**

  Slant multiple objects together as a single shape.

  複数のオブジェクトを、ひとつの形としてまとめて傾けられるようになりました。

- 🎉 **Position and size / 位置とサイズ**

  Enter exact numbers for the position and size of your selection.

  選んだオブジェクトの位置やサイズを、数値でぴったり指定できるようになりました。

- 🧪 **Bristle brushes / 毛筋ブラシ**

  Paint strokes split into individual bristle streaks.

  筆の毛先のように、1本の線を毛筋に分けて描けるブラシを追加しました。

#### 💡 Improvements / 使い心地

- ⚡️ **Unsaved changes / 未保存の変更**

  Paplico now asks before closing when you have unsaved work.

  未保存の変更があるまま閉じようとしたとき、確認が出るようになりました。
