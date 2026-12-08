# FLUX 3.1 Image（OpenRouter）

Lutri 使用 `POST https://openrouter.ai/api/v1/images`，以 `Authorization: Bearer` 发送 OpenRouter API 密钥。`model` 为 `black-forest-labs/flux-3-1-image`，单次返回一张图片，结果位于 `data[].b64_json`。

- `quality: low` 对应 Fast，`quality: high` 对应 Quality（默认）。`resolution` 支持 `1K`、`1.5K`、`2K`、`2.5K`、`3.5K`、`4K`。支持 `aspect_ratio` 和 JPEG／PNG 输出。
- 参考图依序传入 `input_references` 的 `image_url` 项，最多 10 张，每张短边至少 256 像素、最多 16,777,216 像素。
- 在 `provider.options["black-forest-labs"]` 下透传 `mask`、`bounding_boxes`、`grounding`、`safety_tolerance` 和 `version`。蒙版和区域框使用 BFL 语义。蒙版绑定首图，有蒙版时最多提交 9 张输入图。
- Lutri 按 BFL 的 Schema 将 `safety_tolerance` 限制在 0–6，实际可用等级取决于上游路由。
- 使用 0–1 坐标发送区域框，支持放置、移动、保持和删除。OpenRouter 此路由提供固定分辨率档位。

[OpenRouter 模型页](https://openrouter.ai/black-forest-labs/flux-3-1-image/) · [实时端点能力](https://openrouter.ai/api/v1/images/models/black-forest-labs/flux-3-1-image/endpoints) · [BFL 区域框](https://docs.bfl.ai/flux_3_1/flux31_image_bounding_boxes)
