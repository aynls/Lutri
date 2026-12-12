# Nano Banana 3 渠道与能力评估

2026-12-12 核对。具体请求参数和输入顺序见 [Nano Banana 3 API](Nano-Banana-3.md)。

## 渠道选择

五个渠道均提供普通生图、参考图编辑和透明背景。下表列出 Lutri 提供的专用操作。“按行”表示每个非空行指定一个目标。感知图包括实例分割图、深度图和法线图。

| 渠道 | 编辑蒙版 | 对象分割 | 分层 PSD | 分层 SVG | 云端超分 | 感知图 |
| --- | --- | --- | --- | --- | --- | --- |
| Google 含 Batch | 支持 | 按行 | 支持 | 支持 | 1–14 张 | 支持 |
| Comfy Router | — | 按行 | 支持 | 支持 | — | 支持 |
| fal | 支持 | 按行，最多 10 个 | 支持 | 支持 | 1–14 张 | 支持 |
| Runware | 支持 | 单个 | 支持 | 1K、2K | 单张 | 支持 |
| OpenRouter | — | 单个 | — | — | — | — |

需要可编辑的位图图层时，选择图层拆分。模型返回补全背景和透明前景，Lutri 将它们合成为 PNG 并写入 PSD。需要可单独放置的素材时，选择对象分割。需要对原图局部重绘时，先生成实例分割图，再在原图的蒙版编辑器点选实例。

## 验证范围

- Comfy Router 和 Runware 已用同一张三物体图片验证透明对象提取、框选引导、四层拆分与三类感知图，也验证了 SVG 原件保存。Comfy Router 返回的内嵌图片与托管图片均可读取。Runware 已验证实例选区编辑和 1K → 2K → 8K 超分。
- [Comfy 的请求定义](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json) 含 `UPSCALE`，纯图片请求仍返回 HTTP 400。待接口实测成功后再开放。Google、fal 的请求已按公开接口定义校验，尚未完成线上生图验证。OpenRouter 实测返回 HTTP 403。
- 原生分层组件用六层 8192×8192 图片验证了 PSD 输出。逐层通道与源图一致，合成通道同导出的 PNG 一致。测试数据为合成样例，不表示供应商每次均能返回指定层数。
- 在仓库根目录运行 `node --test tests/nano-banana-3.test.mjs` 与 `cargo test --locked --lib --manifest-path src-tauri/Cargo.toml` 可复查本地接口与组件用例。两者均不提交生图任务。

## 视觉感知图的使用边界

[Google 视觉感知](https://ai.google.dev/gemini-api/docs/image-generation#promptable-dense-visual-perception) 的深度图和相机空间法线图适合景深、重光照及三维素材制作。Lutri 保存模型输出的 RGB 图片，沿用图库的原件导出。不同模型调用给出的深度估计可有差异，暂不把颜色换算为定量测距结果或自动改变法线轴向。

## 暂缓视频与 PDF 输入

[fal 视频生图](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/video-to-image&expand=openapi-3.0) 支持视频文件或 YouTube 链接，[编辑接口](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/edit&expand=openapi-3.0) 还支持 PDF。[Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 提供 `inputs.referenceVideos`。拍摄参考、分镜提取和品牌手册可从中受益，但会涉及文件预览、体积限制、上传和历史重用。建议先明确素材管理需求。

[OpenRouter 当前端点](https://openrouter.ai/api/v1/images/models/google/gemini-nano-banana-3/endpoints) 未列出上述专用任务参数，不能直接透传其他渠道的字段。
