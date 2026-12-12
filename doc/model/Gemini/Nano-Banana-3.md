# Nano Banana 3

2026-12-12 核对。Lutri 使用统一模型 ID `gemini-nano-banana-3`。五个渠道均可文生图或按顺序传入最多 14 张参考图。支持 1K、2K、4K、8K 和 14 种比例（1:1、2:3、3:2、3:4、4:3、4:5、5:4、9:16、16:9、21:9、1:4、4:1、1:8、8:1）。背景可选自动、透明或不透明。思考强度有 minimal、medium、high 三档，仅在接口支持时发送。

创作页通过“任务”切换生成或编辑、图层拆分、对象分割、分层 SVG、云端超分、实例分割图、深度图和法线图。MCP 的 `get_model` 通过 `capabilities.imageTasks` 给出当前渠道的互斥任务、对应参数值和提示词要求。专用任务按界面顺序发送图片，不套用生成或编辑模式的指令。切换任务不会清除已填写的提示词、图片和蒙版。如存在不支持的蒙版，提交前需移除它。

`operation` 表示任务类型，`field` 和 `value` 表示当前渠道实际需要的参数。进入 Google Batch 时沿用当前任务，包括将 Runware 的 `outputFormat=SVG` 映射为 `svg_layering=true`。在图库中选择“编辑”会回到生成或编辑任务，并将选中的图片用作底图。

Google、fal、Runware 的蒙版使用与底图同尺寸的 PNG，白色编辑、黑色保留。至少选择一个编辑像素。底图是发送的第一张图。Google 要求底图在 512×512 至 2K 的像素预算内，宽高比不超过 8:1。

图片按 [Gemini 输入格式](https://ai.google.dev/gemini-api/docs/image-understanding#supported-formats) 准备。分层 SVG 用作图片输入时，按发送尺寸渲染为 PNG 副本，图库保留可编辑的 SVG 原件。只有 `viewBox` 或使用百分比宽高时，按图库记录的画布尺寸计算比例。

普通请求、结果查询和 Google Batch 单行响应达到 4 MiB 时，桌面端先将内嵌图片解码到本地暂存目录，再把引用传入界面。此阈值仅决定传输方式。下载失败时保留任务仍在引用的文件。Comfy 返回的思考过程图片不作为成品或图层。

对象分割与云端超分在请求结束时核对返回数量。结果不足时保留已有图片，并显示实收数和预期数。供应商已结束且没有图片时报告失败。查询中断仍可查询原任务。

## Google

[模型规格](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3) · [图像生成和编辑](https://ai.google.dev/gemini-api/docs/image-generation) · [Batch](https://ai.google.dev/gemini-api/docs/batch-api) · [REST 字段](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta)

`POST https://generativelanguage.googleapis.com/v1beta/interactions`，使用 `x-goog-api-key` 和 `Api-Revision: 2026-05-20`。

```json
{
  "model": "gemini-nano-banana-3",
  "input": [{ "type": "text", "text": "A blue teapot" }],
  "response_format": { "type": "image", "aspect_ratio": "1:1", "image_size": "1K", "background": "transparent", "mime_type": "image/png" },
  "generation_config": { "thinking_level": "medium" }
}
```

- 图片使用 `type: image`、`mime_type`、Base64 `data`。蒙版追加在参考图之后，底图和蒙版通过 `annotations[].type = image_metadata` 的 `reference_type` 分别标为 `base_image`、`mask`。
- 可传 `previous_interaction_id`。搜索工具 `google_search` 的 `search_types` 可选 `web_search`、`image_search` 或两者。透明背景需 PNG 或省略 MIME，普通输出也支持 JPEG。取 `steps` 中 `model_output` 的图片。
- [Interactions 状态](https://ai.google.dev/api/interactions-api) 为 `in_progress` 时等待完整响应。`incomplete`、`requires_action`、`requires_continuation` 会停止轮询并提示结果不完整，保留已返回的图片，不自动创建新请求。
- 批处理使用 `models/gemini-nano-banana-3:batchGenerateContent`，沿用 [Google Batch 公共流程](Nano-Banana-API.md)。不支持上一轮 ID 和输出 MIME。使用 `generationConfig.imageConfig` 下的 `aspectRatio`、`imageSize` 和大写 `background`，思考强度为 `thinkingConfig.thinkingLevel`。图片使用 `inlineData`，底图、蒙版的 `imageMetadata.referenceType` 为 `BASE_IMAGE`、`MASK`。图片搜索使用 `googleSearch.searchTypes.imageSearch`，可并列 `webSearch`。

## Comfy Router

[Router Schema](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json)

`POST https://api.comfy.org/v2/models/vertexai/gemini-nano-banana-pro-3`，Bearer 鉴权。路径包含 `pro`。请求将提示词和 `inlineData` 顺序放入 `contents[0].parts`。系统指令使用 `systemInstruction.parts[].text`，`generationConfig.responseModalities` 为 `["IMAGE"]`。比例、分辨率、背景和思考强度同 Google Batch。自定义宽高编译为 `imageSize: "1536x1024"` 这样的字符串，不再传比例和档位，面积上限 2048²，最大比例 8:1。可在 `imageConfig.imageOutputOptions.mimeType` 指定 PNG 或 JPEG，透明背景使用 PNG。开启 `uploadImagesToStorage` 时也需同时处理返回的 `fileData.fileUri` 和 `inlineData`。

## OpenRouter

[Image API 端点](https://openrouter.ai/api/v1/images/models/google/gemini-nano-banana-3/endpoints)

`POST https://openrouter.ai/api/v1/images`，Bearer 鉴权。传 `model: google/gemini-nano-banana-3`、`prompt`，可选 `aspect_ratio`、`resolution`、`background`。每次一张。参考图写入 `input_references[].image_url.url`，类型为 `image_url`。读取 `data[].b64_json` 和 `media_type`。

## fal

[生成 schema](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3&expand=openapi-3.0) · [编辑 schema](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/edit&expand=openapi-3.0)

`POST https://queue.fal.run/google/nano-banana-3`，Key 鉴权。有图追加 `/edit`，传 `image_urls` 和可选 `mask_url`。沿用 fal 队列并读取 `images[].url`。

- `prompt` 长度 3–50000。可选 `system_prompt`、`seed`、`thinking_level`、`enable_web_search`、`enable_image_search`、`safety_tolerance`（字符串 1–6）。
- `aspect_ratio` 额外支持 auto。可选 `resolution`、`background`、`num_images`（1–4）、`limit_generations`、`sync_mode`。输出 `output_format` 为 png、jpeg 或 webp，透明背景要求 png（默认）。

## Runware

[模型参数和尺寸表](https://runware.ai/docs/models/google-gemini-nano-banana-3)

`POST https://api.runware.ai/v1`，Bearer 鉴权。使用异步 `imageInference`，模型为 `google:gemini-nano-banana@3`。按原 `taskUUID` 用 `getResponse` 查询 `imageURL`。

- `positivePrompt` 长度 3–45000，`numberResults` 为 1–20。图片和蒙版分别放入 `inputs.referenceImages`、`inputs.maskImage`，单文件最多 20 MB。
- 无比例时传 `resolution`，默认 1K。指定比例时按官方表换算成 `width`、`height`，省略 `resolution`。普通位图可自定义两边各 512–2048 像素。
- `settings` 包含可选的 `systemPrompt`、`background`、`thinkingLevel`、`webSearch`、`imageSearch`、`safetyTolerance`（high、medium、low、none、off）。
- `outputFormat` 可选 JPG、PNG、WEBP、SVG。透明背景未选格式时发送 PNG。SVG 和蒙版限 1K、2K 预设，SVG 不能配合搜索或蒙版。

视频和 PDF 暂不作为参考素材，见[其他能力评估](Nano-Banana-3-Assessment.md)。

## 图层拆分

[Google 分层说明](https://ai.google.dev/gemini-api/docs/image-generation#layer-decomposition) · [fal 分层契约](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/layer-decomposition&expand=openapi-3.0) · [Runware 输出](https://runware.ai/docs/models/google-gemini-nano-banana-3)

开启 `layer_decomposition` 后，提供一张源图和输出目录。可用提示词描述分组，`num_layers` 取 3–6（默认 4，含背景）。不使用蒙版、透明背景强制选项或多图数量。建议选择与源图一致的宽高比。模型可能重绘背景，实际图层数以返回为准，多个输出可能分别计费。

需要指定每层内容时，开启“每行一层”即 `layer_list=true`。提示词填写 3–6 个非空行，首行为补全后的背景，其余按从后到前的顺序写前景。此时行数决定层数。MCP 通过 `promptRequiredWhen` 标出这项条件。若实际层数一致，导出的 PSD 按堆叠顺序用每行文字命名。若层数不同则保留原有命名，不猜测对应关系。

- Google（含 Batch）、Comfy 和 Runware 通过提示词要求按堆叠顺序返回补全后的背景、保持原位置和比例的透明前景。默认使用 high 思考强度。普通请求指定 PNG，Google Batch 不传输出 MIME。Google 和 Comfy 按图片响应顺序读取。Runware 主图为底层，其余图层读取 `outputs.layers[].url` 和 `zIndex`。
- fal 使用 `POST https://queue.fal.run/google/nano-banana-3/layer-decomposition`。发送 `image_url`、`num_layers`、可选 `prompt` 及分辨率、比例、思考强度、种子、审核容忍度和内嵌结果设置。逐层指定时使用 [`layers` 数组](https://fal.ai/models/google/nano-banana-3/layer-decomposition/api)，省略 `num_layers` 和 `prompt`。按 `layers[].url` 顺序读取。
- 每组按一个创作结果交付。全画布图层采用归一化范围 `[0,0,1000,1000]`，尺寸必须相同，按原像素导出。支持最高 8192² 像素的画布，在指定目录下生成 `Lutri-<结果 ID>/composite.png` 和 `layers.psd`。8K 方图六层的未压缩 PSD 约 1.88 GB。OpenRouter 端点只声明单图输出，不提供此选项。

## 对象分割

[Google 对象分割](https://ai.google.dev/gemini-api/docs/image-generation#object-segmentation) · [fal 分割契约](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/segment&expand=openapi-3.0)

开启 `object_segmentation` 后，图 1 是原图，提示词每个非空行描述一个目标。可开启 `marked_image`，图 2 必须是带有圈选、箭头等标注的副本，用于消除歧义。添加一张原图后也可在创作页点击“框选对象”，在原图副本绘制红框并自动作为图 2 添加。原图保持不变。使用标注图时可留空提示词，提取标注指向的单个对象。专用任务始终按原图、标注图的顺序发送。标注图仅作引导，不能同时使用编辑蒙版或图层拆分。

MCP 的 `imageTasks` 用 `minReferences`、`maxReferences` 标明各任务输入范围。对象分割仅在开启标注时接收第 2 张图。`maxObjects` 标明每次分割允许的最大目标数，未声明时 Lutri 不额外限制行数。

- `placement` 可选 `original`（默认，保留原位和比例）和 `centered`（居中）。每个目标预期一张透明抠图，在创作结果中独立保存。模型返回的数量和边缘质量可能受输入影响。
- fal 使用 `POST https://queue.fal.run/google/nano-banana-3/segment`，传 `image_url`、按行拆出的 `objects`（最多 10 项，仅提供标注时省略）、`placement`、可选 `marked_image_url`。可选项还有 `aspect_ratio`、`resolution`、`thinking_level`、`seed`、`sync_mode`、`safety_tolerance`。读取 `images[].url`。
- Google（含 Batch）与 Comfy 使用透明背景和分对象指令，按行请求多张 PNG。Runware 和 OpenRouter 使用透明背景和单对象指令，Lutri 每个请求限一个目标。Runware 指定 PNG。OpenRouter 不发送未声明的格式参数。四个渠道均不发送 fal 的专用字段。

## 分层 SVG

创作页选择“分层 SVG”。一张设计稿只保存 SVG 原件，PNG 渲染图不计入成品。原件可能引用外部字体。若系统缺少相同字体，本地预览与供应商渲染可能有差异。任务支持文字和可选的参考图，不带蒙版、背景、搜索或上一轮交互。

- [Google](https://ai.google.dev/gemini-api/docs/image-generation#svg-layering) 使用 `svg_layering=true`，发送 `generation_config.image_config.task=svg_layering` 和 `response_modalities=["text","image"]`。按 `model_output` 的 MIME 类型选择 SVG。Google Batch 发送 `generationConfig.imageConfig.task=SVG_LAYERING`。
- [Comfy Router](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json) 同样使用 `svg_layering=true`，请求 `SVG_LAYERING` 和 `["TEXT","IMAGE"]`。优先取最终 `image/svg+xml` 文件。仅返回绘制过程时按 [Comfy 官方节点](https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_api_nodes/nodes_gemini.py) 读取最后一次有效的 `toolCall.args.svg_code`。
- [fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/svg-layering&expand=openapi-3.0) 使用 `svg_layering=true`，调用 `/svg-layering`，输入 `prompt` 和可选的 `image_urls`，读取 `svg.url`。
- [Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 直接使用 `outputFormat=SVG`，限 1K 和 2K。

## 云端超分

在创作页选择“云端超分”，或传入 `upscale=true`。与本地超分独立。仅传入图片，保留宽高比，无提示词、蒙版、搜索、思考强度或背景。目标 `resolution` 可选 2K（默认）、4K、8K。按输入顺序每图返回一个结果。目标档位不保证固定边长，倍率由模型依据输入尺寸决定。

- [Google](https://ai.google.dev/gemini-api/docs/image-generation#direct-upsampling-rules) 接收 1–14 张图片，使用 `generation_config.image_config.task=upscale`，Google Batch 使用 `generationConfig.imageConfig.task=UPSCALE`。此处仅接入本次选择的图片，不续接上一轮。
- [fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/upsample&expand=openapi-3.0) 调用 `/upsample`，发送 1–14 个 `image_urls`、目标分辨率及可选格式、审核和内嵌结果设置。
- [Runware](https://runware.ai/docs/models/google-gemini-nano-banana-3) 发送单张 `inputs.referenceImages`、`settings.task=upscale` 和 `resolution`，不发送 `positivePrompt`、宽高或数量。实测由 1024×1024 得到 2048×2048，再以该结果为输入得到 8192×8192。
- [Comfy Router 契约](https://docs.comfy.org/router-schemas/vertexai/gemini-nano-banana-pro-3.json) 列出 `UPSCALE`，2026-12-12 实测 2K 和 4K 的纯图片请求均返回 HTTP 400，提示不支持系统指令。省略系统指令仍能复现，暂不提供入口。OpenRouter 没有声明该任务。

按准备后的发送副本验证边长 16–16384 px，总像素不超过 8192²，长宽比不超过 8:1。8K 需要按两边分别向上取整计算的 32×32 分块数超过 2048。Google 的模型规则也接受长边至少 4096 px 的输入。若图片过小，先选择 2K，再对结果单独执行 8K。

## 实例分割图、深度图和法线图

[Google 视觉感知说明](https://ai.google.dev/gemini-api/docs/image-generation#promptable-dense-visual-perception) 描述三种 RGB 图。每次仅输入一张原图并返回一张图。三种任务互斥，不带蒙版、搜索、输出宽高比、背景或普通生成数量。建议使用高思考强度。

- `instance_segmentation=true` 生成实例分割图，每个实例使用不同纯色，背景为黑色。提示词可填写目标类别，留空时识别前景物体。与直接生成透明素材的对象分割分开。
- `metric_depth=true` 生成彩色深度估计图。提示词可指定如何理解透明物体等细节。颜色表达模型估计的距离，不能作为测量数据。
- `surface_normals=true` 生成相机坐标系下的 RGB 法线图，提示词可说明忽略哪些表面细节。

[fal](https://api.fal.ai/v1/models?endpoint_id=google/nano-banana-3/dense-perception&expand=openapi-3.0) 使用专用 `/dense-perception`，传 `image_url` 和同名 `task`。实例分割的提示词映射到 `target`（最多 5000 字符），其他两项映射到 `prompt`。结果取 `image.url`。

Google、Comfy Router、Runware 使用模型指令和 PNG 输出，默认思考强度为 high。Google Batch 使用相同指令，批接口没有独立的 MIME 类型选项。Comfy Router 和 Runware 均实测取得三种 1024×1024 PNG。OpenRouter 当前图像端点缺少无损输出设置，未提供这三项任务。

### 在蒙版编辑器中选取实例

生成实例分割图后，切回支持蒙版的生成或编辑任务，将同一张原图用作底图。打开蒙版编辑器，点击“选取实例”，点选需要编辑的对象，再次点击取消。可切换同一原图的分割结果，也可撤销、重做或使用画笔修改。

编辑器仅列出当前底图对应且已保存的实例图，按最近任务优先排列。实例图以最近邻采样对齐底图，按点击处的 RGB 颜色选取相近色块。若模型为不同物体分配近似颜色，可能一起选中。确认后沿用原有的同尺寸黑白蒙版导出流程。不会在生成结果上覆盖或修补原图。
