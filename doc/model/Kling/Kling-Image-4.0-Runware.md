# Kling Image 4.0 × Runware

Lutri 组合 ID 为 `kling-image-4.0:runware`。文生图、参考图生成和编辑均使用 Runware 的 `klingai:kling-image@4.0`。

## 请求与结果

Lutri 使用 Runware 密钥，以 `Authorization: Bearer` 认证，向 `https://api.runware.ai/v1` POST JSON 任务数组。每个任务使用 `taskType: "imageInference"`、独立的 `taskUUID`、`deliveryMethod: "async"` 和 `outputType: "URL"`。提交后用同一个 `taskUUID` 轮询 `getResponse`，按 `data[].imageURL` 保存图片。

| 输出类型 | 请求字段 |
| --- | --- |
| 独立出图 | `numberResults` 可选 1–20，默认 1。 |
| 组图 | `settings.seriesLength` 可选 2–10，留空时发送 `"auto"`。Lutri 发送 `numberResults: 1`，待任务完成后按返回顺序保存整组图片。 |
| 商品详情页 | `settings.pageType: "ecommerce"`，提供 1–3 张商品图。可通过 `settings.pageLength` 选择 `short`、`medium` 或 `long`，默认 `medium`。 |
| 网页 | `settings.pageType: "webpage"`，可通过 `inputs.subjectImage` 和 `inputs.styleImage` 指定主体图和风格图。字段接受图片 URL 或 Runware 图片 ID。 |

独立出图和组图支持 2K、4K、8K，默认 2K。自动宽高比时使用 `resolution`，Runware 根据提示词或参考图选择比例。指定宽高比后，Lutri 按 Runware 的尺寸表发送对应的 `width`、`height`。两种长图模式使用 1K 或 2K，默认 1K，由模型决定页面尺寸。可选 `outputFormat` 为 `JPG`、`PNG` 或 `WEBP`，默认 `JPG`。可选 `outputQuality` 为 20–99，默认 95。

独立出图和组图最多接收 10 张参考图。Lutri 保持 `inputs.referenceImages` 的顺序，并在编译 `positivePrompt` 时将图片引用替换为 Runware 的 `<<<image_1>>>` 等标记。每张参考图至少 300 × 300 像素，宽高比介于 2:5 和 5:2，文件最大 30 MB。网页的主体图和风格图分别使用专用字段。

提示词计数以最终发送的文本为准，图片引用按替换后的标记计入。普通模式按 50,000 ASCII 或 21,000 非 ASCII 字符计算，8–10 张参考图时分别为 10,000 和 4,200，长图模式分别为 166,000 和 71,000。混合文本按各类字符占各自上限的比例之和计入。带普通参考图时总长还受 10,000 字符限制。界面计数与提交校验共用这些规则。

[Runware 模型参数与尺寸](https://runware.ai/docs/models/klingai-image-4-0) · [组图](https://runware.ai/docs/models/klingai-image-4-0/guides/image-series) · [参考图](https://runware.ai/docs/models/klingai-image-4-0/guides/reference-images) · [长图](https://runware.ai/docs/models/klingai-image-4-0/guides/product-pages-and-websites) · [任务轮询](https://runware.ai/docs/models-api/task-polling)
