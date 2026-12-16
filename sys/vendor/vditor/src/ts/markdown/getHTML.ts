import {renderImageCaptionHTML} from "./imageCaptionRender";

export const getHTML = (vditor: IVditor) => {
    const html = vditor.lute.VditorIRDOM2HTML(vditor.ir.element.innerHTML);
    return renderImageCaptionHTML(html, vditor.options.preview.markdown.imageCaption);
};
