import {Constants} from "../constants";
import {outlineRender} from "../markdown/outlineRender";
import {setPadding} from "../ui/initUI";
import {setSelectionFocus} from "../util/selection";

export class Outline {
    public element: HTMLElement;

    constructor(outlineLabel: string) {
        this.element = document.createElement("div");
        this.element.className = "vditor-outline";
        this.element.innerHTML = `<div class="vditor-outline__title">${outlineLabel}</div>
<div class="vditor-outline__content"></div>`;
    }

    public render(vditor: IVditor) {
        const preview = vditor.preview.element.style.display === "block";
        const editorElement = vditor[vditor.currentMode].element;
        const contentElement = preview ? vditor.preview.previewElement : editorElement;
        const tocContainer = preview ? vditor.preview.element : contentElement;
        const renderOutline = this.element.style.display === "block" ||
            tocContainer.querySelector('[data-type="toc-block"]') !== null ||
            preview && editorElement.querySelector('[data-type="toc-block"]') !== null;
        return outlineRender(contentElement, this.element.lastElementChild, vditor, renderOutline);
    }

    public toggle(vditor: IVditor, show = true, focus = true) {
        const btnElement = vditor.toolbar.elements.outline?.firstElementChild;
        if (show && window.innerWidth >= Constants.MOBILE_WIDTH) {
            this.element.style.display = "block";
            this.render(vditor);
            btnElement?.classList.add("vditor-menu--current");
        } else {
            this.element.style.display = "none";
            btnElement?.classList.remove("vditor-menu--current");
        }
        if (focus && getSelection().rangeCount > 0) {
            const range = getSelection().getRangeAt(0);
            if (vditor[vditor.currentMode].element.contains(range.startContainer)) {
                setSelectionFocus(range);
            }
        }
        setPadding(vditor);
    }
}
