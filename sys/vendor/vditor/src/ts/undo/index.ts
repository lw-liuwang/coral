import DiffMatchPatch from "diff-match-patch";
import {bindCodeCopyButtons} from "../markdown/codeRender";
import {getMarkdown} from "../markdown/getMarkdown";
import {disableToolbar, enableToolbar, hidePanel} from "../toolbar/setToolbar";
import {isFirefox, isSafari} from "../util/compatibility";
import {scrollCenter} from "../util/editorCommonEvent";
import {execAfterRender} from "../util/fixBrowserBehavior";
import {highlightToolbar} from "../util/highlightToolbar";
import {processCodeRender} from "../util/processCode";
import {setRangeByWbr, setSelectionFocus} from "../util/selection";
import {renderToc} from "../util/toc";

interface IUndo {
    hasUndo: boolean;
    lastText: string;
    lastMarkdown: string;
    redoStack: DiffMatchPatch.patch_obj[][];
    undoStack: DiffMatchPatch.patch_obj[][];
}

const getNodePath = (root: Node, node: Node) => {
    const path: number[] = [];
    while (node !== root) {
        const parent = node.parentNode;
        path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
        node = parent;
    }
    return path;
};

const getNodeAtPath = (root: Node, path: number[]) => {
    return path.reduce((node, index) => node.childNodes[index], root);
};

const cleanSnapshot = (root: HTMLElement) => {
    root.querySelectorAll('[style=""]').forEach((element) => element.removeAttribute("style"));
    root.querySelectorAll(".coral-editor-preview style").forEach((element) => element.remove());
};

class Undo {
    private stackSize = 50;
    private dmp: DiffMatchPatch.diff_match_patch;
    private ir: IUndo;

    constructor() {
        this.resetStack();
        // @ts-ignore
        this.dmp = new DiffMatchPatch();
    }

    public captureIRSnapshot(vditor: IVditor): IIRSnapshot {
        const element = vditor.ir.element;
        const clone = element.cloneNode(true) as HTMLElement;
        const selection = element.ownerDocument.getSelection();
        if (!selection.rangeCount || !element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) {
            cleanSnapshot(clone);
            clone.normalize();
            return {html: clone.innerHTML};
        }
        const anchor = element.ownerDocument.createRange();
        anchor.setStart(getNodeAtPath(clone, getNodePath(element, selection.anchorNode)), selection.anchorOffset);
        anchor.collapse(true);
        const focus = element.ownerDocument.createRange();
        focus.setStart(getNodeAtPath(clone, getNodePath(element, selection.focusNode)), selection.focusOffset);
        focus.collapse(true);
        cleanSnapshot(clone);
        clone.normalize();
        return {
            html: clone.innerHTML,
            selection: {
                anchor: {path: getNodePath(clone, anchor.startContainer), offset: anchor.startOffset},
                focus: {path: getNodePath(clone, focus.startContainer), offset: focus.startOffset},
            },
        };
    }

    public restoreIRSnapshot(vditor: IVditor, snapshot: IIRSnapshot, options: {focus?: boolean} = {}) {
        clearTimeout(vditor.ir.processTimeoutId);
        this.restoreDOM(vditor, snapshot.html, false);
        renderToc(vditor);
        if (snapshot.selection) {
            const element = vditor.ir.element;
            const {anchor, focus} = snapshot.selection;
            const anchorNode = getNodeAtPath(element, anchor.path);
            const focusNode = getNodeAtPath(element, focus.path);
            const range = element.ownerDocument.createRange();
            const end = element.ownerDocument.createRange();
            range.setStart(anchorNode, anchor.offset);
            range.collapse(true);
            end.setStart(focusNode, focus.offset);
            end.collapse(true);
            if (range.compareBoundaryPoints(Range.START_TO_START, end) <= 0) {
                range.setEnd(focusNode, focus.offset);
            } else {
                range.setStart(focusNode, focus.offset);
                range.setEnd(anchorNode, anchor.offset);
            }
            vditor.ir.range = range;
            if (options.focus) {
                element.focus();
                element.ownerDocument.getSelection().setBaseAndExtent(anchorNode, anchor.offset, focusNode, focus.offset);
                scrollCenter(vditor);
            }
        } else if (options.focus) {
            vditor.ir.element.focus();
        }
    }

    public clearStack(vditor: IVditor) {
        this.resetStack();
        this.resetIcon(vditor);
    }

    public resetIcon(vditor: IVditor) {
        if (!vditor.toolbar) {
            return;
        }

        if (this.ir.undoStack.length > 1) {
            enableToolbar(vditor.toolbar.elements, ["undo"]);
        } else {
            disableToolbar(vditor.toolbar.elements, ["undo"]);
        }

        if (this.ir.redoStack.length !== 0) {
            enableToolbar(vditor.toolbar.elements, ["redo"]);
        } else {
            disableToolbar(vditor.toolbar.elements, ["redo"]);
        }
    }

    public undo(vditor: IVditor) {
        if (vditor.ir.element.getAttribute("contenteditable") === "false") {
            return;
        }
        if (this.ir.undoStack.length < 2) {
            return;
        }
        const state = this.ir.undoStack.pop();
        if (!state) {
            return;
        }
        this.ir.redoStack.push(state);
        this.renderDiff(state, vditor);
        this.ir.hasUndo = true;
        // undo 操作后，需要关闭 hint
        hidePanel(vditor, ["hint"]);
    }

    public redo(vditor: IVditor) {
        if (vditor.ir.element.getAttribute("contenteditable") === "false") {
            return;
        }
        const state = this.ir.redoStack.pop();
        if (!state) {
            return;
        }
        this.ir.undoStack.push(state);
        this.renderDiff(state, vditor, true);
    }

    public recordFirstPosition(vditor: IVditor, event: KeyboardEvent) {
        if (!vditor.options.nativeHistory) {
            return;
        }
        if (getSelection().rangeCount === 0) {
            return;
        }
        if (this.ir.undoStack.length !== 1 || this.ir.undoStack[0].length === 0 ||
            this.ir.redoStack.length > 0) {
            return;
        }
        if (isFirefox() && event.key === "Backspace") {
            // Firefox 第一次删除无效
            return;
        }
        if (isSafari()) {
            // Safari keydown 在 input 之后，不需要重复记录历史
            return;
        }
        const text = this.addCaret(vditor);
        if (text.replace("<wbr>", "").replace(" vditor-ir__node--expand", "")
            !== this.ir.undoStack[0][0].diffs[0][1].replace("<wbr>", "")) {
            // 当还不没有存入 undo 栈时，按下 ctrl 后会覆盖 lastText
            return;
        }
        this.ir.undoStack[0][0].diffs[0][1] = text;
        this.ir.lastText = text;
        // 不能添加 setSelectionFocus(cloneRange); 否则 windows chrome 首次输入会烂
    }

    public addToUndoStack(vditor: IVditor) {
        if (!vditor.options.nativeHistory) {
            return;
        }
        const markdown = getMarkdown(vditor);
        if (this.ir.undoStack.length > 0 && this.ir.lastMarkdown === markdown) {
            return;
        }
        const text = this.addCaret(vditor, true);
        const diff = this.dmp.diff_main(text, this.ir.lastText, true);
        const patchList = this.dmp.patch_make(text, this.ir.lastText, diff);
        if (patchList.length === 0 && this.ir.undoStack.length > 0) {
            return;
        }
        this.ir.lastText = text;
        this.ir.lastMarkdown = markdown;
        this.ir.undoStack.push(patchList);
        if (this.ir.undoStack.length > this.stackSize) {
            this.ir.undoStack.shift();
        }
        if (this.ir.hasUndo) {
            this.ir.redoStack = [];
            this.ir.hasUndo = false;
            disableToolbar(vditor.toolbar.elements, ["redo"]);
        }

        if (this.ir.undoStack.length > 1) {
            enableToolbar(vditor.toolbar.elements, ["undo"]);
        }
    }

    private renderDiff(state: DiffMatchPatch.patch_obj[], vditor: IVditor, isRedo: boolean = false) {
        let text;
        if (isRedo) {
            const redoPatchList = this.dmp.patch_deepCopy(state).reverse();
            redoPatchList.forEach((patch) => {
                patch.diffs.forEach((diff) => {
                    diff[0] = -diff[0];
                });
            });
            text = this.dmp.patch_apply(redoPatchList, this.ir.lastText)[0];
        } else {
            text = this.dmp.patch_apply(state, this.ir.lastText)[0];
        }

        this.ir.lastText = text;
        this.restoreDOM(vditor, text);
        if (!vditor.ir.element.querySelector("wbr")) {
            // Safari 第一次输入没有光标，需手动定位到结尾
            const range = vditor.ir.element.ownerDocument.createRange();
            range.selectNodeContents(vditor.ir.element);
            range.collapse(false);
            setSelectionFocus(range);
        } else {
            setRangeByWbr(
                vditor.ir.element, vditor.ir.element.ownerDocument.createRange());
            scrollCenter(vditor);
        }

        renderToc(vditor);

        execAfterRender(vditor, {
            enableAddUndoStack: false,
            enableHint: false,
            enableInput: true,
        });
        highlightToolbar(vditor);

        vditor.ir.element.querySelectorAll(`.vditor-ir__preview[data-render='2']`)
            .forEach((item: HTMLElement) => {
                processCodeRender(item, vditor);
            });

        if (this.ir.undoStack.length > 1) {
            enableToolbar(vditor.toolbar.elements, ["undo"]);
        } else {
            disableToolbar(vditor.toolbar.elements, ["undo"]);
        }

        if (this.ir.redoStack.length !== 0) {
            enableToolbar(vditor.toolbar.elements, ["redo"]);
        } else {
            disableToolbar(vditor.toolbar.elements, ["redo"]);
        }
        this.ir.lastMarkdown = getMarkdown(vditor);
    }

    private restoreDOM(vditor: IVditor, html: string, spinEcharts = true) {
        const element = vditor.ir.element;
        element.innerHTML = html;
        bindCodeCopyButtons(element);
        element.querySelectorAll(`.vditor-ir__preview`).forEach((block: HTMLElement) => {
            if (spinEcharts && block.parentElement.querySelector(".language-echarts")) {
                block.parentElement.outerHTML = vditor.lute.SpinVditorIRDOM(block.parentElement.outerHTML);
            }
        });
        element.querySelectorAll(`.vditor-ir__preview[data-render='2']`).forEach((block: HTMLElement) => {
            processCodeRender(block, vditor);
        });
    }

    private resetStack() {
        this.ir = {
            hasUndo: false,
            lastText: "",
            lastMarkdown: "",
            redoStack: [],
            undoStack: [],
        };
    }

    private addCaret(vditor: IVditor, setFocus = false) {
        let cloneRange: Range;
        if (getSelection().rangeCount !== 0 && !vditor.ir.element.querySelector("wbr")) {
            const range = getSelection().getRangeAt(0);
            if (vditor.ir.element.contains(range.startContainer)) {
                cloneRange = range.cloneRange();
                const wbrElement = document.createElement("span");
                wbrElement.className = "vditor-wbr";
                range.insertNode(wbrElement);
            }
        }
        // 移除数学公式、echart 渲染 https://github.com/Vanessa219/vditor/issues/1738
        const cloneElement = vditor.ir.element.cloneNode(true) as HTMLElement;
        cloneElement.querySelectorAll(`.vditor-ir__preview[data-render='1']`)
            .forEach((item: HTMLElement) => {
                if (!item.firstElementChild) {
                    return;
                }
                if (item.firstElementChild.classList.contains("language-echarts") ||
                    item.firstElementChild.classList.contains("language-plantuml") ||
                    item.firstElementChild.classList.contains("language-mindmap")) {
                    item.firstElementChild.removeAttribute("_echarts_instance_");
                    item.firstElementChild.removeAttribute("data-processed");
                    item.firstElementChild.innerHTML = item.previousElementSibling.firstElementChild.innerHTML;
                    item.setAttribute("data-render", "2");
                } else if (item.firstElementChild.classList.contains("language-math")) {
                    item.setAttribute("data-render", "2");
                    item.firstElementChild.textContent = item.firstElementChild.getAttribute("data-math");
                    item.firstElementChild.removeAttribute("data-math");
                }
            });
        cleanSnapshot(cloneElement);
        const text = cloneElement.innerHTML;
        vditor.ir.element.querySelectorAll(".vditor-wbr").forEach((item) => {
            item.remove();
            // 使用 item.outerHTML = "" 会产生 https://github.com/Vanessa219/vditor/pull/686;
        });
        if (setFocus && cloneRange) {
            setSelectionFocus(cloneRange);
        }
        return text.replace('<span class="vditor-wbr"></span>', "<wbr>");
    }
}

export {Undo};
