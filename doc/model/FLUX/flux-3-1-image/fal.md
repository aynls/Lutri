# FLUX 3.1 Image（fal）

Lutri 使用 `https://queue.fal.run` 和 `Authorization: Key`。按生成模式及是否携带参考图选择路径。提交后轮询队列，结果位于 `images[].url`。

| 模式            | 文生图                                        | 有参考图时                                 |
| --------------- | --------------------------------------------- | ------------------------------------------ |
| Quality（默认） | `blackforestlabs/flux-3.1/text-to-image`      | `blackforestlabs/flux-3.1/edit-image`      |
| Fast            | `blackforestlabs/flux-3.1/fast/text-to-image` | `blackforestlabs/flux-3.1/fast/edit-image` |

- 四条路径均接受 `prompt`、`aspect_ratio`、`resolution`、`bounding_boxes`、`enable_prompt_expansion`、`safety_tolerance`、`output_format`、`sync_mode` 和 `version`。`resolution` 为 `1k`（默认）、`2k` 或 `4k`，输出为 `jpeg` 或 `png`。
- 编辑路径使用有序的 `image_urls`，最多 10 张。每张图短边至少 256 像素，超过 4 MP 的输入会按比例缩小。编辑路径的定位能力由区域框提供。
- 最多 32 个 `bounding_boxes`。使用 0–1 坐标对象。`box` 用于放置新元素，`source_image_index`（从 0 开始）配合 `source_box` 和 `target_box` 用于编辑已有元素。省略 `target_box` 表示删除。每个区域携带 `description`，最长 500 字符。

[fal 模型目录](https://fal.ai/explore/black-forest-labs) · [Quality 编辑 API](https://fal.ai/models/blackforestlabs/flux-3.1/edit-image/api) · [Fast 编辑 API](https://fal.ai/models/blackforestlabs/flux-3.1/fast/edit-image/api)
