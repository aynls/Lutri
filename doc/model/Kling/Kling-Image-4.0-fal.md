# Kling Image 4.0 × fal

Lutri 组合 ID 为 `kling-image-4.0:fal`。在设置中保存 fal API Key 后，通过 `Authorization: Key` 提交到 `https://queue.fal.run`。应用保存队列返回的任务 ID、状态和结果地址，以便继续获取原任务结果。

## 输出类型

| 输出类型 | API 路径 | 参数 |
| --- | --- | --- |
| 独立出图 | `kling/v4/text-to-image` 或 `kling/v4/image-to-image` | 有参考图时使用图生图。发送 `result_type: "single"`，`num_images` 可选 1–9，默认 1。 |
| 组图 | 同独立出图 | 发送 `result_type: "series"`，`series_amount` 可选 2–10，留空时发送 `"auto"`。按响应顺序保存整组。 |
| 商品详情页 | `kling/v4/long-image` | 发送 `skill: "ecommerce"`，添加 1–3 张商品图。可选 `length: "short"`、`"medium"` 或 `"long"`，默认 `"medium"`。 |
| 网页 | `kling/v4/long-image` | 发送 `skill: "webpage"`。可选主体图链接和风格图链接分别写入 `subject_image_url` 和 `style_image_url`。提示词可用 `@SubjectImage` 和 `@StyleImage` 引用。 |

普通出图和组图支持 2K、4K、8K 与自动或固定宽高比。长图支持 1K、2K，每个任务返回一张完整长图。普通图生图和长图结果分别读取 `images[].url` 和 `image.url`。

参考图按当前顺序写入 `image_urls`，提示词引用编译为 `@Image1` 等标记。普通图生图最多 10 张参考图。参考图至少 300 × 300 像素，宽高比介于 2:5 和 5:2，每张最大 30 MiB。提示词按发送文本计数，普通出图最多 50,000 字符，长图最多 166,000 字符。普通模式在 8–10 张参考图时使用 10,000 ASCII／4,200 非 ASCII 的混合预算。

[文生图](https://fal.ai/models/kling/v4/text-to-image/api) · [图生图](https://fal.ai/models/kling/v4/image-to-image/api) · [长图](https://fal.ai/models/kling/v4/long-image/api) · [队列](https://fal.ai/docs/documentation/model-apis/inference/queue)
