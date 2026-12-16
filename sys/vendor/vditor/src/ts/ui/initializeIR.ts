import {Constants} from "../constants";
import {processAfterRender} from "../ir/process";
import {mathRender} from "../markdown/mathRender";
import {disableToolbar, enableToolbar, removeCurrentToolbar, showToolbar} from "../toolbar/setToolbar";
import {processCodeRender} from "../util/processCode";
import {renderToc} from "../util/toc";
import {setPadding, setTypewriterPosition} from "./initUI";

export const initializeIR = (vditor: IVditor, markdown: string) => {
    vditor.preview.element.style.display = "none";
    enableToolbar(vditor.toolbar.elements, Constants.EDIT_TOOLBARS);
    removeCurrentToolbar(vditor.toolbar.elements, Constants.EDIT_TOOLBARS);
    disableToolbar(vditor.toolbar.elements, ["outdent", "indent"]);
    showToolbar(vditor.toolbar.elements, ["outdent", "indent", "outline", "insert-before", "insert-after"]);
    vditor.ir.element.parentElement.style.display = "block";

    vditor.lute.SetVditorIR(true);
    vditor.lute.SetVditorWYSIWYG(false);
    vditor.lute.SetVditorSV(false);
    vditor.ir.element.innerHTML = vditor.lute.Md2VditorIRDOM(markdown);
    processAfterRender(vditor, {
        enableAddUndoStack: true,
        enableHint: false,
        enableInput: false,
    });
    setPadding(vditor);
    vditor.ir.element.querySelectorAll(".vditor-ir__preview[data-render='2']").forEach((item: HTMLElement) => {
        processCodeRender(item, vditor);
    });
    vditor.ir.element.querySelectorAll(".vditor-toc").forEach((item: HTMLElement) => {
        mathRender(item, {
            cdn: vditor.options.cdn,
            math: vditor.options.preview.math,
        });
    });
    vditor.undo.resetIcon(vditor);
    renderToc(vditor);
    setTypewriterPosition(vditor);
    vditor.outline.toggle(vditor, vditor.options.outline.enable, false);
};
