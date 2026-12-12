[English](README.md) · [简体中文](README-sc.md) · 日本語

# Lutri

> 一枚の良い絵は、一つの善行に等しいものであるべきだ。

—— フィンセント・ファン・ゴッホ、[アルベール・オーリエへの手紙](https://www.webexhibits.org/vangogh/letter/20/626a.htm)

---

*Every model. Its full potential.* 🖼️

Lutri は、クリエイターのためのデスクトップ AI 画像生成ワークベンチです。多彩な画像生成モデルとプロバイダーを集め、それぞれのモデルと API に合わせて個別に対応。プロンプト Writer で一つのアイデアからさまざまな表現を探り、内蔵のローカル超解像モデルで細部を磨けます。

**12 のモデルシリーズ · 16 のプロバイダー · 複数の AI 作家によるプロンプト Writer · 4 つのローカル超解像モデル**

![Lutri — Every model. Its full potential.](public/readme/banner.png)
![Lutri の画像生成画面](public/readme/readme-screen-shot.png)

## 多彩なモデル、一つひとつの API に合わせた設計

モデルには、それぞれ得意な表現や機能があります。Lutri は「モデル × プロバイダー」の組み合わせごとに、入力コントロール、パラメーターの範囲と既定値、参照画像の役割、生成・編集の処理経路、実際の API リクエストまで個別に対応しています。

| モデルシリーズ | 対応モデル |
| --- | --- |
| **FLUX** | FLUX 3.1 Image、FLUX 3 Image、FLUX 3 Image Klein |
| **GPT Image** | GPT Image 2.6 Flare、GPT Image 2.6 Sunburst、GPT Image 2.5 Flare、GPT Image 2.5 Sunburst |
| **Nano Banana / Gemini** | Nano Banana 3、Nano Banana 2.1、Nano Banana 2、Nano Banana 2 Lite、Nano Banana Pro |
| **Seedream** | Seedream 5.5、Seedream 5 Pro、Seedream 5 Lite、Seedream 5 Flash |
| **Qwen Image** | Qwen Image 3.0、Qwen Image 3.0-pro、Qwen Image 2.1-pro、Qwen Image 2.1-turbo |
| **Grok** | Grok Imagine Image 2.0 |
| **MAI Image** | MAI Image 2.6、MAI Image 2.5 |
| **Muse** | Muse Image |
| **Recraft** | Recraft v4.1、Recraft v4.1 pro、Recraft v4.1 utility、Recraft v4.1 utility pro、Recraft V4.1 Flash V2、Recraft v4 styles、Recraft v4 styles pro<br>**SVG:** Recraft V4 Vector、Recraft V4 Pro Vector、Recraft V4.1 Vector、Recraft V4.1 Pro Vector、Recraft V4 Styles Vector、Recraft V4 Styles Pro Vector |
| **Ideogram** | Ideogram 4.6（公式 API）、Ideogram 4.5、Ideogram 4.0 |
| **MiniMax** | MiniMax H3-Image、MiniMax H3-Image HighSpeed |
| **Kling** | Kling Image 4.0（Runware、fal、Comfy Router、Kling AI 公式）、ネイティブ 8K と順序付き画像セットに対応 |

### プロバイダー

以下のプロバイダーとルーティングサービスに対応しています。普段の使い方、必要なモデル、利用中のアカウントに合わせて選べます。

**Black Forest Labs · OpenAI · Google · xAI · Meta · Recraft · Ideogram · QwenCloud · Volcengine · BytePlus · fal · OpenRouter · Runware · Comfy Router · MiniMax · Kling AI**

## プロンプト Writer ✒️

一つのアイデアから、さまざまな画面が生まれます。プロンプト Writer では、複数の LLM が同じ制作意図をもとに、それぞれのプロンプトを作成します。構図、光、スタイル、細部の表現を比べ、気に入った方向で制作を続けられます。

- **複数の作家が、それぞれの表現で。** 複数の言語モデルを設定して同じ入力から異なる案を作成できます。同じモデルで複数回試すこともできます。
- **経験を執筆ガイドラインに。** FLUX、GPT Image、Nano Banana、Qwen、Seedream などのプロンプトガイドラインと、文字組みのガイドラインを内蔵。自分の Markdown ファイルも読み込めるので、作風やプロジェクトの要件を蓄積できます。
- **表現を選んで、制作を続ける。** 個別の結果を再生成したり、選んだプロンプトを画像生成画面に戻したりできます。

Writer では OpenAI 互換の言語モデルサービスを独立して設定でき、使い慣れた AI 作家を選べます。

<!-- Writer のスクリーンショット：一つのアイデアから生まれた複数のプロンプト -->

## ローカル超解像 🔍

**第一印象の驚きから、細部の満足まで。**

Lutri は、写真、汎用画像、アニメ、イラストに対応する 4 つの超解像モデルを内蔵しています。モデルはアプリに同梱され、処理はローカルで完結するため、この工程で画像をアップロードしたり、クラウドの画像生成 API を呼び出したりする必要はありません。

| 内蔵モデル | 主な用途 |
| --- | --- |
| **Real-ESRGAN General** | 日常の写真や汎用画像向け。処理速度と GPU メモリ使用量のバランスがよく、一括処理にも適しています。使用モデルは `realesr-general-x4v3` です。 |
| **Real-ESRGAN x4plus** | 写真、風景、質感の豊かな画像向け。低解像度画像の質感や細部を改善します。 |
| **Real-ESRGAN x4plus Anime** | アニメ、イラストなどの描画画像向け。アニメの表現に最適化されています。 |
| **Real-CUGAN Pro** | アニメやイラスト向け。画像に合わせて、ノイズ除去なし・控えめ・強めを選べます。 |

単一画像と一括処理に対応し、画像ごとの進行状況を表示します。処理後は比較スライダーで元画像と結果を見比べ、気に入った仕上がりをエクスポートしたり、ギャラリーに保存したりできます。

Real-ESRGAN シリーズは 1×・2×・3×・4×、Real-CUGAN Pro は 2×・3× の出力に対応しています。GPU 推論には Vulkan 対応のグラフィックスドライバーが必要です。

<!-- 超解像の処理前後を比較：同じ画像の細部を表示 -->

## 一度の生成から、続いていく創作へ 🎨

使いやすいワークベンチは、試した後のことも支えます。

**まとめて試す。** 一度に複数の生成リクエストを送信し、画像生成画面で結果を確認できます。リクエストごとに複数枚を生成できるモデルでは、その枚数も設定できます。

**アイデアが生まれた場所に戻る。** 履歴は生成記録をバッチ単位で保存します。パラメーターと利用可能な参照画像を復元し、以前の試行を次の制作の出発点にできます。

**素材を、自分のコレクションへ。** 生成結果と参照素材をギャラリーで管理。お気に入りやカスタムボードで整理し、画像生成や超解像に再利用できます。

**AI アシスタントも制作に参加。** 内蔵のローカル MCP サーバーを通じて、モデルの照会、通常の制作やクラウドバッチの送信、ID・ボード・タグ・モデルによる画像の検索、過去のタスク結果の取得を行えます。

**デスクトップで、心地よく。** 中国語・英語・日本語に対応。ライト、ダーク、システムに合わせるテーマを選べます。

## 一つのアイデアから始めよう 💡

1. 設定で、利用するプロバイダーの API キーを登録します。
2. モデルを選び、アイデアを書いたり、参照画像を追加したりします。
3. そのまま生成するか、まず Writer でさまざまな表現を探ります。
4. 気に入った結果をお気に入りに登録し、ローカル超解像で仕上げます。

クラウドでの画像生成と Writer は、設定したサービスを利用し、料金は各プロバイダーから請求されます。ローカル超解像にクラウド API のクレジットは不要です。

**次の、残しておきたい一枚は、ここから。**

---

## 開発とビルド

開発には Node.js 24 以降、npm、Rust が必要です。

```sh
npm ci
npm run dev       # フロントエンド開発
npm run app:dev   # デスクトップアプリ開発
npm run app:build # 現在のプラットフォーム向けのアプリパッケージをビルド
npm run typecheck
npm run format
npm run format:check
```

### サービスの設定

設定でプロバイダーのキーを保存した後、画像生成画面でモデルとプロバイダーを選びます。各組み合わせには、専用のフィールド、制約、リクエスト組み立て処理があります。Writer では OpenAI 互換モデルを別途設定します。エンドポイントには、必要に応じて `/v1` などを含むベースパスを指定し、`/chat/completions` は含めません。

設定で Streamable HTTP または stdio を有効にし、対応する設定をクライアントにコピーしてください。どちらも Lutri の起動中に利用でき、個別に有効にできます。Streamable HTTP はループバックアドレスでのみ待ち受けます。stdio はローカルのプロセス間通信を使い、無効にするとすべての stdio 接続が切断されます。Agent は編集中の下書きとは独立して制作を送信し、お気に入りやボード内の画像を検索し、ギャラリー外の画像を含む保存済みタスク結果を取得できます。パラメーター、リクエスト ID、利用手順は [MCP ツールリファレンス](doc/mcp.md) を参照してください。

### ローカル超解像とプラットフォーム別ビルド

ローカル超解像には NCNN と Real-ESRGAN、Real-CUGAN モデルを使用します。GPU 推論では、Windows x64 と Linux x64 はシステムの Vulkan ドライバーを、Apple Silicon は同梱の MoltenVK を使用します。関連ライセンスは `src-tauri/resources/upscale` にあります。

### macOS（Apple Silicon）

Lutri の動作には macOS 14 以降が必要です。`.dmg` を開き、Lutri を「アプリケーション」にドラッグしてください。

Apple Silicon Mac でビルドするには、Xcode Command Line Tools、CMake、Python 3.10 以降が必要です。初めてデスクトップアプリを開発用に起動するか、リリース用にビルドする前に、NCNN のビルドスクリプトを実行します。

```sh
bash scripts/build-macos-ncnn.sh
npm run app:build -- --target aarch64-apple-darwin
python3 -m venv src-tauri/target/macos-packaging
source src-tauri/target/macos-packaging/bin/activate
python -m pip install dmgbuild==1.6.7
bundle=src-tauri/target/aarch64-apple-darwin/release/bundle
version=$(node -p "require('./package.json').version")
python scripts/build-macos-dmg.py "$bundle/macos/Lutri.app" "$bundle/dmg/Lutri_${version}_aarch64.dmg"
```

リリースのワークフローでは既定でアドホック署名を使用します。初回起動時に macOS で手動の許可が必要な場合があります。一般配布向けの Developer ID 署名と公証を有効にするには、GitHub Actions のシークレット `APPLE_CERTIFICATE`（Base64 でエンコードした Developer ID Application の `.p12`）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_PASSWORD`（アプリ用パスワード）、`APPLE_TEAM_ID` を設定してください。
