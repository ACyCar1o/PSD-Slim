/*
 * PSD / PSB 深度瘦身脚本 - 最终版 v1.3.1
 * 懿星传媒·竹子Away·2026
 *
 * 功能：清理元数据 + 删除隐藏图层 + 智能对象深度清理 + 栅格化 + 合并组
 * 兼容：Adobe Photoshop CS5+
 *
 * 版本历史：
 *   1.3.1 - 采用图层名称识别“矢量智能对象”并自动跳过，彻底告别AI文件误开与弹窗
 *   1.3.0 - “手动模式”弹窗（已弃用）
 *   1.2.6 - 名称识别 .ai 后缀（不可靠）
 *   1.2.5 - 试打开机制（不可靠）
 *   1.2.4 - 智能跳过 AI 对象 (alpha)
 *   1.2.3 - 优化 GUI 布局
 *   1.2.2 - 正式修复栅格化时样式叠加 bug
 *   1.2.1 - 优化智能对象打开前的图层解锁逻辑
 *   1.2.0 - 修复栅格化时样式叠加（初版修复）
 *   1.1.1 - 优化 SO 解锁
 *   1.1.0 - 新增隐藏图层清理 & 合并组栅格化
 *   1.0.0 - 初版发布
 */

#target photoshop

var mainDocument = null;
var g_cleanedLayers = [];
var g_skippedLayers = [];
var g_sizeBefore = 0;
var smartobjsaved = {};

var opt = {
    autoSave: true,
    delHidden: false,
    rasterizeSO: false,
    mergeGroup: false,
    delAllXmp: true,
    noalert: false
};

// ─── 日志系统 ──────────────────────────────────────────────────────────────────
var _logLines = [];

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

function log(msg) {
    var ts = new Date();
    var time = pad2(ts.getHours()) + ':' + pad2(ts.getMinutes()) + ':' + pad2(ts.getSeconds());
    var line = '[' + time + '] ' + msg;
    _logLines.push(line);
    $.writeln(line);
}

function flushLog() {
    if (_logLines.length === 0) return '';
    return _logLines.join('\n');
}

// ─── 格式化文件大小 ───────────────────────────────────────────────────────────
function formatFileSize(bytes) {
    if (bytes < 0) return "未知";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

// ─── 获取文件大小 ─────────────────────────────────────────────────────────────
function getFileSize(doc) {
    try {
        var f = new File(doc.fullName);
        return f.exists ? f.length : -1;
    } catch (e) { return -1; }
}

// ─── 解锁图层 ─────────────────────────────────────────────────────────────────
function cancelLocked(layer) {
    try { layer.allLocked = false; } catch (e) {}
    if (layer.typename !== "ArtLayer") {
        try {
            for (var i = 0; i < layer.layers.length; i++) {
                cancelLocked(layer.layers[i]);
            }
        } catch (e) {}
    }
}

// ─── 栅格化 ───────────────────────────────────────────────────────────────────
function rasterizer(layer) {
    try {
        layer.rasterize(RasterizeType.ENTIRELAYER);
    } catch (e) {
        // 栅格化失败，静默跳过
    }
}

// ─── 合并组 ───────────────────────────────────────────────────────────────────
function mergeGroupFunc(layerSet) {
    var layerStyles = null;
    try {
        app.executeAction(charIDToTypeID("CpFX"), undefined, DialogModes.NO);
        app.executeAction(stringIDToTypeID("disableLayerStyle"), new ActionDescriptor(), DialogModes.NO);
        layerStyles = "copied";
    } catch (e) {
        layerStyles = null;
    }
    try {
        app.executeAction(charIDToTypeID("Mrg2"), new ActionDescriptor(), DialogModes.NO);
    } catch (e) {}
    if (layerStyles === "copied") {
        try { app.executeAction(charIDToTypeID("PaFX"), new ActionDescriptor(), DialogModes.NO); } catch (e) {}
    }
}

// ─── 获取 InstanceID ─────────────────────────────────────────────────────────
function getInstanceID() {
    try {
        if (app.activeDocument.xmpMetadata === null) return "";
        var len = app.activeDocument.xmpMetadata.rawData.length;
        if (len > 1024 * 200) return "";
        initXMPLib();
        var xmp = new XMPMeta(app.activeDocument.xmpMetadata.rawData);
        var instanceID = xmp.getProperty(XMPConst.NS_XMP_MM, "InstanceID");
        if (instanceID === undefined || instanceID === null) return "";
        else return instanceID;
    } catch (e) {
        return "";
    }
}

// ─── XMP 清理 ────────────────────────────────────────────────────────────────
function initXMPLib() {
    if (ExternalObject.AdobeXMPScript === undefined) {
        ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
    }
}

function clearXMPMeta(doc) {
    if (doc.xmpMetadata === null) return;
    try {
        initXMPLib();
        if (opt.delAllXmp) {
            doc.xmpMetadata.rawData = "";
            log('  ✓ 已清空 XMP 元数据');
        } else {
            var xmp = new XMPMeta(doc.xmpMetadata.rawData);
            xmp.deleteProperty(XMPConst.NS_PHOTOSHOP, "DocumentAncestors");
            xmp.deleteProperty(XMPConst.NS_XMP_MM, "History");
            doc.xmpMetadata.rawData = xmp.serialize();
            log('  ✓ 已清理 DocumentAncestors + History');
        }
    } catch (e) {
        log('  ✗ XMP 清理失败：' + e.message);
    }
}

// ─── 核心递归清理 ─────────────────────────────────────────────────────────────
function clearDocumentOrLayer(doc) {
    if (doc === undefined) return;

    var curActLayer, curActLayerVisible;
    var delLayer = [];

    if (doc.typename === "Document") {
        var instanceID = getInstanceID();
        if (instanceID !== "" && smartobjsaved[instanceID] === true) {
            app.activeDocument.close();
            return;
        }
        curActLayer = app.activeDocument.activeLayer;
        curActLayerVisible = curActLayer.visible;
    }

    for (var i = 0; i < doc.layers.length; i++) {
        var curLayer = doc.layers[i];
        var curLayerVisible = curLayer.visible;

        if (opt.delHidden) {
            if (!curLayer.visible) {
                delLayer.push(curLayer);
                if (curLayer.grouped !== true) {
                    for (var j = i - 1; j >= 0 && doc.layers[j].grouped === true; j--) {
                        delLayer.push(doc.layers[j]);
                    }
                }
                continue;
            }
        }

        app.activeDocument.activeLayer = curLayer;

        if (curLayer.isBackgroundLayer) continue;

        try {
            if (curLayer.typename !== "ArtLayer") {
                if (opt.mergeGroup && curLayer.typename === "LayerSet") {
                    mergeGroupFunc(curLayer);
                    curLayer = doc.layers[i];
                } else {
                    clearDocumentOrLayer(curLayer);
                }
            } else if (curLayer.kind === LayerKind.SMARTOBJECT && !curLayer.linked) {
                // --- v1.3.1 矢量智能对象自动跳过 ---
                // 从AI复制进来的矢量智能对象，PS默认命名为“矢量智能对象”，直接跳过
                if (curLayer.name.indexOf('矢量智能对象') !== -1) {
                    g_skippedLayers.push(curLayer.name + '（AI矢量智能对象，已跳过）');
                } else if (opt.rasterizeSO) {
                    rasterizer(curLayer);
                    g_cleanedLayers.push(curLayer.name);
                } else {
                    // 非AI的PS智能对象，进入内部递归清理
                    var curActiveDoc = app.activeDocument;
                    try { curLayer.allLocked = false; } catch (e) {}
                    try { curLayer.pixelsLocked = false; } catch (e) {}
                    try { curLayer.positionLocked = false; } catch (e) {}
                    app.executeAction(
                        app.stringIDToTypeID("placedLayerEditContents"),
                        new ActionDescriptor(),
                        DialogModes.NO
                    );
                    if (curActiveDoc !== app.activeDocument) {
                        clearDocumentOrLayer(app.activeDocument);
                    } else {
                        g_skippedLayers.push(curLayer.name + '（无法打开SO内容）');
                    }
                }
                // --- 矢量智能对象处理结束 ---
            }

            curLayer.visible = curLayerVisible;

        } catch (e) {
            g_skippedLayers.push(curLayer.name + '：' + e.message);
        }
    }

    // 删除隐藏图层
    if (opt.delHidden) {
        for (var k = delLayer.length - 1; k >= 0; k--) {
            try {
                cancelLocked(delLayer[k]);
                if (!delLayer[k].allLocked) delLayer[k].remove();
            } catch (e) {}
        }
    }

    if (doc.typename === "Document") {
        try {
            app.activeDocument.activeLayer = curActLayer;
            if (!curActLayer.isBackgroundLayer) {
                curActLayer.visible = curActLayerVisible;
            }
        } catch (e) {}

        clearXMPMeta(doc);

        if (app.activeDocument !== mainDocument) {
            if (!app.activeDocument.saved) {
                try {
                    app.activeDocument.save();
                } catch (e) {}
            }
            var instanceID = getInstanceID();
            if (instanceID !== "") {
                smartobjsaved[instanceID] = true;
            }
            app.activeDocument.close();
        } else {
            if (opt.autoSave && !app.activeDocument.saved) {
                app.activeDocument.save();
            }
        }
    }
}

// ─── GUI：选项 ─────────────────────────────────────────────────────────────────
var _guiOpt = null;

function showGUI() {
    var dlg = new Window("dialog", "PSD 深度清理 v1.3.1 | 懿星传媒·竹子Away");
    dlg.alignChildren = "left";

    dlg.add("statictext", undefined, "深度清理 PhotoShop 文档中的冗余数据，缩小文件体积。");
    dlg.add("statictext", undefined, "⚠️ 提示：建议先备份原文件，操作不可逆");

    var p = dlg.add("panel", undefined, "清理选项");
    p.orientation = "column";
    p.alignChildren = "left";

    var chkAutoSave = p.add("checkbox", undefined, "清理完自动保存");
    chkAutoSave.value = true;
    var chkDelHidden = p.add("checkbox", undefined, "删除隐藏图层");
    var chkRasterSO = p.add("checkbox", undefined, "栅格化智能对象（不可逆！）");
    var chkMergeGroup = p.add("checkbox", undefined, "合并图层组（不可逆！）");
    var chkDelAllXmp = p.add("checkbox", undefined, "删除全部 XMP 数据（更彻底）");

    var qg = dlg.add("group");
    qg.orientation = "row";
    qg.alignment = "left";
    qg.add("button", undefined, "快捷 1").onClick = function() {
        chkAutoSave.value = true; chkDelHidden.value = true;
        chkRasterSO.value = false; chkMergeGroup.value = false; chkDelAllXmp.value = true;
    };
    qg.add("button", undefined, "快捷 2").onClick = function() {
        chkAutoSave.value = true; chkDelHidden.value = true;
        chkRasterSO.value = true; chkMergeGroup.value = false; chkDelAllXmp.value = true;
    };
    qg.add("button", undefined, "全选").onClick = function() {
        chkAutoSave.value = true; chkDelHidden.value = true;
        chkRasterSO.value = true; chkMergeGroup.value = true; chkDelAllXmp.value = true;
    };

    var note = dlg.add("panel");
    note.add("statictext", undefined,
        "提示：\n" +
        "快捷 1 = 自动保存 + 删除隐藏图层 + 删除全部 XMP\n" +
        "快捷 2 = 自动保存 + 删除隐藏图层 + 栅格化 SO + 删除全部 XMP\n" +
        "全选 = 全部勾选（极限瘦身）", { multiline: true });

    var g = dlg.add("group");
    g.orientation = "row";
    g.alignment = "right";
    var btnOk = g.add("button", undefined, "确定");
    var btnCancel = g.add("button", undefined, "取消");

    dlg.add("statictext", undefined, "© 懿星传媒·竹子Away·2026", {enabled: false});

    btnOk.onClick = function() {
        _guiOpt = {
            autoSave: chkAutoSave.value,
            delHidden: chkDelHidden.value,
            rasterizeSO: chkRasterSO.value,
            mergeGroup: chkMergeGroup.value,
            delAllXmp: chkDelAllXmp.value
        };
        dlg.close(1);
    };
    btnCancel.onClick = function() {
        _guiOpt = null;
        dlg.close(0);
    };

    dlg.show();
}

// ─── GUI：结果弹窗（分区域）───────────────────────────────────────────────────
function showResultWindow(title, sizeInfo, filePath, logText) {
    var dlg = new Window("dialog", title);
    dlg.alignChildren = "fill";

    var sizePanel = dlg.add("panel", undefined, "文件大小对比");
    sizePanel.add("statictext", undefined, sizeInfo, { multiline: true });

    var pathPanel = dlg.add("panel", undefined, "保存路径（可复制）");
    var pathBox = pathPanel.add("edittext", undefined, filePath, {
        readonly: false
    });
    pathBox.size = [480, 25];

    var logPanel = dlg.add("panel", undefined, "详细日志（可复制）");
    var logBox = logPanel.add("edittext", undefined, logText, {
        scrolling: true,
        readonly: false,
        multiline: true
    });
    logBox.size = [480, 150];

    dlg.add("statictext", undefined, "© 懿星传媒·竹子Away·2026", { enabled: false, alignment: "center" });

    var btnGroup = dlg.add("group");
    btnGroup.alignment = "center";
    btnGroup.add("button", undefined, "确定", { name: "ok" });

    dlg.show();
}

// ─── 主函数 ──────────────────────────────────────────────────────────────────
function main() {
    if (String(app.name).search("Photoshop") < 0) {
        alert("此脚本仅支持 Adobe Photoshop！");
        return;
    }
    if (!documents.length) {
        alert("请先打开一个 PSD / PSB 文件！");
        return;
    }

    showGUI();
    if (!_guiOpt) return;

    opt = _guiOpt;

    mainDocument = app.activeDocument;
    g_cleanedLayers = [];
    g_skippedLayers = [];
    smartobjsaved = {};
    _logLines = [];

    g_sizeBefore = getFileSize(mainDocument);

    var filePath = "";
    try {
        filePath = mainDocument.fullName.fsName || String(mainDocument.fullName);
    } catch (e) {
        filePath = String(mainDocument.fullName);
    }

    log("━━━━━━━━━━ PSD 深度清理开始 ━━━━━━━━━━");
    log("⚠️ 提示：建议先备份原文件，操作不可逆");
    log("文档：" + mainDocument.name);
    log("路径：" + filePath);
    log("瘦身前：" + formatFileSize(g_sizeBefore));

    var cdisplayDialogs = app.displayDialogs;
    var cplaybackDisplayDialogs = app.playbackDisplayDialogs;

    try {
        app.displayDialogs = DialogModes.NO;
        app.playbackDisplayDialogs = DialogModes.NO;

        log("→ 正在递归清理...");
        clearDocumentOrLayer(mainDocument);

        var sizeAfter = getFileSize(mainDocument);
        var diff = g_sizeBefore - sizeAfter;
        var pct = ((diff / g_sizeBefore) * 100).toFixed(1);

        var sizeInfo = "瘦身前：" + formatFileSize(g_sizeBefore) + "\n" +
                       "瘦身后：" + formatFileSize(sizeAfter) + "\n" +
                       "节省：" + formatFileSize(diff) + "（" + pct + "%）";

        log("");
        log("━━━━━━━━━━ 清理完成 ━━━━━━━━━━");
        log("瘦身后：" + formatFileSize(sizeAfter));
        log("节省：" + formatFileSize(diff) + "（" + pct + "%）");

        if (g_cleanedLayers.length > 0) {
            log("已处理智能对象：" + g_cleanedLayers.length + " 个");
        }
        if (g_skippedLayers.length > 0) {
            log("跳过/失败：" + g_skippedLayers.length + " 个");
            for (var i = 0; i < g_skippedLayers.length; i++) {
                log("  - " + g_skippedLayers[i]);
            }
        }

        showResultWindow("清理完成", sizeInfo, filePath, flushLog());

    } catch (e) {
        var errLog = flushLog();
        errLog += "\n\n❌ 执行失败：" + e.message;
        if (e.lineNumber) errLog += "\n行号：" + e.lineNumber;

        var errDlg = new Window("dialog", "执行失败");
        errDlg.alignChildren = "fill";
        errDlg.add("statictext", undefined, "清理过程中发生错误：");
        var errBox = errDlg.add("edittext", undefined, errLog, {
            scrolling: true, readonly: false, multiline: true
        });
        errBox.size = [480, 200];
        errDlg.add("statictext", undefined, "© 懿星传媒·竹子Away·2026", { enabled: false, alignment: "center" });
        var btnGroup = errDlg.add("group");
        btnGroup.alignment = "center";
        btnGroup.add("button", undefined, "确定");
        errDlg.show();
    }

    app.displayDialogs = cdisplayDialogs;
    app.playbackDisplayDialogs = cplaybackDisplayDialogs;
}

// ─── 入口 ─────────────────────────────────────────────────────────────────────
main();