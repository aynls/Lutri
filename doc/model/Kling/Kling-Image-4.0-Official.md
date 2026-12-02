# Kling Image 4.0 × 可灵官方

Lutri 组合 ID 为 `kling-image-4.0:kling`。在设置的 Kling AI 栏选择 API 地区并保存该地区开发者平台的 API Key。国际站使用 `https://api-singapore.klingai.com`，中国大陆站使用 `https://api-beijing.klingai.com`。请求通过 `Authorization: Bearer` 鉴权。[国际站 API Key](https://kling.ai/dev/api-key) · [中国大陆站 API Key](https://klingai.com/dev/api-key)

## 输出类型

| 输出类型 | API 路径 | 请求字段 |
| --- | --- | --- |
| 独立出图 | `/image-generation/kling-4.0` | `settings.result_type: "single"`，`n` 可选 1–9，默认 1。 |
| 组图 | `/image-generation/kling-4.0` | `settings.result_type: "series"`，`series_amount` 可选 2–10，留空时发送 `"auto"`。按响应顺序保存整组。 |
| 商品详情页 | `/long-image-generation/kling-4.0` | `settings.skill: "ecommerce"`，添加 1–3 张商品图。可选 `settings.length` 为 `short`、`medium` 或 `long`，默认 `medium`。 |
| 网页 | `/long-image-generation/kling-4.0` | `settings.skill: "webpage"`。可选主体图和风格图链接分别以 `subject_refer_image` 和 `style_refer_image` 传入，可在提示词中用 `@subject_image` 和 `@style_image` 引用。 |

普通出图和组图支持 2K、4K、8K 与自动或固定宽高比。长图支持 1K、2K，每个任务返回一张完整长图。

`contents` 依次放入提示词和参考图。普通图片最多 10 张参考图，提示词中的图片标记随图片顺序编译为 `@image_1`、`@image_2`。传送的参考图使用 JPEG 或 PNG，每边至少 300 像素，宽高比介于 2:5 和 5:2，每张最大 30 MB。

提示词预算按最终文本计算。普通图片使用 50,000 ASCII／21,000 非 ASCII 字符，长图使用 166,000 ASCII／71,000 非 ASCII 字符。混合文本中，两类字符各自占用预算的比例相加，最高为 100%。

## 任务查询

Lutri 提交前保存本次提交的 `options.external_task_id`。供应商确认后，以返回的 `data.id` 查询 `GET /tasks?task_ids={id}`。提交响应无法确认时，继续获取结果使用 `GET /tasks?external_task_ids={id}` 查找原尝试。查询地址保留提交时的地区。任务成功后按 `data[].outputs[]` 顺序读取图片 URL。

[鉴权](https://kling.ai/document-api/apiReference/commonInfo) · [普通图片与任务查询](https://kling.ai/document-api/api/image/4-0/image-generation) · [长图](https://kling.ai/document-api/api/image/4-0/long-image-generation) · [错误码](https://kling.ai/document-api/api/get-started/error-codes)
