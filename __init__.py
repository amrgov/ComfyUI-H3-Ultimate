# V3 io.ComfyNode 模式，只导出 comfy_entrypoint，不要 NODE_CLASS_MAPPINGS！
from .nodes_v3 import comfy_entrypoint, WEB_DIRECTORY

# 顶层暴露，comfy-api加载器识别async入口
comfy_entrypoint = comfy_entrypoint
WEB_DIRECTORY = WEB_DIRECTORY

__all__ = ("comfy_entrypoint", "WEB_DIRECTORY")