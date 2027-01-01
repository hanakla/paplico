# Release Notes

## [Unreleased]

## [27.1.0] - 2027-01-02

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

🎍 Happy new year!

- 🎉 **Transform Again / 「変形の繰り返し」を追加**

  Press `Cmd+D` (`Ctrl+D` on Windows) or choose `Edit` → `Transform Again` to repeat the last move, rotation, resize, flip, skew or reflection on the selected objects. Hold `Alt` while dragging to move, rotate or reflect a copy, then press `Cmd+D` to place more copies with the same step.

  `Cmd+D`（Windowsでは `Ctrl+D`）または「編集」メニューの「変形の繰り返し」で、直前の移動・回転・拡大縮小・反転・スキューを、選択中のオブジェクトに繰り返し適用できるようになりました。
  `Alt` キーを押しながら移動・回転・リフレクトして複製したあとに繰り返すと、同じ変化量で複製を並べられるようになりました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix cancelling an `Alt`+drag move with the Select Tool or the Path Edit Tool leaving a copy behind at the original position.
  選択ツールとパス編集ツールで `Alt` キーを押しながらの移動を途中でキャンセルすると、元の位置に複製が残る問題を修正しました。
- 🛠️ Fix the Skew Tool skewing flipped objects against the drag when they are also rotated or skewed.
  反転してから回転・スキューしたオブジェクトが、スキューツールでドラッグと逆に傾く問題を修正しました。
- 🛠️ Fix the rotation handle and the skew bars appearing on the opposite side of flipped objects that are also rotated or skewed.
  反転してから回転・スキューしたオブジェクトで、回転ハンドルとスキューのバーが反対側に表示される問題を修正しました。
- 🛠️ Fix the Gradient Tool showing its handles away from the gradient on flipped, rotated or skewed objects.
  反転・回転・スキューしたオブジェクトで、グラデーションツールのハンドルがグラデーションとずれた位置に表示される問題を修正しました。
- 🛠️ Fix a flipped grid repeat shrinking when you pull its range or spacing handles outward.
  反転したグリッドリピートで、範囲や間隔のハンドルを外側に引くと縮む問題を修正しました。
- 🛠️ Fix single characters of a flipped text rotating and skewing against the drag.
  反転したテキストで、文字タッチの回転・スキューがドラッグと逆になる問題を修正しました。
- 🛠️ Fix the handles you pull out of a vertex with Alt+drag going the wrong way on flipped or rotated paths, in the path tool and the path edit tool.
  パスツールとパス編集ツールで、反転・回転したパスの頂点をAlt+ドラッグすると、ハンドルがドラッグと違う向きに伸びる問題を修正しました。

## [26.12.11] - 2026-12-31

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix the eyedropper removing the fill of the selected objects when the object you click gets its fill from an appearance preset.
  塗りにアピアランスプリセットを使っているオブジェクトをスポイトでクリックすると、選択中のオブジェクトの塗りが消える問題を修正しました。
- 🛠️ Fix the eyedropper copying a gradient in a different direction from the rotated or flipped object you click.
  回転・反転したオブジェクトをスポイトでクリックすると、グラデーションが違う向きでコピーされる問題を修正しました。
- 🛠️ Fix the eyedropper picking the color of an object inside a group instead of the fill of the group that covers it.
  グループの塗りをスポイトでクリックすると、塗りに隠れている中のオブジェクトの色を取る問題を修正しました。
- 🛠️ Fix the eyedropper changing locked objects.
  スポイトがロック中のオブジェクトの見た目も変える問題を修正しました。
- 🛠️ Fix the eyedropper changing the order of the fill and stroke when some of its copy targets are off.
  スポイトの「コピー対象」の一部をオフにしていると、塗りと線の重なる順番が変わる問題を修正しました。

## [26.12.10] - 2026-12-30

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- ⚡️ **Progress while connecting devices / 「他の端末とつなぐ」の受信状況を表示**
  `Connect Other Devices` now shows how much of the canvas has arrived, its size and the transfer speed.

  「他の端末とつなぐ」で、キャンバスの受信の割合・容量・速度が表示されるようになりました。

- ⚡️ **Improved the experience of the 3D scene tool / 3Dシーンツールの体験を改善しました**
  Turn the camera with the new view ball, or set it with numbers in the panel. Double-click a 3D scene to edit the objects inside without changing how the scene appears on the canvas.

  新しい視点ボールやパネルの数値で、カメラを動かせるようになりました。
  3Dシーンをダブルクリックすると、キャンバスに写る構図を変えずに中の物体を編集できるようになりました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix the icon of the line drawing button of a 3D scene being hard to see while it is on.
  3Dシーンの線画抽出がオンの時に、ボタンのアイコンが見えにくい問題を修正しました。
- 🛠️ Fix a 3D scene turning against the direction you drag it in.
  3Dシーンをドラッグすると、ドラッグと逆の向きに回る問題を修正しました。
- 🛠️ Fix a drag that starts on an object of a 3D scene not turning the camera.
  3Dシーンの物体の上からドラッグすると、カメラが回らない問題を修正しました。
- 🛠️ Fix shadows on the ground showing through the objects in front of them in the line drawing of a 3D scene.
  3Dシーンの線画で、物体の裏にある影が透けて見える問題を修正しました。
- 🛠️ Fix jagged and uneven outlines in the line drawing of a 3D scene.
  3Dシーンの線画で、輪郭線がギザギザになったり、太さがばらついたりする問題を修正しました。
- 🛠️ Fix `Connect Other Devices` giving up on a large canvas while it was still arriving.
  「他の端末とつなぐ」で、大きいキャンバスの受信中に接続が打ち切られる不具合を修正しました。

## [26.12.9] - 2026-12-30

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- 🎉 **GGX shading for 3D shapes / 3Dのシェーディングに「GGX」を追加**<br/>
  The highlight of a 3D shape now spreads with Roughness and takes on the color of the material with Metalness.

  3Dの図形で、「粗さ」に合わせてハイライトが広がり、「金属度」に合わせて素材の色が付く「GGX」を選べるようになりました。

- ⚡️ **Faster document history / ドキュメントの履歴の表示を高速化**<br/>
  The history of a document now shows up sooner in the in-app document list.

  「アプリ内のドキュメント」で、ドキュメントの履歴が早く表示されるようになりました。

- ⚡️ **A grip on the Split View divider / 「分割ビュー」の境目につまみを追加**<br/>
  The divider between the two canvases now shows the same grip as the panels.

  2つのキャンバスの境目に、パネルと同じつまみが表示されるようになりました。

- ⚡️ **More glass-like refraction / 3Dのガラスの屈折を本物らしく**<br/>
  The rim of a glass 3D shape now bends what lies beneath it more strongly. Glass in existing documents will look different.

  ガラスにした3Dの図形で、縁に近いほど下の絵が強く歪むようになりました。<br />
  これまでに作ったファイルのガラスも見た目が変わります。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix a dialog closing when you click outside it to come back from another app.<br/>
  別のアプリから戻るときにダイアログの外側をクリックすると、ダイアログが閉じてしまう問題を修正しました。
- 🛠️ Fix the in-app document list saying that a document has no history while the history was still loading.<br/>
  「アプリ内のドキュメント」で、ドキュメントの履歴の読み込みが終わる前に、履歴がないと表示される問題を修正しました。
- 🛠️ Fix glass 3D shapes shrinking what lies beneath them sideways while magnifying it vertically.<br/>
  ガラスにした3Dの図形で、下の絵が縦に拡大され、横に縮んで見える問題を修正しました。
- 🛠️ Fix a layer dragged onto a layer folder landing beside it or in another folder.<br/>
  レイヤーをレイヤーフォルダにドラッグしても、フォルダの隣や別のフォルダに入ってしまう問題を修正しました。
- 🛠️ Fix a sharp corner near the end of a brush stroke being rounded when Stabilization is on.<br/>
  「手ブレ補正」を使ってブラシで描いた線で、描き終わりに近い鋭い角が丸まってしまう問題を修正しました。

## [26.12.8] - 2026-12-28

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- ⚡️ **Smoother editing in large documents / 描いたものが多いファイルの編集が軽く**

  Editing objects, showing and hiding them, and changing the opacity or blend mode of a layer no longer stall in documents with tens of thousands of objects.

  描いたものが数万個あるファイルでも、編集や表示の切り替え、レイヤーの不透明度や描画モードの変更で引っかかりにくくなりました。

- ⚡️ **Faster Frost Glass / 「すりガラス」のあるファイルの表示が軽く**

  Documents that use Frost Glass no longer stall when many objects are on screen.

  効果「すりガラス」を使ったファイルで、たくさんのものが画面に映っていても表示が引っかかりにくくなりました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix the canvas not coming back after the graphics device was reset.
  グラフィックス機能がリセットされたあと、キャンバスの表示が戻らないことがある問題を修正しました。

## [26.12.7] - 2026-12-25

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- ⚡️ **Type effect values beyond the slider / 効果の数値をスライダーより大きく指定**

  The number inputs of effects now accept values past the end of their slider.

  効果の数値を直接入力するとき、スライダーの端を超える値も指定できるようになりました。

#### 💡 Improvements / 使い心地

- ⚡️ **Performance may be better / パフォーマンスが良くなったかもしれません**

  Opening, panning, zooming and drawing may feel faster, especially in documents with a lot of elements.

  ファイルを開くとき、表示の移動や拡大縮小、線を描くときの動作が軽くなったかもしれません。
  描いたものが多いファイルほど違いを感じやすいかも(勘)

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix an image staying hidden when it finished loading while you were editing.
  編集中に読み込みが終わった画像が、表示されないまま残ることがある問題を修正しました。
- 🛠️ Fix linked text boxes with effects not updating when the text before them changes.
  連結したテキストに効果をかけていると、前のテキストを変えても表示が更新されない問題を修正しました。
- 🛠️ Fix Pixel Sort and Glitch looking different depending on the zoom. Pixel Sort now shows the same picture as the exported image.
  「ピクセルソート」と「グリッチ」の見た目が、表示倍率によって変わる問題を修正しました。「ピクセルソート」は、書き出した画像と同じ見た目で表示されます。
- 🛠️ Fix parts of a long 3D shape staying on screen when you edit it after turning it.
  回転させた細長い立体を編集すると、前の絵の一部が画面に残る問題を修正しました。

## [26.12.6] - 2026-12-19

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- ⚡️ **Path Union on groups & richer Compound Paths / グループのパスユニオン対応と複合パスの強化**
  Path Union now combines shapes across a group and adds a Minus Back mode, and Compound Paths keep multiple fills and strokes with their own opacity, blend modes, and effects as well as nested compound paths.

  「パスユニオン」をグループ全体にかけて図形同士を合体・型抜きできるようになり、「背面で型抜き」モードも追加しました。
  複合パスでも複数の塗りや線・個別の不透明度や描画モード・塗りごとの効果・複合パス同士の入れ子に対応しました。

- ⚡️ **Select within current layer in Path Edit / 頂点編集ツールでも現在のレイヤー内で選択**
  The "Select within current layer" option is now available in the Path Edit tool too, sharing its toggle with the Select tool.

  頂点編集ツールでも「現在のレイヤー内で選択」が使えるようになりました（選択ツールと設定を共有します）。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix locked guides still being selectable with the Path Edit tool or through groups and repeats.
  ガイドをロックしていても、頂点編集ツールでの選択やグループ・リピート経由で選択できてしまう問題を修正しました。
- 🛠️ Fix rounded corners disappearing when combining shapes with Path Union or reversing path direction.
  パスユニオンでの図形結合時やパスの方向反転時に、頂点の角丸が消えてしまう問題を修正しました。
- 🛠️ Fix Path Union freezing or dropping parts of a shape when curved outlines meet at the same angle or at a sharp spike.
  パスユニオンで曲線どうしが同じ角度で接する箇所や尖った角がある図形を結合したとき、動作が止まったり一部が欠けたりする問題を修正しました。

## [26.12.5] - 2026-12-17

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- ⚡️ **Live strokes across connected canvases / 描いている途中の線のリアルタイム表示**

  Strokes and shapes now appear as they are being drawn in shared rooms and Connect Other Devices, instead of only after the pen lifts.

  共有ルームや「他の端末とつなぐ」で、ペンを離す前でも描いている途中の線や図形がその場で見えるようになりました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix the app freezing during auto-save or file save before the "Auto-saving…" / "Saving…" notice appears on screen.
  自動保存やファイルへの上書き保存が始まったときに、「自動保存しています…」「保存中…」の表示が出る前に画面が固まってしまう問題を修正しました。

## [26.12.4] - 2026-12-16

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- 🎉 **Outline View / アウトライン表示**
  Switch to Outline View from the View menu to inspect raw paths, text, images, meshes, and masks color-coded by object type without fills or effects in the way.

  「ビュー」メニューに「アウトライン表示」を追加しました。
  塗りや効果を除いた元のパス・テキスト・画像枠・メッシュ格子・マスクを、オブジェクトの種類ごとに色分けして確認できるようになりました。

- ⚡️ **Connect Other Devices & Companion / 他の端末とつなぐ・コンパニオン**
  Devices connected through Connect Other Devices or Companion now talk directly to each other over WebRTC, and the list of your account's devices now shows which document each device has open.

  「他の端末とつなぐ」と「コンパニオン」で、WebRTC接続を使って端末どうしが直接やり取りできるようになりました。
  また、同じアカウントの端末の一覧に、それぞれの端末が開いているドキュメントの名前が出るようになりました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix fills and strokes on a group not appearing on text objects inside the group.
  グループに設定した塗りや線が、グループ内のテキストに表示されない問題を修正しました。

## [26.12.3] - 2026-12-15

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### ✨ Highlights / ハイライト

- 🎉 **Image corner radius / 画像の角丸**

  Round the corners of an image directly without a clipping mask — drag each corner's radius and curvature handles in the Path Edit tool, or enter a uniform radius in the Transform section.

  クリッピングマスクを使わずに画像の角を直接丸められるようになりました。
  パス編集ツールで丸みとカーブを調整できるほか、「変形」から指定することも出来ます。

## [26.12.2] - 2026-12-14

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix canceling Adjust Colors without moving a slider undoing the previous edit, and dragging its sliders sending unfinished color changes to other devices.
  「色調補正」を開いてスライダーを動かさずにキャンセルすると直前の操作が取り消されてしまう問題と、スライダーを動かしている途中の色が他の端末へ送られてしまう問題を修正しました。

- 🛠️ Fix filters being unable to move into another appearance or outside an appearance by dragging in the Appearance panel.
  アピアランスパネルでフィルターをドラッグしたとき、別のアピアランスの中やアピアランスの外へ移動できない問題を修正しました。

- 🛠️ Fix a brief freeze when pasting cut or copied objects on iPad.
  iPadで切り取り・コピーしたオブジェクトをペーストするときに一瞬固まる問題を修正しました。

- 🛠️ Fix Export Image and its artboard previews getting stuck in Chrome and on Windows until the window is resized.
  ChromeやWindows版で「画像に書き出し」のプレビュー表示や書き出しが、ウィンドウのサイズを変えるまで終わらなくなる問題を修正しました。

## [26.12.1] - 2026-12-12

🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ

### 💡 Improvements / 使い心地

- ⚡️ **Windows title bar / Windowsのタイトルバー**
  The Windows app now integrates the title bar into the menu bar.

  Windows版でタイトルバーをなくし、メニューバーと一体化しました。

### 🛠️ Fixes / 不具合修正

- 🛠️ Fix opening a document with a timelapse failing and leaving the home screen stuck open over the loaded canvas.
  タイムラプス付きのドキュメントを開くとエラーになり、裏で開いたキャンバスの上にホーム画面が残って閉じられなくなる問題を修正しました。

- 🛠️ Fix reconnecting in Connect Other Devices reporting reconnected even when the sharing device was gone, dropping edits made during a brief disconnect, or ending the session immediately on a short drop on the sharing device.
  「他の端末とつなぐ」で再接続したとき、共有元の端末がすでに終了していても再接続できた表示のままになる問題、切断中の編集が共有元に反映されない問題、共有元の通信が一瞬切れただけで即座に切断されてしまう問題を修正しました。

- 🛠️ Fix disconnecting from Connect Other Devices while signed in immediately starting a new sharing session instead of staying disconnected.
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
