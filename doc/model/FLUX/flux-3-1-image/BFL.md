# FLUX 3.1 Image（Black Forest Labs）

Lutri 使用 `POST https://api.bfl.ai/v1/flux-3.1-image`，以 `x-key` 发送 BFL API 密钥。服务返回 `id` 和 `polling_url`。使用相同的密钥轮询，状态为 `Ready` 时下载 `result.sample`。

| 字段                                  | 用途与限制                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `prompt`、`images`                    | 文生图只传提示词。参考生成或编辑最多传 10 张有序图片，每张最多 20 MB。                                       |
| `mode`                                | `quality`（默认）或 `fast`，两档使用相同的能力。                                                             |
| `resolution`、`aspect_ratio`          | 支持 `auto`、固定档位和 `match_first_image`。将两个字段都设为 `match_first_image` 可保持发送时首图的尺寸。   |
| `width`、`height`                     | 精确像素尺寸，覆盖分辨率和宽高比。两边均至少 177 像素，总面积为 250,000–16,822,272 像素，长短边比最多为 8。  |
| `mask`                                | 白色可编辑，黑色保留，蒙版与首图同宽高比。使用蒙版时最多传 9 张输入图。                                      |
| `bounding_boxes`                      | 最多 32 个框，坐标按 `[上, 左, 下, 右]` 归一化到 0–1。                                                       |
| `grounding`、`output_format`          | 联网搜索为 `off`（默认）、`auto`、`force`。输出为 `jpeg`（默认）或 `png`。                                   |
| `safety_tolerance`、`version`、`user` | 容忍度默认 2，API 接受 0–6，未获审核策略批准的组织上限为 4。版本为 `latest`，可附带最多 256 字符的用户标识。 |

`hd`、`fhd`、`qhd`、`uhd` 对应 1280×720、1920×1080、2560×1440、3840×2160。将 `aspect_ratio` 设为 `9:16` 可使用竖向尺寸。区域预览采用对应的画布尺寸。

无输入图时，区域用 `bbox` 定位。编辑时用 `from: "ref_image_0"` 指向首图，`src_bbox` 和 `tgt_bbox` 分别表示操作前后的区域。新增元素使用 `from: "target"` 和 `tgt_bbox`。删除元素时将 `tgt_bbox` 设为 `null`。提示词中用 `<区域名>` 引用对应的区域。

[BFL API 参考](https://docs.bfl.ai/api-reference/utility/generate-an-image-with-flux-3-1) · [实时 OpenAPI](https://api.bfl.ai/openapi.json) · [尺寸与轮询](https://docs.bfl.ai/flux_3_1/flux31_image_overview) · [蒙版](https://docs.bfl.ai/flux_3_1/flux31_image_edit) · [区域框](https://docs.bfl.ai/flux_3_1/flux31_image_bounding_boxes)
