import {Constants} from "../constants";

const copyButtons = new WeakSet<HTMLElement>();

const getCodeText = (code: HTMLElement) => {
    if (code.classList.contains("highlight-chroma")) {
        const content = code.cloneNode(true) as HTMLElement;
        content.querySelectorAll(".highlight-ln").forEach((item) => item.remove());
        return content.innerText;
    }
    return code.innerText.endsWith("\n") ? code.innerText.slice(0, -1) : code.innerText;
};

const bindCopyButton = (copyButton: HTMLElement) => {
    if (copyButtons.has(copyButton)) {
        return;
    }
    copyButtons.add(copyButton);
    copyButton.addEventListener("mouseover", () => {
        copyButton.setAttribute("aria-label", window.VditorI18n?.copy || "复制");
    });
    copyButton.addEventListener("click", (event) => {
        event.stopPropagation();
        const textarea = copyButton.previousElementSibling as HTMLTextAreaElement;
        textarea.value = getCodeText(copyButton.parentElement.nextElementSibling as HTMLElement);
        textarea.select();
        document.execCommand("copy");
        copyButton.setAttribute("aria-label", window.VditorI18n?.copied || "已复制");
        textarea.blur();
    });
};

export const bindCodeCopyButtons = (element: HTMLElement) => {
    element.querySelectorAll<HTMLElement>(".vditor-copy__button").forEach(bindCopyButton);
};

export const codeRender = (element: HTMLElement, option?: IHljs) => {
    Array.from<HTMLElement>(element.querySelectorAll("pre > code")).filter((e, index) => {
        if (e.parentElement.classList.contains("vditor-wysiwyg__pre") ||
            e.parentElement.classList.contains("vditor-ir__marker--pre")) {
            return false;
        }
        if (e.classList.contains("language-mermaid") || e.classList.contains("language-flowchart") ||
            e.classList.contains("language-echarts") || e.classList.contains("language-mindmap") ||
            e.classList.contains("language-plantuml") || e.classList.contains("language-markmap") ||
            e.classList.contains("language-abc") || e.classList.contains("language-graphviz") ||
            e.classList.contains("language-math") || e.classList.contains("language-smiles")) {
            return false;
        }

        if (e.classList.contains("vditor-code-rendered")) {
            bindCopyButton(e.previousElementSibling.querySelector<HTMLElement>(".vditor-copy__button"));
            return false;
        }

        // 避免预览区在渲染后由于代码块过多产生性能问题 https://github.com/b3log/vditor/issues/67
        if (element.classList.contains("vditor-preview") && index > 5) {
            return false;
        }
        return true;
    }).forEach((e) => {
        let iconHTML = '<svg><use xlink:href="#vditor-icon-copy"></use></svg>';
        if (!document.getElementById("vditorIconScript")) {
            iconHTML = '<svg viewBox="0 0 32 32"><path d="M22.545-0h-17.455c-1.6 0-2.909 1.309-2.909 2.909v20.364h2.909v-20.364h17.455v-2.909zM26.909 5.818h-16c-1.6 0-2.909 1.309-2.909 2.909v20.364c0 1.6 1.309 2.909 2.909 2.909h16c1.6 0 2.909-1.309 2.909-2.909v-20.364c0-1.6-1.309-2.909-2.909-2.909zM26.909 29.091h-16v-20.364h16v20.364z"></path></svg>';
        }

        const divElement = document.createElement("div");
        divElement.className = "vditor-copy";
        const copyButton = document.createElement("span");
        copyButton.setAttribute("aria-label", window.VditorI18n?.copy || "复制");
        copyButton.className = "vditor-copy__button vditor-tooltipped vditor-tooltipped__w";
        copyButton.innerHTML = iconHTML;
        bindCopyButton(copyButton);
        divElement.appendChild(copyButton);
        const textarea = document.createElement("textarea");
        textarea.value = getCodeText(e);
        divElement.insertAdjacentElement("afterbegin", textarea);
        if (option && option.renderMenu) {
            option.renderMenu(e, divElement);
        }
        e.before(divElement);
        e.classList.add("vditor-code-rendered");
        // https://github.com/Vanessa219/vditor/issues/1356
        const placeholder = document.createElement("span");
        placeholder.className = "vditor-code-placeholder";
        placeholder.textContent = Constants.ZWSP;
        e.after(placeholder);
    });
};
