# Ideogram 4.6 × 官方 API

Lutri 组合 ID 为 `ideogram-4.6:ideogram`。从创作方式选择「生成」或「编辑」。编辑时先选原图，再选择「常规编辑」或「精确编辑」。Lutri 按原图 ID 重排请求中的图片和提示词引用，蒙版始终关联原图 ID。「自动」模式有图时以第一张为原图进行常规编辑，无图时生成。

## 请求与结果

Lutri 发送 `Api-Key` 认证头，向 `https://api.ideogram.ai/v2/image` 下的相应路径发起 POST 请求。

| 操作 | 路径 | 请求体 |
| --- | --- | --- |
| 生成 | `/generate/ideogram-4-6` | JSON。 |
| 常规编辑 | `/generate/ideogram-4-6` | Multipart。原图和参考图依次重复使用 `images`。 |
| 精确编辑 | `/precise-edit/ideogram-4-6` | Multipart。原图使用 `image`，其余图片按顺序重复使用 `reference_images`。 |

请求设置 `async: true`。服务端返回 `generation_id`，Lutri 轮询 `GET /v2/generations/{generation_id}` 并保存 `data[].url`。供应商拦截且没有图片链接的条目会显示为失败。

两种编辑都支持 JPEG、PNG 和 WebP，可传原图加最多 4 张参考图。使用 `mask` 时最多再传 3 张参考图。蒙版须与提交的原图尺寸相同，同时包含标记编辑区的黑色和标记保留区的白色。常规编辑单个文件最大 25 MB，输入图宽高比介于 1:6 和 6:1。精确编辑单个文件最大 50 MB，原图最多 67,108,864 像素。

Lutri 按缩放后的蒙版像素判断编辑区和保留区，并在提交前拦截整张选中、整张未选中或编辑区超出显式 `context_window` 的蒙版。

| 字段 | 用法 |
| --- | --- |
| `prompt` | 必填，1–10,000 字符。支持自然语言或 Ideogram 结构化 JSON 文本。 |
| `size` | 生成或无蒙版的常规编辑可用。支持 `auto`、`auto_2k`、`auto_4k`、`WIDTHxHEIGHT`，有原图时也可用 `source`。使用蒙版的常规编辑按原图尺寸输出。 |
| `background` | 生成和常规编辑支持 `auto`、`transparent`、`opaque`，默认 `auto`。 |
| `magic_prompt` | 生成和常规编辑支持 `auto`、`on`、`off`，默认 `auto`。 |
| `quality` | `very_low`、`low`、`medium`、`high`，默认 `medium`。 |
| `seed` | 可选整数，范围 0–2,147,483,647。 |
| `num_images` | 可选整数，范围 1–8，默认 1。 |
| `enable_copyright_detection` | 可选布尔值，启用生成结果的版权检测。 |

显式输出尺寸的两边至少 256 像素并且为 32 的倍数，最大边长 8,192 像素、面积不超过 4,096 × 4,096 像素，宽高比介于 1:6 和 6:1。`very_low` 时最大边长 4,608 像素、面积不超过 2,048 × 2,048 像素，并且不支持 `auto_4k`。

## 精确编辑区域

精确编辑通过 `context_window` 指定上下文区域。`none` 编辑整张图。默认 `auto` 在有蒙版时根据蒙版确定区域，无蒙版时按整图编辑。也可填写 `y_min,x_min,y_max,x_max`，按实际提交的原图像素填写，从左上角开始计数，右边界和下边界为开区间。

显式区域须在原图内，宽高各至少 256 像素，宽高比介于 1:6 和 6:1，面积不超过 4,096 × 4,096 像素。若使用蒙版，编辑区须落在此区域内。`very_low` 将区域面积上限降至 2,048 × 2,048 像素，并将边长限制在 4,608 像素。

当区内编辑成功时，结果保留原图尺寸和区域外像素。整图编辑的面积上限为 4,096 × 4,096 像素，超出时服务端缩小输出。`very_low` 使用上述 2K 面积上限。`auto` 找不到能包住蒙版的区域时，服务端回退到整图编辑。

[官方生成 API](https://developer.ideogram.ai/v2/api-reference/images/generate/ideogram-4-6) · [官方精确编辑 API](https://developer.ideogram.ai/v2/api-reference/images/precise-edit/ideogram-4-6) · [轮询 API](https://developer.ideogram.ai/api-reference/generations/get-generation)
