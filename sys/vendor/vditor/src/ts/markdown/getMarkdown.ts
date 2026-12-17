const clearEmptyStyles = (vditor: IVditor) => {
    vditor.ir.element.querySelectorAll('[style=""]').forEach((element) => element.removeAttribute("style"));
};

export const getMarkdown = (vditor: IVditor) => {
    clearEmptyStyles(vditor);
    return vditor.lute.VditorIRDOM2Md(vditor.ir.element.innerHTML);
};

export const dispatchIRInput = (vditor: IVditor) => {
    const transaction = vditor.options.dispatchIRTransaction;
    if (transaction &&
        vditor.options.nativeHistory === false && !vditor.options.counter.enable &&
        !vditor.options.cache.enable && !vditor.devtools) {
        clearEmptyStyles(vditor);
        transaction();
        return;
    }
    const text = getMarkdown(vditor);
    if (typeof vditor.options.input === "function") {
        vditor.options.input(text);
    }
    return text;
};
