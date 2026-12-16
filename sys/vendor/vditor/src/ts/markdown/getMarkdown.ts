const getIRMarkdown = (vditor: IVditor, dispatch?: () => string | undefined) => {
    vditor.ir.element.querySelectorAll('[style=""]').forEach((element) => element.removeAttribute("style"));
    return dispatch?.() ?? vditor.lute.VditorIRDOM2Md(vditor.ir.element.innerHTML);
};

export const getMarkdown = (vditor: IVditor) => {
    return getIRMarkdown(vditor);
};

export const dispatchIRInput = (vditor: IVditor) => {
    let supplied: string | undefined;
    const text = vditor.options.dispatchIRInput &&
        vditor.options.nativeHistory === false && !vditor.options.counter.enable &&
        !vditor.options.cache.enable && !vditor.devtools
        ? getIRMarkdown(vditor, () => {
            supplied = vditor.options.dispatchIRInput?.();
            return supplied;
        })
        : getMarkdown(vditor);
    if (supplied === undefined && typeof vditor.options.input === "function") {
        vditor.options.input(text);
    }
    return text;
};
