# FLUX 3.1 Image（Runware）

Lutri 向 `POST https://api.runware.ai/v1` 提交含 `imageInference` 的任务数组，鉴权为 `Authorization: Bearer`。`model` 为 `bfl:flux@3.1-image`，`deliveryMethod` 为 `async`。按 `taskUUID` 查询结果并下载 `imageURL`。

| 字段                                                              | 用途与限制                                                                                                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `positivePrompt`、`inputs.referenceImages`                        | 提示词和有序参考图。最多 10 张，每张短边至少 128 像素，最多 20 MP 和 20 MB。                                                                                              |
| `inputs.maskImage`                                                | 首图蒙版，白色可编辑，黑色保留，参考图上限降为 9 张。蒙版及自定义输出的宽高比须与首图相差不超过 3%。                                                                      |
| `settings.mode`、`settings.grounding`、`settings.safetyTolerance` | `quality`（默认）或 `fast`。联网搜索为 `off`、`auto` 或 `force`。审核容忍度为 0–4。                                                                                       |
| `settings.boundingBoxes`                                          | 最多 32 个区域，使用整数 `[上, 左, 下, 右]` 和 0–1000 刻度。`referenceIndex` 从 0 开始。用 `sourceBox` 和 `targetBox` 表示移动或保留，令 `targetBox` 为 `null` 表示删除。 |
| `resolution` 或 `width`、`height`                                 | 预设为 `auto`、`1K`、`1.5K`、`2K`、`2.5K`、`3.5K`、`4K`。宽高必须成对，跨度为 177–11600 像素，总面积为 250,000–16,822,272 像素，长短边比最多为 8。                        |
| `numberResults`、`outputFormat`、`outputQuality`                  | 每次 1–20 张，输出为 `JPG`、`PNG` 或 `WEBP`，压缩质量为 20–99。                                                                                                           |

采用分辨率档位时，首图宽高比须在 1:8 到 8:1 之间。省略 `resolution` 和精确宽高时，Runware 使用 `1K`，同样适用此限制。

[Runware 模型 API](https://runware.ai/docs/models/bfl-flux-3-1-image)
