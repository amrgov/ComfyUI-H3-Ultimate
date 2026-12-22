import { app } from "../../scripts/app.js";

/* ==========================================================================
 * MiniMax H3 Ultimate V3 - 提示词富文本编辑器
 * 图片来源：
 *   1) 自动扫描连接到 ref_image_0..8 的"加载图像"节点（Picture 1..9）
 *   2) 节点内画廊上传的图片
 *   两种方式都可通过 @ 唤出选择列表
 * ========================================================================== */

const htmlToText = (htmlString) => {
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = htmlString || "";
    // 兼容已损坏的旧内容：<Subject 1> 这类字面量曾被浏览器当成未知 HTML 元素解析，
    // 元素本身不可见、textContent 里也读不到。这里把它还原成字面文本，避免用户再次
    // 编辑时把已经丢标签的文本写回 widget，造成永久丢失。
    tempDiv.querySelectorAll("subject").forEach((el) => {
        const attrs = Array.from(el.attributes || []).map(a => a.name.trim());
        const num = attrs.find(x => /^\d+$/.test(x));
        const literal = num
            ? `<Subject ${num}>`
            : `<${el.tagName.toLowerCase()}${attrs.length ? " " + attrs.join(" ") : ""}>`;
        const kids = Array.from(el.childNodes);
        el.replaceWith(document.createTextNode(literal), ...kids);
    });
    // 胶囊 -> <Picture N> 纯文本
    tempDiv.querySelectorAll('.ref-tag[data-index]').forEach((tag) => {
        const index = tag.getAttribute("data-index");
        tag.replaceWith(document.createTextNode(`<Picture ${index}>`));
    });
    tempDiv.querySelectorAll("br").forEach((br) => {
        br.replaceWith(document.createTextNode("\n"));
    });
    tempDiv.querySelectorAll("div, p").forEach((block) => {
        if (block !== tempDiv && block.nextSibling) {
            block.appendChild(document.createTextNode("\n"));
        }
    });
    return tempDiv.textContent
        .replace(/\u00a0/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
};

const escapeHtml = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const textToHtmlWithTag = (text, getImgSrcFn) => {
    // 必须先把整段纯文本转义，再还原 <Picture N> 胶囊。
    // 否则像 "<Subject 1>:" 这样的字面量被直接赋给 innerHTML 时，浏览器会把它
    // 解析成未知 HTML 元素（标签本身不可见、textContent 读不到）。重启恢复时
    // onConfigure 调用本函数渲染，标签就消失；随后任何一次 input 事件都会把
    // 丢标签的文本写回 widget 并保存 —— 这就是 "<Subject 1> 重启后保存不住" 的根因。
    const escaped = escapeHtml(text);
    return escaped.replace(/&lt;Picture (\d+)&gt;/g, (match, index) => {
        const imgSrc = getImgSrcFn ? getImgSrcFn(index) : null;
        if (imgSrc) {
            return `<span contenteditable="false" class="ref-tag" title="Picture ${index}" style="display:inline-flex;align-items:center;vertical-align:middle;height:24px;margin:0 4px;background:#2a3b4c;border:1px solid #445566;border-radius:6px;padding:2px 6px;gap:4px;user-select:none;" data-index="${index}">`
                + `<img src="${escapeHtml(imgSrc)}" style="width:20px;height:20px;object-fit:cover;border-radius:3px;pointer-events:none;">`
                + `<span style="color:#b8d0e6;font-size:12px;">Picture ${index}</span></span>`;
        }
        return `<span contenteditable="false" class="ref-tag" title="Picture ${index}" style="display:inline-flex;align-items:center;vertical-align:middle;height:24px;margin:0 4px;background:#2a3b4c;border:1px solid #445566;border-radius:6px;padding:2px 6px;user-select:none;" data-index="${index}">`
            + `<span style="color:#b8d0e6;font-size:12px;">Picture ${index}</span></span>`;
    }).replace(/\n/g, "<br>");
};

// 把 widget 纯文本按与编辑器完全相同的方式规范化，用于判断"用户是否改过内容"。
// 直接比 target.trim() 会被 htmlToText 的换行折叠/\u00a0 处理误判成已修改。
const normalizeWidgetText = (text) => htmlToText(textToHtmlWithTag(text, () => null));

const insertHTMLAtSelection = (editableEl, htmlStr) => {
    const sel = window.getSelection();
    if (!sel.rangeCount) {
        editableEl.focus();
        const r = document.createRange();
        r.setStartAfter(editableEl.lastChild || editableEl);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
    }
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const frag = document.createRange().createContextualFragment(htmlStr);
    range.insertNode(frag);
    range.setStartAfter(frag);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    editableEl.normalize();
};

// V3 自动生成原生控件；用自己的富文本编辑器替代，原生控件仅作数据载体保留
function hideNativeDataWidget(w) {
    if (!w) return;
    w.hidden = true;
    w.options = w.options || {};
    w.options.hidden = true;
    w.computeSize = () => [0, 0];
    try {
        if (w.element) w.element.style.display = "none";
        if (w.inputEl) w.inputEl.style.display = "none";
        if (w.textarea) w.textarea.style.display = "none";
    } catch (e) { /* 部分版本无 DOM 元素，忽略 */ }
}

/**
 * 让自定义 DOM widget 的宽度真正跟随节点视觉宽度。
 *
 * ComfyUI 1.59+ 前端的 DOM widget 宽度来自：
 *     widgetState.size[0] = (widget.width ?? node.width) - 2 * margin
 * 而 computeLayoutSize().minWidth 只参与 LGraphNode.computeSize() 里
 * "节点最小宽度"的计算（minWidth + 内边距），它不会改变 widget 自身的宽度。
 * 所以当节点被拉伸、或节点视觉宽度由 contentSize 撑开时，
 * 编辑器仍停在初始宽度（约 minWidth + 内边距 - 2*margin），右侧出现大片留白。
 *
 * 这里每帧把节点的实际渲染宽度回写到 widget.width，
 * 前端的 DomWidgets.vue 会据此更新 widgetState.size，编辑器即可铺满节点。
 */
function bindDomWidgetWidthToNode(node, widget) {
    if (!node || !widget) return;

    let cachedEl = null;
    const findNodeElement = () => {
        if (cachedEl && cachedEl.isConnected) return cachedEl;
        const id = String(node.id);
        // Vue 节点模式：节点根元素带 data-node-id；画布模式回退到 node.width
        const candidates = document.querySelectorAll("[data-node-id]");
        for (const el of candidates) {
            const v = el.dataset.nodeId || "";
            if (v === id || v.endsWith("-" + id) || v.endsWith("_" + id)) {
                cachedEl = el;
                return el;
            }
        }
        return null;
    };

    const syncWidth = () => {
        let visualWidth = 0;
        const el = findNodeElement();
        if (el) {
            const scale = (app.canvas && app.canvas.ds && app.canvas.ds.scale) || 1;
            visualWidth = el.getBoundingClientRect().width / scale;
        }
        if (!visualWidth) {
            visualWidth = node.width || (Array.isArray(node.size) ? node.size[0] : 0);
        }
        if (visualWidth > 0 && Math.abs((widget.width || 0) - visualWidth) > 0.5) {
            widget.width = visualWidth;
        }
    };

    const origDraw = node.onDrawForeground;
    node.onDrawForeground = function (ctx) {
        if (origDraw) origDraw.apply(this, arguments);
        syncWidth();
    };
    syncWidth();
}

/* ---------------------- 画布"加载图像"节点扫描 ---------------------- */

function getGraph() {
    return app.graph || (app.canvas && app.canvas.graph) || null;
}

// "sub/folder/a.png" -> /view?filename=a.png&subfolder=sub/folder&type=input
function filenameToViewUrl(filename) {
    if (!filename) return null;
    const s = String(filename).replace(/\\/g, "/");
    const i = s.lastIndexOf("/");
    const subfolder = i >= 0 ? s.slice(0, i) : "";
    const name = i >= 0 ? s.slice(i + 1) : s;
    if (!name) return null;
    return `/view?filename=${encodeURIComponent(name)}&type=input&subfolder=${encodeURIComponent(subfolder)}`;
}

// 从"加载图像"节点提取图片文件名
// 兼容：LoadImage / 中文"加载图像" / widget 名为 image/图像/图片 / value 为字符串或数组
function extractImageFilename(node) {
    if (!node) return null;
    const typeStr = `${node.type || ""} ${node.comfyClass || ""} ${node.title || ""} ${node.name || ""}`;
    const isLoader = /loadimage|load.*image|image.*load|加载图像|加载图片|图像加载/i.test(typeStr);
    const vals = [];
    for (const w of (node.widgets || [])) {
        if (!w) continue;
        if (/image|图像|图片|文件/i.test(w.name || "")) vals.push(w.value);
        else if (isLoader) vals.push(w.value);
    }
    // widget value 可能是 ["xxx.png"] 这种数组形式
    const flat = [];
    for (const v of vals) {
        if (Array.isArray(v)) flat.push(...v);
        else flat.push(v);
    }
    for (const v of flat) {
        if (typeof v !== "string") continue;
        if (/^(image|选择文件|选择文件上传|upload)$/i.test(v.trim())) continue;
        const clean = v.split(/[\\/]/).pop();
        if (/\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(clean)) return v;
    }
    return null;
}

// 向上追溯连线，找到最近的"加载图像"节点（可穿过缩放/裁剪等中转节点）
function traceImageSource(node, depth = 0) {
    if (!node || depth > 6) return null;
    const own = extractImageFilename(node);
    if (own) return own;
    const graph = getGraph();
    for (const inp of (node.inputs || [])) {
        if (inp.link == null) continue;
        const link = graph && graph.links ? graph.links[inp.link] : null;
        if (!link) continue;
        const up = graph && graph.getNodeById ? graph.getNodeById(link.origin_id) : null;
        const found = traceImageSource(up, depth + 1);
        if (found) return found;
    }
    return null;
}

// 扫描 ref_image_0..8 连线上游的"加载图像"节点 -> Picture 1..9
function scanLinkedInputImages(mainNode) {
    const result = [];
    const graph = getGraph();
    if (!graph) return result;
    const refInputs = (mainNode.inputs || [])
        .filter(i => /^ref_image_\d+$/.test(i.name || ""))
        .sort((a, b) => parseInt(a.name.match(/\d+/)[0], 10) - parseInt(b.name.match(/\d+/)[0], 10));
    for (const inp of refInputs) {
        if (inp.link == null) continue;
        const link = graph.links ? graph.links[inp.link] : null;
        const srcNode = link && graph.getNodeById ? graph.getNodeById(link.origin_id) : null;
        const filename = traceImageSource(srcNode);
        if (filename) {
            result.push({
                src: filenameToViewUrl(filename),
                filename,
                source: "加载图像",
                slot: inp.name,
            });
        }
    }
    return result;
}

// 独立提示词框用：扫描画布上全部"加载图像"节点
function scanCanvasImages() {
    const result = [];
    const seen = new Set();
    const graph = getGraph();
    for (const node of (graph ? (graph.nodes || []) : [])) {
        const filename = extractImageFilename(node);
        if (!filename) continue;
        const src = filenameToViewUrl(filename);
        if (!src || seen.has(src)) continue;
        seen.add(src);
        result.push({ src, filename, source: "画布图像" });
    }
    result.forEach((it, i) => { it.tag = `<Picture ${i + 1}>`; });
    return result;
}

// 扫描画布上所有节点的画廊（兼容主节点 widget 被隐藏/未序列化的情况）
function scanGalleryImages() {
    const result = [];
    const seen = new Set();
    const graph = getGraph();
    for (const node of (graph ? (graph.nodes || []) : [])) {
        const sw = (node.widgets || []).find(w => w && w.name === "_gallery_store");
        if (!sw) continue;
        let arr = [];
        try { arr = JSON.parse(sw.value || "[]"); } catch (e) { arr = []; }
        for (const item of arr.slice(0, 9)) {
            if (item && item.src && !seen.has(item.src)) {
                seen.add(item.src);
                result.push({ src: item.src, filename: item.filename || "", source: "画廊" });
            }
        }
    }
    return result;
}

// 找到主节点（独立提示词框需要它来对齐 Picture 编号并写入清单）
function findMainNode() {
    const graph = getGraph();
    if (!graph) return null;
    return (graph.nodes || []).find(n => n && (
        n.type === "MiniMaxH3UltimateV3" || n.comfyClass === "MiniMaxH3UltimateV3"
    )) || null;
}

// 把最终的 Picture 编号顺序写到主节点，后端据此补载非插槽图片。
// 只保留 filename，后端从 ComfyUI input 目录按文件名加载。
function writeRefManifest(mainNode, list) {
    if (!mainNode || !mainNode.widgets) return;
    const mw = mainNode.widgets.find(w => w && w.name === "_ref_manifest");
    if (!mw) return;
    // 恢复期扫描可能暂时为空/不完整，绝不能反过来把已保存的清单冲掉，
    // 否则后端补载的图片会跟 <Picture N> 顺序错位。
    if (!list || !list.length) return;
    const payload = JSON.stringify((list || []).map(x => ({
        filename: x.filename || "",
        src: x.src || "",
    })));
    if (mw.value !== payload) mw.value = payload;
}

// 读取持久化的 <Picture N> -> 缩略图 URL 映射（1-based）。
// 胶囊里的 <img> 在重启后必须靠这份数据恢复：工作流只保存了 "<Picture N>"
// 文本，若只依赖 onConfigure 那一刻实时扫描画布，扫不到就永远退化成无缩略图胶囊。
// 旧工作流的清单只有 filename，此时回退 _gallery_store 的 src；仍为空则由调用方扫描画布。
function readCapsuleSrcMap() {
    const map = {};
    const main = findMainNode();
    if (!main || !main.widgets) return map;
    const mw = main.widgets.find(w => w && w.name === "_ref_manifest");
    let arr = [];
    try { arr = JSON.parse((mw && mw.value) || "[]"); } catch (e) { arr = []; }
    if (Array.isArray(arr)) {
        arr.forEach((it, i) => {
            const src = typeof it === "string" ? it : (it && it.src);
            if (src) map[String(i + 1)] = src;
        });
    }
    // 注意：不能用 _gallery_store 的 src 按 1..N 兜底 —— 画廊图排在插槽图之后，
    // 那样会把 <Picture 1> 错指到画廊第一张。旧清单无 src 时让调用方实时扫描，
    // 扫描过程会把清单升级成带 src 的新格式。
    return map;
}

// 统一的图片候选：连线图 -> 画布图 -> 画廊图（两个提示词框共用）
function collectAllImages(mainNode) {
    const result = [];
    const seen = new Set();
    const push = (x) => {
        if (!x || !x.src || seen.has(x.src)) return;
        seen.add(x.src);
        result.push(x);
    };
    // 1) 主节点 ref_image 连线的加载图像（插槽图，前端顺序即 Picture 1..N）
    if (mainNode) scanLinkedInputImages(mainNode).forEach(push);
    // 2) 画布上全部"加载图像"节点（兜底，确保左边框一定能 @ 到）
    scanCanvasImages().forEach(x => push({ ...x, source: "加载图像" }));
    // 3) 画廊图片（确保右边框也能 @ 到）
    scanGalleryImages().forEach(push);
    result.forEach((it, i) => { it.tag = `<Picture ${i + 1}>`; });
    // 关键：把编号顺序同步给后端，否则这些图只是缩略图，模型拿不到像素。
    writeRefManifest(mainNode || findMainNode(), result);
    return result;
}

function collectAllImagesFromMainNode(mainNode) {
    return collectAllImages(mainNode || findMainNode());
}

/* ---------------------- @ 唤出的图片选择下拉 ---------------------- */

function showImageDropdown(editor, dropdown, imgList, onPick) {
    if (!imgList.length) return false;
    const sel = window.getSelection();
    const savedRange = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;

    dropdown.innerHTML = "";
    dropdown.style.display = "block";
    const head = document.createElement("div");
    head.textContent = "选择图片引用（Esc 关闭）";
    head.style.cssText = "padding:6px 10px;font-size:11px;color:#9ab;background:#2a2a33;border-bottom:1px solid #444;";
    dropdown.appendChild(head);

    imgList.forEach((it) => {
        const div = document.createElement("div");
        div.style.cssText = "padding:6px 10px;cursor:pointer;font-size:12px;color:#fff;display:flex;align-items:center;gap:8px;";
        div.innerHTML = `<img src="${it.src}" style="width:24px;height:24px;object-fit:cover;border-radius:3px;">`
            + `<span style="flex:1;">${it.tag} <span style="color:#8ab4f8;font-size:11px;">${escapeHtml(it.source || "")}</span>`
            + `<span style="color:#888;font-size:10px;margin-left:6px;">${escapeHtml(it.filename || "")}</span></span>`;
        div.onmouseover = () => { div.style.background = "#444"; };
        div.onmouseout = () => { div.style.background = "transparent"; };
        div.onmousedown = (ev) => {
            ev.preventDefault();
            editor.focus();
            if (savedRange) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
            const htmlCapsule = textToHtmlWithTag(it.tag, (i) => {
                const f = imgList.find(x => x.tag === `<Picture ${i}>`);
                return f ? f.src : null;
            });
            insertHTMLAtSelection(editor, htmlCapsule);
            dropdown.style.display = "none";
            onPick();
        };
        dropdown.appendChild(div);
    });

    // 定位到光标处（fixed 定位，避免被节点容器裁剪）
    try {
        const rect = savedRange ? savedRange.getBoundingClientRect() : editor.getBoundingClientRect();
        dropdown.style.left = `${Math.max(8, rect.left)}px`;
        dropdown.style.top = `${Math.max(8, rect.bottom + 4)}px`;
    } catch (e) {
        const r = editor.getBoundingClientRect();
        dropdown.style.left = `${r.left}px`;
        dropdown.style.top = `${r.bottom}px`;
    }
    return true;
}

// 找到光标前的字符所在文本节点与偏移（兼容任意位置、跨文本节点、元素节点、中文输入法）
function findCharBeforeCursor(editor) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!editor || !editor.contains(range.startContainer)) return null;
    const readLastText = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let last = null, n;
        while ((n = walker.nextNode())) last = n;
        return last && last.textContent.length ? { node: last, offset: last.textContent.length, ch: last.textContent.slice(-1) } : null;
    };
    let node = range.startContainer;
    let offset = range.startOffset;
    if (node.nodeType === Node.TEXT_NODE) {
        if (offset > 0) return { node, offset, ch: node.textContent.charAt(offset - 1) };
        // 光标在文本节点开头，向前找上一个有文字的兄弟/祖先兄弟节点
        while (node && node !== editor) {
            let prev = node.previousSibling;
            while (prev) {
                const found = prev.nodeType === Node.TEXT_NODE
                    ? (prev.textContent.length ? { node: prev, offset: prev.textContent.length, ch: prev.textContent.slice(-1) } : null)
                    : readLastText(prev);
                if (found) return found;
                prev = prev.previousSibling;
            }
            node = node.parentNode;
        }
        return null;
    }
    // 元素节点：取 offset 之前的子节点
    const prev = node.childNodes[offset - 1];
    if (!prev) return null;
    if (prev.nodeType === Node.TEXT_NODE && prev.textContent.length) {
        return { node: prev, offset: prev.textContent.length, ch: prev.textContent.slice(-1) };
    }
    return readLastText(prev);
}

function isAtChar(ch) { return ch === "@" || ch === "\uFF20"; }

// 光标前是否刚输入 @ / ＠（任意位置均可，不再依赖整段文本末尾）
function isAtJustTyped(editor) {
    const f = findCharBeforeCursor(editor);
    return !!(f && isAtChar(f.ch));
}

// 删除光标前刚输入的 @（兼容中文输入法产生的 @ / ＠）
function deleteTrailingAt(editor) {
    const f = findCharBeforeCursor(editor);
    if (!f || !isAtChar(f.ch)) return false;
    f.node.deleteData(f.offset - 1, 1);
    const r = document.createRange();
    r.setStart(f.node, f.offset - 1);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
}

/* ==========================================================================
 * 扩展 1：主节点 MiniMaxH3UltimateV3
 * ========================================================================== */
app.registerExtension({
    name: "MiniMaxH3.V3UI",
    async beforeRegisterNodeDef(nodeType, nodeData, app) {
        if (nodeData.name !== "MiniMaxH3UltimateV3") return;
        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            if (origOnNodeCreated) origOnNodeCreated.apply(this, arguments);
            const node = this;

            const promptWidget = node.widgets.find(w => w.name === "prompt");
            const galleryStoreWidget = node.widgets.find(w => w.name === "_gallery_store");
            const refManifestWidget = node.widgets.find(w => w.name === "_ref_manifest");
            const strictPromptWidget = node.widgets.find(w => w.name === "strict_prompt_tags");

            const applyHidden = () => {
                hideNativeDataWidget(promptWidget);
                hideNativeDataWidget(galleryStoreWidget);
                hideNativeDataWidget(refManifestWidget);
            };
            applyHidden();
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHidden);

            /* ---------- 画廊 UI ---------- */
            const galleryWrap = document.createElement("div");
            galleryWrap.style.cssText = "width:100%;box-sizing:border-box;border:1px dashed #444;border-radius:6px;padding:8px;background:#1a1a20;";
            const galleryHead = document.createElement("div");
            galleryHead.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;color:#ddd;font-size:12px;";
            galleryHead.innerHTML = `<span>🖼 参考图片画廊</span><span class="galleryCount">0/9 已使用</span>`;
            const uploadBtn = document.createElement("button");
            uploadBtn.style.cssText = "background:#2b3b52;color:#fff;border:0;border-radius:4px;padding:3px 8px;font-size:11px;";
            uploadBtn.textContent = "+ 添加图片";
            galleryHead.appendChild(uploadBtn);
            galleryWrap.appendChild(galleryHead);
            const fileInput = document.createElement("input");
            fileInput.type = "file"; fileInput.accept = "image/*"; fileInput.multiple = true; fileInput.style.display = "none";
            const cardContainer = document.createElement("div");
            cardContainer.style.cssText = "display:grid;grid-template-columns:repeat(3,1fr);gap:6px;min-height:40px;";
            galleryWrap.appendChild(cardContainer);
            galleryWrap.appendChild(fileInput);

            let galleryItems = [];
            function syncGalleryStore() {
                if (galleryStoreWidget) galleryStoreWidget.value = JSON.stringify(galleryItems);
                galleryHead.querySelector(".galleryCount").textContent = `${galleryItems.length}/9 已使用`;
            }
            function renderGalleryCards() {
                cardContainer.innerHTML = "";
                galleryItems.forEach((item, idx) => {
                    const card = document.createElement("div");
                    card.style.cssText = "position:relative;border-radius:4px;overflow:hidden;background:#222;height:70px;";
                    const img = document.createElement("img");
                    img.src = item.src;
                    img.style.cssText = "width:100%;height:100%;object-fit:cover;";
                    card.appendChild(img);
                    const indexLabel = document.createElement("div");
                    indexLabel.style.cssText = "position:absolute;top:2px;left:2px;background:rgba(0,0,0,0.5);color:#fff;font-size:10px;padding:1px 4px;border-radius:2px;";
                    indexLabel.textContent = `${idx + 1}`;
                    card.appendChild(indexLabel);
                    const delBtn = document.createElement("button");
                    delBtn.textContent = "×";
                    delBtn.style.cssText = "position:absolute;top:2px;right:2px;background:#ff4444;border:none;color:#fff;border-radius:3px;font-size:10px;padding:2px 4px;cursor:pointer;";
                    delBtn.onclick = () => {
                        galleryItems.splice(idx, 1);
                        renderGalleryCards();
                        syncGalleryStore();
                        refreshPromptCapsules();
                    };
                    card.appendChild(delBtn);
                    cardContainer.appendChild(card);
                });
                syncGalleryStore();
            }
            uploadBtn.onclick = () => fileInput.click();
            fileInput.onchange = async () => {
                const files = Array.from(fileInput.files || []);
                for (const f of files) {
                    if (galleryItems.length >= 9) break;
                    const fd = new FormData();
                    fd.append("image", f);
                    const resp = await fetch("/upload/image", { method: "POST", body: fd });
                    const json = await resp.json();
                    galleryItems.push({ filename: json.name, src: `/view?filename=${encodeURIComponent(json.name)}&type=input` });
                }
                renderGalleryCards();
                refreshPromptCapsules();
                fileInput.value = "";
            };
            galleryWrap.ondragover = e => { e.preventDefault(); galleryWrap.style.borderColor = "#00d2ff"; };
            galleryWrap.ondragleave = () => { galleryWrap.style.borderColor = "#444"; };
            galleryWrap.ondrop = async (e) => {
                e.preventDefault(); galleryWrap.style.borderColor = "#444";
                const files = Array.from(e.dataTransfer.files || []).filter(f => f.type.startsWith("image/"));
                for (const f of files) {
                    if (galleryItems.length >= 9) break;
                    const fd = new FormData(); fd.append("image", f);
                    const resp = await fetch("/upload/image", { method: "POST", body: fd });
                    const json = await resp.json();
                    galleryItems.push({ filename: json.name, src: `/view?filename=${encodeURIComponent(json.name)}&type=input` });
                }
                renderGalleryCards();
                refreshPromptCapsules();
            };

            /* ---------- 提示词编辑器 ---------- */
            const editorWrapper = document.createElement("div");
            editorWrapper.style.cssText = "width:100%;display:flex;flex-direction:column;flex:1 1 0;min-height:220px;";
            const editor = document.createElement("div");
            editor.contentEditable = "true";
            // flex:1 让编辑器填满面板分配到的剩余高度，面板拉高时编辑器同步变高
            editor.style.cssText = "width:100%;flex:1 1 0;min-height:220px;background:#1e1e24;border:1px solid #444;border-radius:6px;color:#ccc;padding:12px;outline:none;box-sizing:border-box;font-size:12px;font-family:sans-serif;line-height:1.5;white-space:pre-wrap;overflow-y:auto;transition:opacity 0.2s;";
            let lastLinkedState = null;
            const checkLinkState = () => {
                const input = node.inputs.find(i => i.name === "prompt_input");
                let linked = false;
                if (input && input.link != null) {
                    const g = getGraph();
                    const linkInfo = g && g.links ? g.links[input.link] : null;
                    linked = !!linkInfo; // 只有 graph 里确实存在这条连线才算锁定
                }
                if (linked === lastLinkedState) return; // 状态未变，避免每帧写 DOM
                lastLinkedState = linked;
                editor.style.opacity = linked ? "0.3" : "1";
                editor.style.pointerEvents = linked ? "none" : "auto";
                editor.readOnly = false;
                editor.contentEditable = "true";
                editor.title = linked ? "已被外部连线锁定，无法编辑" : "输入 @ 选择参考图片";
                // 解锁瞬间同步一次 widget 值，确保编辑内容与实际一致
                if (!linked && promptWidget && promptWidget.value != null) {
                    const plain = htmlToText(editor.innerHTML);
                    if (plain !== normalizeWidgetText(promptWidget.value)) promptWidget.value = plain;
                }
            };

            const dropdown = document.createElement("div");
            dropdown.style.cssText = "display:none;position:fixed;background:#333;border:1px solid #555;border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.5);z-index:10000;overflow:hidden;max-height:260px;overflow-y:auto;min-width:220px;";

            function getImgSrcByIdx(idx) {
                // 优先用持久化的 src，重启后不依赖"那一刻能否扫到画布"
                const saved = readCapsuleSrcMap()[String(idx)];
                if (saved) return saved;
                const list = collectAllImagesFromMainNode(node);
                const f = list.find(x => x.tag === `<Picture ${idx}>`);
                return f ? f.src : null;
            }
            // 幂等地把编辑器重建为 widget 值对应的胶囊。
            // 只在文本一致时重渲染，避免打断用户正在输入的内容。
            function restoreEditor(force = false) {
                if (!promptWidget) return;
                const target = String(promptWidget.value || "");
                const current = htmlToText(editor.innerHTML);
                // 编辑器为空而 widget 有值 = 尚未恢复，必须重建；
                // 只有"有内容且与 widget 不一致"才算用户正在编辑，不能覆盖。
                if (!force && current && current !== normalizeWidgetText(target)) return;
                const html = textToHtmlWithTag(target, getImgSrcByIdx);
                if (editor.innerHTML !== html) {
                    const scroll = editor.scrollTop;
                    editor.innerHTML = html;
                    editor.scrollTop = scroll;
                }
            }
            function refreshPromptCapsules() { restoreEditor(true); }
            // 加载工作流后分级重试：连线、graph、画廊 widget、DOM widget 挂载的
            // 就绪顺序不固定，单次 setTimeout 赌时序必然偶发失败。
            let restoreDeadline = 0;
            let lastRestoreCheck = 0;
            function scheduleRestore() {
                restoreDeadline = Date.now() + 6000;
                [0, 120, 350, 800, 1600, 3000].forEach(ms => setTimeout(() => {
                    if (Date.now() > restoreDeadline) return;
                    try { restoreEditor(false); } catch (e) { /* ignore */ }
                }, ms));
            }
            function capsulesMissingThumbs() {
                return editor.querySelectorAll(".ref-tag[data-index]").length > 0
                    && editor.querySelectorAll(".ref-tag img").length === 0;
            }

            const syncPlainToV3Widget = () => {
                if (!promptWidget) return;
                const plainText = htmlToText(editor.innerHTML);
                promptWidget.value = plainText;
                if (typeof promptWidget.callback === "function") promptWidget.callback(plainText);
                node.setDirtyCanvas(true);
            };

            // @ 触发：优先 keydown（英文直接输入），input 兜底（中文输入法）
            const triggerAt = () => {
                const imgList = collectAllImagesFromMainNode(node);
                if (!imgList.length) {
                    editor.title = "未检测到图片：请连接加载图像节点到 ref_image，或在画廊上传图片";
                    setTimeout(checkLinkState, 2500);
                    return;
                }
                showImageDropdown(editor, dropdown, imgList, syncPlainToV3Widget);
            };
            editor.addEventListener("keydown", (e) => {
                if (e.key === "Escape") { dropdown.style.display = "none"; return; }
                if (e.key === "@" && !e.isComposing) { e.preventDefault(); triggerAt(); }
            });
            editor.addEventListener("input", () => {
                syncPlainToV3Widget();
                // 基于光标位置判断，文字中间按 @ 也能触发
                if (isAtJustTyped(editor) && deleteTrailingAt(editor)) {
                    syncPlainToV3Widget();
                    triggerAt();
                }
            });
            editor.addEventListener("compositionend", () => {
                setTimeout(() => {
                    if (isAtJustTyped(editor) && deleteTrailingAt(editor)) {
                        syncPlainToV3Widget();
                        triggerAt();
                    }
                }, 0);
            });
            document.addEventListener("click", (ev) => {
                if (!dropdown.contains(ev.target) && ev.target !== editor) dropdown.style.display = "none";
            });

            /* ---------- 组装 UI ---------- */
            const mainContainer = document.createElement("div");
            // 高度只给"下限"，不给固定值：前端 distributeSpace 会把节点多余高度分配给本 widget，
            // 使其随面板拉伸；同时下限阻止点击/输入重算时塌回默认 50px。宽度由 computeLayoutSize 的
            // minWidth 兜底（隐藏的原生 widget 不再撑宽），避免节点自动变窄。
            mainContainer.style.cssText = "display:flex;flex-direction:column;gap:10px;width:100%;box-sizing:border-box;padding:5px;--comfy-widget-min-height:420px;min-height:420px;";
            mainContainer.appendChild(galleryWrap);
            const audioContainer = document.createElement("div");
            audioContainer.style.cssText = "width:100%;border:1px dashed #555;border-radius:6px;padding:12px;text-align:center;color:#aaa;font-size:13px;background:#1a1a20;box-sizing:border-box;flex-shrink:0;";
            audioContainer.textContent = "🎵 参考音频：请连接 AUDIO 节点到左侧 ref_audio_input 插槽";
            mainContainer.appendChild(audioContainer);
            editorWrapper.appendChild(editor);
            mainContainer.appendChild(editorWrapper);
            document.body.appendChild(dropdown);   // fixed 定位挂到 body，避免被节点裁剪

            const audioSettings = document.createElement("div");
            audioSettings.style.cssText = "display:flex;flex-direction:column;gap:8px;font-family:sans-serif;font-size:13px;color:#aaa;flex-shrink:0;width:100%;box-sizing:border-box;padding:4px 2px;";
            audioSettings.innerHTML = `
<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
    <span style="color:#ddd;width:30%;">严格提示词标签</span>
    <div style="width:65%;display:flex;align-items:center;">
        <button class="ui-strict-toggle" type="button" aria-pressed="true" style="width:42px;height:22px;background:#00d2ff;border:0;border-radius:11px;position:relative;cursor:pointer;padding:0;">
            <span class="ui-strict-circle" style="display:block;width:16px;height:16px;background:#fff;border-radius:50%;position:absolute;top:3px;right:3px;transition:0.2s;"></span>
        </button>
    </div>
</div>`;
            mainContainer.appendChild(audioSettings);
            const strictToggleBtn = audioSettings.querySelector(".ui-strict-toggle");
            const strictCircle = audioSettings.querySelector(".ui-strict-circle");
            if (strictPromptWidget) {
                let isStrict = strictPromptWidget.value;
                const updateToggle = () => {
                    if (isStrict) {
                        strictToggleBtn.style.background = "#00d2ff";
                        strictCircle.style.right = "3px"; strictCircle.style.left = "auto";
                        strictToggleBtn.setAttribute("aria-pressed", "true");
                    } else {
                        strictToggleBtn.style.background = "#444";
                        strictCircle.style.right = "auto"; strictCircle.style.left = "3px";
                        strictToggleBtn.setAttribute("aria-pressed", "false");
                    }
                };
                updateToggle();
                strictToggleBtn.onclick = () => {
                    isStrict = !isStrict;
                    strictPromptWidget.value = isStrict;
                    updateToggle();
                };
            }

            const panelWidget = node.addDOMWidget("custom_prompt_panel", "提示词面板", mainContainer);
            // minHeight 防塌缩；不设 maxHeight(undefined) -> 前端会把剩余空间分给它，可随面板拉伸；
            // minWidth 给节点宽度兜底，避免隐藏原生 widget 后节点自动收窄。
            if (panelWidget) {
                panelWidget.computeLayoutSize = () => ({ minHeight: 420, maxHeight: undefined, minWidth: 420 });
                bindDomWidgetWidthToNode(node, panelWidget);
            }

            // 工作流恢复：加载画廊、重建胶囊缩略图、固化隐藏控件
            node.onSerialize = function (o) { o._gallery_store = JSON.stringify(galleryItems); };
            const origConfigure = node.onConfigure;
            node.onConfigure = function (info) {
                if (origConfigure) origConfigure.apply(this, arguments);
                setTimeout(() => {
                    // 新前端把 onSerialize 的字段合并进 info，同时也留在 widget 值里；
                    // 两处都试，避免恢复不到时 renderGalleryCards 反向清空已存画廊。
                    const raw = (info && info._gallery_store)
                        || (galleryStoreWidget && galleryStoreWidget.value);
                    if (raw) {
                        try { galleryItems = JSON.parse(raw); } catch (e) { /* 保留现值 */ }
                    }
                    renderGalleryCards();
                    checkLinkState();
                    applyHidden();
                    if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHidden);
                }, 0);
                scheduleRestore();
            };
            // 连线断开/接上时实时刷新可编辑状态（原函数保留）
            lastLinkedState = null;
            const origConnectionsChange = node.onConnectionsChange;
            node.onConnectionsChange = function (type, slot, isConnected, linkInfo) {
                if (origConnectionsChange) origConnectionsChange.apply(this, arguments);
                checkLinkState();
            };
            // 每帧兜底检测：兼容 Node 2.0(Vue) 不触发 onConnectionsChange 的情况
            const origOnDrawForeground = node.onDrawForeground;
            node.onDrawForeground = function (ctx) {
                if (origOnDrawForeground) origOnDrawForeground.apply(this, arguments);
                checkLinkState();
                // 帧级兜底：胶囊在但缩略图全缺时（恢复期扫描尚未就绪）补一次重建
                const now = Date.now();
                if (now < restoreDeadline && now - lastRestoreCheck > 400) {
                    lastRestoreCheck = now;
                    try { if (capsulesMissingThumbs()) restoreEditor(false); } catch (e) { /* ignore */ }
                }
            };

            node.onRemoved = function () {
                if (dropdown.parentNode) dropdown.parentNode.removeChild(dropdown);
            };

            // 初次创建时按当前 widget 值渲染一次，并启动分级恢复重试
            restoreEditor(true);
            scheduleRestore();
            lastLinkedState = null;
            checkLinkState();
        };
    },
});

/* ==========================================================================
 * 扩展 2：独立提示词框 MiniMaxH3PromptNodeV3
 *   图片来源：扫描画布上全部"加载图像"节点
 * ========================================================================== */
app.registerExtension({
    name: "MiniMaxH3.V3PromptUI",
    async beforeRegisterNodeDef(nodeType, nodeData, app) {
        if (nodeData.name !== "MiniMaxH3PromptNodeV3") return;
        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            if (origOnNodeCreated) origOnNodeCreated.apply(this, arguments);
            const node = this;
            const textWidget = node.widgets.find(w => w.name === "prompt_text");
            const applyHidden = () => hideNativeDataWidget(textWidget);
            applyHidden();
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHidden);

            const container = document.createElement("div");
            container.style.cssText = "display:flex;flex-direction:column;width:100%;flex:1 1 0;box-sizing:border-box;padding:8px;--comfy-widget-min-height:300px;min-height:300px;";
            const editor = document.createElement("div");
            editor.contentEditable = "true";
            editor.style.cssText = "width:100%;flex:1 1 0;min-height:280px;background:#1e1e24;border:1px solid #444;border-radius:6px;color:#ccc;padding:12px;outline:none;box-sizing:border-box;font-size:12px;font-family:sans-serif;line-height:1.5;white-space:pre-wrap;overflow-y:auto;";

            const dropdown = document.createElement("div");
            dropdown.style.cssText = "display:none;position:fixed;background:#333;border:1px solid #555;border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.5);z-index:10000;overflow:hidden;max-height:260px;overflow-y:auto;min-width:220px;";
            document.body.appendChild(dropdown);

            function getImgSrcByIdx(idx) {
                const saved = readCapsuleSrcMap()[String(idx)];
                if (saved) return saved;
                const f = collectAllImagesFromMainNode(null).find(x => x.tag === `<Picture ${idx}>`);
                return f ? f.src : null;
            }
            function restoreEditor(force = false) {
                if (!textWidget) return;
                const target = String(textWidget.value || "");
                const current = htmlToText(editor.innerHTML);
                if (!force && current && current !== normalizeWidgetText(target)) return;
                const html = textToHtmlWithTag(target, getImgSrcByIdx);
                if (editor.innerHTML !== html) {
                    const scroll = editor.scrollTop;
                    editor.innerHTML = html;
                    editor.scrollTop = scroll;
                }
            }
            let restoreDeadline = 0;
            let lastRestoreCheck = 0;
            function scheduleRestore() {
                restoreDeadline = Date.now() + 6000;
                [0, 120, 350, 800, 1600, 3000].forEach(ms => setTimeout(() => {
                    if (Date.now() > restoreDeadline) return;
                    try { restoreEditor(false); } catch (e) { /* ignore */ }
                }, ms));
            }
            function capsulesMissingThumbs() {
                return editor.querySelectorAll(".ref-tag[data-index]").length > 0
                    && editor.querySelectorAll(".ref-tag img").length === 0;
            }
            function syncEditor() {
                if (!textWidget) return;
                const plain = htmlToText(editor.innerHTML);
                textWidget.value = plain;
                if (typeof textWidget.callback === "function") textWidget.callback(plain);
                node.setDirtyCanvas(true);
            }
            const triggerAt = () => {
                const imgList = collectAllImagesFromMainNode(null);
                if (!imgList.length) {
                    editor.title = "未检测到图片：请添加\"加载图像\"节点或在主节点画廊上传图片";
                    return;
                }
                showImageDropdown(editor, dropdown, imgList, syncEditor);
            };
            editor.addEventListener("keydown", (e) => {
                if (e.key === "Escape") { dropdown.style.display = "none"; return; }
                if (e.key === "@" && !e.isComposing) { e.preventDefault(); triggerAt(); }
            });
            editor.addEventListener("input", () => {
                syncEditor();
                // 基于光标位置判断，文字中间按 @ 也能触发
                if (isAtJustTyped(editor) && deleteTrailingAt(editor)) {
                    syncEditor();
                    triggerAt();
                }
            });
            editor.addEventListener("compositionend", () => {
                setTimeout(() => {
                    if (isAtJustTyped(editor) && deleteTrailingAt(editor)) {
                        syncEditor();
                        triggerAt();
                    }
                }, 0);
            });
            document.addEventListener("click", (ev) => {
                if (!dropdown.contains(ev.target) && ev.target !== editor) dropdown.style.display = "none";
            });

            const origConf = node.onConfigure;
            node.onConfigure = function (info) {
                if (origConf) origConf.apply(this, arguments);
                setTimeout(() => {
                    applyHidden();
                    if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHidden);
                }, 0);
                // 独立框自己不存图，编号与缩略图都来自主节点；
                // 主节点恢复晚于本节点是常态，所以必须分级重试而非赌 150ms。
                scheduleRestore();
            };
            const origDrawPrompt = node.onDrawForeground;
            node.onDrawForeground = function (ctx) {
                if (origDrawPrompt) origDrawPrompt.apply(this, arguments);
                const now = Date.now();
                if (now < restoreDeadline && now - lastRestoreCheck > 400) {
                    lastRestoreCheck = now;
                    try { if (capsulesMissingThumbs()) restoreEditor(false); } catch (e) { /* ignore */ }
                }
            };
            node.onRemoved = function () {
                if (dropdown.parentNode) dropdown.parentNode.removeChild(dropdown);
            };

            container.appendChild(editor);
            const editorWidget = node.addDOMWidget("editor_ui", "Prompt", container);
            // 不锁 maxHeight -> 可随面板拉伸；minWidth 兜底节点宽度；minHeight 防点击时塌缩
            if (editorWidget) {
                editorWidget.computeLayoutSize = () => ({ minHeight: 300, maxHeight: undefined, minWidth: 360 });
                bindDomWidgetWidthToNode(node, editorWidget);
            }
            restoreEditor(true);
            scheduleRestore();
        };
    },
});
