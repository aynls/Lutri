# Nano Banana 3 其他能力评估

2026-12-12 核对。已接入的参数见 [Nano Banana 3 API](Nano-Banana-3.md)。下文只讨论后续选择。

## 视觉感知图的使用边界

[Google 视觉感知](https://ai.google.dev/gemini-api/docs/image-generation#promptable-dense-visual-perception) 的深度图和相机空间法线图适合景深、重光照及三维素材制作。Lutri 保存模型输出的 RGB 图片，沿用图库的原件导出。不同模型调用给出的深度估计可有差异，暂不把颜色换算为定量测距结果或自动改变法线轴向。

## 暂缓视频与 PDF 输入

[fal 视频生图](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/video-to-image&expand=openapi-3.0) 支持视频文件或 YouTube 链接，[编辑接口](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/edit&expand=openapi-3.0) 还支持 PDF。[Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 提供 `inputs.referenceVideos`。拍摄参考、分镜提取和品牌手册可从中受益，但会涉及文件预览、体积限制、上传和历史重用。建议先明确素材管理需求。

[OpenRouter 当前端点](https://openrouter.ai/api/v1/images/models/google/gemini-nano-banana-3/endpoints) 未列出上述专用任务参数，不能直接透传其他渠道的字段。
