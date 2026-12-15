export const getMarkdown = (vditor: IVditor) => {
    if (vditor.currentMode === "sv") {
        return vditor.sv.element.value;
    } else if (vditor.currentMode === "wysiwyg") {
        return vditor.lute.VditorDOM2Md(vditor.wysiwyg.element.innerHTML);
    } else if (vditor.currentMode === "ir") {
        vditor.ir.element.querySelectorAll('[style=""]').forEach((element) => element.removeAttribute("style"));
        return vditor.lute.VditorIRDOM2Md(vditor.ir.element.innerHTML);
    }
    return "";
};
