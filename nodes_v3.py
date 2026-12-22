from comfy_api.latest import ComfyExtension, io
import torch

SLOT_LIMITS = {"ref_image": 9}
DEFAULT_DURATION_SECONDS = 5.0
MIN_OUTPUT_SECONDS = 1.0
FPS = 24


def _load_manifest_images(manifest_json, gallery_json=None):
    """加载 UI 清单里的参考图，返回与清单顺序一致的 tensor 列表 [1,H,W,3]。

    前端 @ 选图时把最终顺序（连线图 -> 画布图 -> 画廊图）写进 _ref_manifest。
    只有 ref_image_* 插槽里的图会作为 tensor 传进来，画廊/画布上的图必须在这里
    从磁盘补载，否则提示词里的 <Picture 4>..<Picture 9> 没有任何图像可指代。
    """
    import json
    import os
    import folder_paths
    import numpy as np
    from PIL import Image

    raw = manifest_json or gallery_json or "[]"
    try:
        entries = json.loads(raw)
    except Exception:
        entries = []
    if not isinstance(entries, list):
        return []

    input_dir = folder_paths.get_input_directory()
    result = []
    for item in entries[:9]:
        filename = None
        if isinstance(item, str):
            filename = item
        elif isinstance(item, dict):
            filename = item.get("filename") or item.get("name")
        if not filename or not isinstance(filename, str):
            continue
        # 归一化并阻止路径穿越
        rel = filename.replace("\\", "/").lstrip("/")
        parts = [p for p in rel.split("/") if p not in ("", ".", "..")]
        if not parts:
            continue
        path = os.path.join(input_dir, *parts)
        if not os.path.isfile(path):
            path = os.path.join(input_dir, parts[-1])
        if not os.path.isfile(path):
            print(f"[H3-Ultimate V3] ref image not found on disk: {filename}")
            continue
        try:
            with Image.open(path) as im:
                arr = np.array(im.convert("RGB")).astype(np.float32) / 255.0
            result.append(torch.from_numpy(arr)[None, ...])
        except Exception as exc:
            print(f"[H3-Ultimate V3] failed to load ref image {filename}: {exc}")
    return result


def _merge_ref_images(ref_images, manifest_json, gallery_json=None):
    """插槽图在前，清单里剩余的图像在后，保证 <Picture N> 与顺序一一对应。"""
    socket_refs = []
    for key in sorted(
        (ref_images or {}).keys(),
        key=lambda k: int(k.rsplit("_", 1)[-1]) if k.rsplit("_", 1)[-1].isdigit() else 0,
    ):
        img = ref_images.get(key)
        if img is not None:
            socket_refs.append(img)

    manifest_refs = _load_manifest_images(manifest_json, gallery_json)

    merged = {}
    # 清单前 N 项通常就是插槽图（前端已去重并按此顺序写入），直接用插槽 tensor，
    # 避免同一张图重复加载成两个 <Picture>。
    for i in range(max(len(socket_refs), len(manifest_refs))):
        if i < len(socket_refs):
            merged[f"ref_image_{i}"] = socket_refs[i]
        elif i < len(manifest_refs):
            merged[f"ref_image_{i}"] = manifest_refs[i]
        else:
            break
    return merged


class MiniMaxH3UltimateV3(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3UltimateV3",
            display_name="MiniMax H3 Ultimate(V3)",
            category="MiniMaxH3",
            description="V3新版，自定义富文本提示词编辑框，画廊上传参考图",
            inputs=[
                io.Clip.Input("clip", optional=True),
                io.Vae.Input("vae", optional=True),
                io.Vae.Input("audio_vae", optional=True),
                io.Int.Input("width", default=1920, min=64, max=2048, step=32),
                io.Int.Input("height", default=1080, min=64, max=2048, step=32),
                io.Int.Input("length", default=121, min=5, max=3600, step=17),
                io.Combo.Input("ref_image_size", options=["match", "max", "first_frame"], default="match"),
                io.Int.Input("number_of_images", default=3, min=0, max=9, step=1),
                io.Int.Input("number_of_videos", default=1, min=0, max=3, step=1),
                io.Boolean.Input("strict_prompt_tags", default=True),
                io.String.Input("prompt", multiline=True, default=""),
                io.String.Input("_gallery_store", default="[]", multiline=False),
                io.String.Input("_ref_manifest", default="[]", multiline=False),
                io.String.Input("prompt_input", optional=True, force_input=True),
                io.Audio.Input("ref_audio_input", optional=True),
                io.Autogrow.Input(
                    "ref_images",
                    optional=True,
                    template=io.Autogrow.TemplatePrefix(
                        input=io.Image.Input("ref_image"),
                        prefix="ref_image_",
                        min=0,
                        max=SLOT_LIMITS["ref_image"],
                    ),
                ),
            ],
            outputs=[
                io.Conditioning.Output(display_name="positive"),
                io.Latent.Output(display_name="LATENT"),
                *[io.Image.Output(id=f"picture_{i}", display_name=f"Picture {i}") for i in range(1, 10)],
            ],
        )

    @classmethod
    def execute(
        cls,
        width: int,
        height: int,
        length: int,
        ref_image_size: str,
        number_of_images: int,
        number_of_videos: int,
        strict_prompt_tags: bool,
        prompt: str,
        _gallery_store: str,
        clip=None,
        vae=None,
        audio_vae=None,
        _ref_manifest: str = "[]",
        prompt_input=None,
        ref_audio_input=None,
        ref_images=None,
    ):
        local_prompt = prompt or ""
        ext_prompt = prompt_input or ""
        final_prompt = ext_prompt.strip() if ext_prompt.strip() else local_prompt

        # 参考图必须同时进两处才会生效：
        #   1) Qwen3-VL tokenizer 的 minimax_ref_items -> 视觉 token（提示词里的 <Picture N> 才有指代）
        #   2) conditioning 的 minimax_refs -> VAE 编码的图像 latent，DiT 每步重新注入
        # ComfyUI 内置节点 MiniMaxH3ReferenceToVideo.execute 已完整实现这两步，直接复用，
        # 避免自己拼 conditioning 时漏掉视觉 token 或写错键名。
        # v3 的 "first_frame" 是旧值，内置节点只认 match/max，归并到 match。
        size_mode = "max" if ref_image_size == "first_frame" else ref_image_size
        ref_audios = {"ref_audio_0": ref_audio_input} if ref_audio_input is not None else None

        # 插槽里的图 + UI 清单里补载的图，合并成一套连续编号的参考图，
        # 这样提示词里的 <Picture 1>..<Picture 9> 才都有对应图像。
        ref_images = _merge_ref_images(ref_images, _ref_manifest, _gallery_store)
        n_refs = len([v for v in (ref_images or {}).values() if v is not None])
        picture_outputs = [ref_images.get(f"ref_image_{i}") for i in range(9)]
        if clip is None:
            positive = None
        else:
            try:
                from comfy_extras.nodes_minimax_h3 import MiniMaxH3ReferenceToVideo

                built = MiniMaxH3ReferenceToVideo.execute(
                    clip=clip,
                    prompt=final_prompt,
                    width=width,
                    height=height,
                    length=length,
                    ref_image_size=size_mode,
                    vae=vae,
                    audio_vae=audio_vae,
                    ref_images=ref_images,
                    ref_audios=ref_audios,
                )
                positive = built[0]
            except Exception as exc:
                # 兜底：内置节点不可用时按同样的协议手工注入
                import math
                import node_helpers
                import comfy.utils

                CANVAS_MULTIPLE = 32
                REF_IMAGE_SHORT_EDGE = 2048

                def _resize(image, tw, th):
                    samples = image[..., :3].movedim(-1, 1)
                    samples = comfy.utils.common_upscale(samples, tw, th, "lanczos", "disabled")
                    return samples.movedim(1, -1)

                ref_items = []
                ref_blocks = []
                for img in (ref_images or {}).values():
                    if img is None:
                        continue
                    h, w = img.shape[1], img.shape[2]
                    if size_mode == "match":
                        scale = min(1.0, math.sqrt((width * height) / (w * h)))
                    else:
                        scale = min(1.0, REF_IMAGE_SHORT_EDGE / min(w, h))
                    tw = max(CANVAS_MULTIPLE, round(w * scale / CANVAS_MULTIPLE) * CANVAS_MULTIPLE)
                    th = max(CANVAS_MULTIPLE, round(h * scale / CANVAS_MULTIPLE) * CANVAS_MULTIPLE)
                    resized = _resize(img[:1], tw, th)
                    ref_items.append({"type": "image", "data": resized})
                    if vae is not None:
                        z = vae.encode(resized)
                        ref_blocks.append({"kind": "image", "latent_h": th // 16, "latent_w": tw // 16, "latent": z})
                tokens = clip.tokenize(final_prompt, minimax_ref_items=ref_items)
                positive = clip.encode_from_tokens_scheduled(tokens)
                if ref_blocks:
                    positive = node_helpers.conditioning_set_values(positive, {"minimax_refs": ref_blocks})
                if n_refs:
                    print(f"[H3-Ultimate V3] fallback conditioning path: {exc}")

        has_refs = any("minimax_refs" in (c[1] if len(c) > 1 else {}) for c in positive) if positive else False

        # latent 输出保持原 dict 格式不变（下游连线已基于此格式），但时间维必须与 conditioning
        # 使用同一套网格。内置节点 temporal_shape() 的规则：帧数对齐到 17k+5，
        # video latent T = ((fc-5)//17)*5+2，audio latent T = round(fc/24*40)。
        # 旧公式 (length-1)//4+1 是错的：15 秒(360帧->362)只会得到 91 个 video latent，
        # 而 VAE Decode 端按 (T-2)//5*17+5 反推帧数，91 -> 294 帧 = 12.25 秒，
        # 这正是"设 15 秒只出 12 秒"的根因。
        frame_count = max(5, int(length))
        while frame_count % 17 != 5:
            frame_count += 1
        latent_t = 2 if frame_count <= 5 else ((frame_count - 5) // 17) * 5 + 2
        audio_t = round(frame_count / 24 * 40)
        video_latent = torch.zeros([1, 24, latent_t, height // 16, width // 16])
        audio_latent = torch.zeros([1, 32, 2, audio_t])
        latent = {"samples": video_latent, "audio_samples": audio_latent}

        print(
            f"[H3-Ultimate V3] refs={n_refs} vae={'yes' if vae is not None else 'NO'} "
            f"minimax_refs_in_conditioning={has_refs} size_mode={size_mode} | "
            f"length_in={length}frames -> {frame_count}frames ({frame_count / 24:.2f}s @24fps) "
            f"video_T={latent_t} audio_T={audio_t}"
        )
        return io.NodeOutput(positive, latent, *picture_outputs)


class MiniMaxH3PromptNodeV3(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3PromptNodeV3",
            display_name="MiniMax H3 独立提示词框(V3)",
            category="MiniMaxH3",
            inputs=[
                io.String.Input("prompt_text", multiline=True, default=""),
            ],
            outputs=[
                io.String.Output("prompt_text"),
            ],
        )

    @classmethod
    def execute(cls, prompt_text: str):
        return io.NodeOutput(prompt_text)


class MiniMaxH3V3Extension(ComfyExtension):
    async def get_node_list(self):
        return [MiniMaxH3UltimateV3, MiniMaxH3PromptNodeV3]


async def comfy_entrypoint():
    return MiniMaxH3V3Extension()


WEB_DIRECTORY = "./web"
__all__ = ["comfy_entrypoint", "WEB_DIRECTORY"]