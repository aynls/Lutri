# Nano Banana 3 其他能力评估

2026-12-12 核对。已接入的参数见 [Nano Banana 3 API](Nano-Banana-3.md)。下文只讨论后续选择。

## 优先扩展分层 SVG

海报、图标和排版稿常需要改字、换配色或移动元素。PNG 分层能保留画布位置，SVG 还能保留可编辑文字和图形分组。Lutri 已有 SVG 原件保存、栅格预览和图库展示能力，Runware 也已提供 SVG 格式选项。建议把其余渠道统一到输出格式选择器。一次生成在图库中保留一份 SVG 原件，预览图与原件关联，避免算成两次创作。

- [Google](https://ai.google.dev/gemini-api/docs/image-generation#svg-layering) 使用 `generation_config.image_config.task = svg_layering`，从 `model_output` 按 MIME 分离 SVG 和 PNG。仅单轮，不带搜索工具和上一轮 ID。
- [Comfy](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json) 使用 `imageConfig.task = SVG_LAYERING`，原文在 `toolCall.args.svg_code`，需要专门解析。
- [fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/svg-layering&expand=openapi-3.0) 使用独立路径 `/svg-layering`，返回 `svg` 和可选的 `preview_image`。建议优先接入，文件返回方式与现有图库最接近。
- [Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 使用 `outputFormat = SVG`，限 1K、2K，不带蒙版或搜索。

## 用实例分割色图辅助蒙版

对象分割直接产出透明素材。实例分割为每个实例赋予不同颜色，更适合从一堆重复物体里选几件做局部修改。建议放在蒙版编辑器内，点击颜色选取实例，可累加、反选和手工修边，再导出与原图同尺寸的黑白蒙版。保留原图和源图绑定，检查色图与原图的空间对齐，避免缩放插值混入新颜色。

[Google 稠密视觉感知](https://ai.google.dev/gemini-api/docs/image-generation#promptable-dense-visual-perception) 通过指令生成无损 PNG。[fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/dense-perception&expand=openapi-3.0) 提供 `/dense-perception`，其中 `task = instance_segmentation` 可搭配 `target` 指定类别。另两项 `metric_depth` 和 `surface_normals` 适合景深、重光照和三维素材制作。深度图是编码后的估计值，法线在相机空间，接入前应先定义解码和导出方式。建议暂缓这两项。

## 云端超分单独设计

可从图库或创作结果发起。保留本地模型的离线流程，云端任务明确显示目标档位、供应商和上传行为。请求前按输入尺寸判断可用档位，结果展示实际像素。生成式增强可能重建纹理，适合插画和概念稿。

- [Google](https://ai.google.dev/gemini-api/docs/image-generation#direct-upsampling) 使用 `task = upscale`。可传 1–14 张图，也可引用上一轮结果。禁止文本、比例和搜索。2K、4K、8K 是目标档位，实际倍率受输入尺寸限制。1K 输入不能一步放大到 8K，不应自动串联两次计费调用。
- [fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/upsample&expand=openapi-3.0) 使用 `/upsample`，传 1–14 张 `image_urls`。[Comfy](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json) 声明 `imageConfig.task = UPSCALE`。[Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 使用 `settings.task = upscale`，限单图，不传提示词、搜索、背景或蒙版。

## 暂缓视频与 PDF 输入

[fal 视频生图](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/video-to-image&expand=openapi-3.0) 支持视频文件或 YouTube 链接，[编辑接口](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/edit&expand=openapi-3.0) 还支持 PDF。[Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 提供 `inputs.referenceVideos`。拍摄参考、分镜提取和品牌手册可从中受益，但会涉及文件预览、体积限制、上传和历史重用。建议先明确素材管理需求。

[OpenRouter 当前端点](https://openrouter.ai/api/v1/images/models/google/gemini-nano-banana-3/endpoints) 未列出上述专用任务参数，不能直接透传其他渠道的字段。
