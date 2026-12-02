# Kling Image 4.0 × Comfy Router

Lutri 组合 ID 为 `kling-image-4.0:comfy`。在设置中为 Comfy Router 保存工作区 API Key。Lutri 用 `X-API-Key` 鉴权，并以本次提交 ID 作为 `Idempotency-Key`。队列功能需要在 Comfy 工作区创建的 Key。

## 请求与结果

向 `https://api.comfy.org/v2/models/kling/{模型}/requests` POST。普通图片使用 `kling-image-4.0`，长图使用 `kling-long-image-4.0`。保存 `request_id` 后 GET 同一队列路径下的 `/{request_id}`，待任务完成后读取 `data[].outputs[]` 中的图片 URL。

| 输出类型 | 请求字段 |
| --- | --- |
| 独立出图 | `settings.result_type: "single"`，`n` 可选 1–9，默认 1。 |
| 组图 | `settings.result_type: "series"`，`series_amount` 可选 2–10，留空时发送 `"auto"`。按响应顺序保存整组。 |
| 商品详情页 | `settings.skill: "ecommerce"`，添加 1–3 张商品图。可选 `settings.length` 为 `short`、`medium` 或 `long`，默认 `medium`。 |
| 网页 | `settings.skill: "webpage"`。可选主体图和风格图链接分别以 `subject_refer_image` 和 `style_refer_image` 传入，可在提示词中用 `@subject_image` 和 `@style_image` 引用。 |

普通出图和组图支持 2K、4K、8K 与自动或固定宽高比。长图支持 1K、2K，每个任务返回一张完整长图。

`contents` 依次放入提示词和参考图。普通图片最多 10 张参考图，各图的 `id` 是 `image_1`、`image_2` 等，提示词中的标记随顺序编译为 `@image_1`、`@image_2`。传送的参考图使用 JPEG 或 PNG，每边至少 300 像素，宽高比介于 2:5 和 5:2，每张最大 30 MB。Comfy Router 另有 100 MiB 请求体上限，包含 Base64 数据。

Lutri 按最终文本计算提示词预算。普通图片使用 50,000 ASCII／21,000 非 ASCII 字符，长图使用 166,000 ASCII／71,000 非 ASCII 字符。混合文本中，两类字符各自占用预算的比例相加，最高为 100%。

[普通图片](https://docs.comfy.org/development/comfy-router/models/kling/kling-image-4-0/code) · [长图](https://docs.comfy.org/development/comfy-router/models/kling/kling-long-image-4-0/code) · [队列](https://docs.comfy.org/development/comfy-router/queue) · [限制](https://docs.comfy.org/development/comfy-router/limitations)
