# FLUX 3.1 Image（Comfy Router）

Lutri 使用 `POST https://api.comfy.org/v2/models/bfl/flux-3.1-image`，以 `Authorization: Bearer` 发送 Comfy API 密钥，以提交 ID 作为 `Idempotency-Key`，同步读取 `result.sample`。

- `mode` 为 `quality`（默认）或 `fast`。两档均支持文生图、多图编辑、`mask` 和 `bounding_boxes`。
- 指定 `resolution` 档位（Lutri 默认 `1MP`）或成对的 `width`、`height`。`resolution: auto` 和 `resolution: match_first_image` 会返回 400。`aspect_ratio: match_first_image` 可保持首图宽高比。
- `hd`、`fhd`、`qhd`、`uhd` 使用 BFL 视频尺寸档位。区域预览采用对应的 16:9 画布，选择 `9:16` 时使用竖向画布。
- 最多发送 10 张 `images`，每张最多 20 MB。蒙版作用在首图，白色可编辑，黑色保留，带蒙版时最多发送 9 张输入图。Router 另有 100 MiB 的请求体上限。
- 区域框的坐标和图片索引使用 BFL 格式。删除元素时省略 `tgt_bbox`，符合 Router 的数组字段 Schema。
- 支持 `grounding` 的 `off`、`auto` 和 `force`，以及 `jpeg`／`png` 输出。Lutri 按 BFL 的 Schema 将审核等级限制在 0–6，实际可用等级受账户批准范围限制。版本为 `latest`，可附带 `user`。

[Comfy Router 模型 API](https://docs.comfy.org/development/comfy-router/models/black-forest-labs/flux-3-1-image/code) · [请求上限](https://docs.comfy.org/development/comfy-router/limitations)
