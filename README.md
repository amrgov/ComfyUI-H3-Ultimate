# ComfyUI-H3-Ultimate

MiniMax H3 视频生成模型的增强节点包，为 ComfyUI 提供自定义富文本提示词编辑、画廊参考图管理和自动帧数对齐功能。

## 功能特性

### 🎬 MiniMax H3 Ultimate (V3) 节点

- **多参考图支持**：最多支持 9 张参考图，可通过节点插槽连线或画廊上传两种方式注入
- **`<Picture N>` 标签定位**：在提示词中使用 `<Picture 1>` ~ `<Picture 9>` 精确指代对应参考图，实现精准的画面控制
- **画廊 & 画布集成**：支持从 ComfyUI 画布或画廊拖入图片，自动合并为有序参考图列表
- **参考音频**：支持注入参考音频输入（`ref_audio_input`），实现音画联动
- **严格标签模式**：`strict_prompt_tags` 开关控制是否强制校验标签格式
- **灵活尺寸模式**：参考图尺寸可设为 `match`（匹配输出尺寸）或 `max`（最大边 2048px）
- **智能帧数对齐**：自动将用户指定的帧数对齐到 MiniMax H3 的 `17k+5` 规则，修正旧版"设 15 秒只出 12 秒"的问题

### 📝 MiniMax H3 独立提示词框 (V3) 节点

- 独立的多行文本输入节点，可单独编写提示词并传递给 Ultimate 节点
- 支持工作流中多处复用提示词

## 节点参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| width | Int | 1920 | 输出宽度（64–2048，步长 32） |
| height | Int | 1080 | 输出高度（64–2048，步长 32） |
| length | Int | 121 | 视频帧数（5–3600，自动对齐到 17k+5） |
| ref_image_size | Combo | match | 参考图尺寸模式：match / max / first_frame |
| number_of_images | Int | 3 | 参考图插槽数量（0–9） |
| number_of_videos | Int | 1 | 参考视频数量（0–3） |
| strict_prompt_tags | Boolean | true | 是否严格校验标签 |
| prompt | String | — | 富文本提示词 |
| ref_audio_input | Audio | — | 参考音频（可选） |
| ref_images | Image[] | — | 参考图插槽（自动增长，0–9） |

## 输出

- `positive` — Conditioning（正向条件）
- `LATENT` — 包含 `samples`（视频 latent）和 `audio_samples`（音频 latent）的字典
- `Picture 1` ~ `Picture 9` — 实际使用的参考图（用于下游节点或预览）

## 安装

### 方法一：Git Clone

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/amrgov/amrgov.git ComfyUI-H3-Ultimate
```

### 方法二：手动下载

1. 下载本仓库 ZIP 并解压
2. 将文件夹重命名为 `ComfyUI-H3-Ultimate`
3. 放入 `ComfyUI/custom_nodes/` 目录

## 依赖

- ComfyUI（需内置 MiniMax H3 节点支持，即 `comfy_extras.nodes_minimax_h3`）
- PyTorch
- Pillow
- NumPy

> 当内置 `MiniMaxH3ReferenceToVideo` 节点不可用时，会自动回退到手工注入 conditioning 的兜底路径。

## 帧数对齐说明

MiniMax H3 要求视频帧数满足 `17k + 5` 的格式（如 5, 22, 39, 56, ...）。本节点自动将输入帧数向上对齐到最近的合法值，并据此计算：

- 视频 latent 时间维：`((frames - 5) // 17) * 5 + 2`
- 音频 latent 时间维：`round(frames / 24 * 40)`

这确保了 VAE 解码端能正确还原帧数，避免了旧版公式导致的时长缩短问题。

## License

MIT