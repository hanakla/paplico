# Release Notes

## [Unreleased]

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

- ⚡️ **Locked layers / レイヤーのロック**

  Trying to draw on a locked layer now shows "The layer is locked" in the middle of the canvas.

  ロックされたレイヤーに描こうとしたとき、キャンバスの中央に「レイヤーがロックされています」と出るようになりました。

- ⚡️ **Eyedropper / スポイト**

  The eyedropper and the pen tool's long-press pick the color you see on the canvas, including 3D scenes and the artboard paper.

  スポイトとペンツールの長押しで、3Dシーンやアートボードの用紙も含めて、キャンバスに見えている色をそのまま拾えるようになりました。

### 🛠️ Fixes / 不具合修正

- Fix the canvas staying blank on macOS after the GPU was reset, with exports failing too.

  macOS で GPU がリセットされたあと、キャンバスが真っ白のまま戻らず、書き出しもできなくなる問題を修正しました。

- Fix a stroke drawn inside a group you are editing looking faded until you finished it.

  編集中のグループの中で線を描いているあいだ、その線が薄く表示される問題を修正しました。

- Fix the path edit tool selecting the whole group when you click an image or text inside it.

  パス編集ツールでグループの中の画像やテキストをクリックすると、グループ全体が選ばれてしまう問題を修正しました。

- Fix a clipped image keeping its old shape after you changed the clip path's corner radius.

  クリップパスの角丸を変えても、クリップされた画像が前の形のまま切り抜かれていた問題を修正しました。
