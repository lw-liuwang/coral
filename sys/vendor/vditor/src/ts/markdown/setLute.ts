const keepHTMLSource = (html: string) => {
    if (!html.includes('data-type="html-block"')) {
        return html;
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    template.content.querySelectorAll('[data-type="html-block"]').forEach((block) => {
        const preview = block.querySelector(":scope > .vditor-ir__preview, :scope > .vditor-wysiwyg__preview");
        if (preview) {
            preview.textContent = block.querySelector("code")?.textContent ?? "";
            preview.setAttribute("data-render", "1");
        }
    });
    return template.innerHTML;
};

export const setLute = (options: ILuteOptions) => {
    const lute: Lute = Lute.New();
    lute.PutEmojis(options.emojis);
    lute.SetEmojiSite(options.emojiSite);
    lute.SetHeadingAnchor(options.headingAnchor);
    lute.SetInlineMathAllowDigitAfterOpenMarker(options.inlineMathDigit);
    lute.SetAutoSpace(options.autoSpace);
    lute.SetCallout(options.callout);
    lute.SetInlineMath(options.inlineMath);
    lute.SetToC(options.toc);
    lute.SetFootnotes(options.footnotes);
    lute.SetFixTermTypo(options.fixTermTypo);
    lute.SetVditorCodeBlockPreview(options.codeBlockPreview);
    lute.SetVditorHTMLBlockPreview(false);
    lute.SetVditorMathBlockPreview(options.mathBlockPreview);
    lute.SetSanitize(options.sanitize);
    lute.SetChineseParagraphBeginningSpace(options.paragraphBeginningSpace);
    lute.SetRenderListStyle(options.listStyle);
    lute.SetLinkBase(options.linkBase);
    lute.SetLinkPrefix(options.linkPrefix);
    lute.SetMark(options.mark);
    lute.SetGFMAutoLink(options.gfmAutoLink);
    if (options.lazyLoadImage) {
        lute.SetImageLazyLoading(options.lazyLoadImage);
    }
    lute.SetSup(options.sup);
    lute.SetSub(options.sub);
    for (const method of ["Md2VditorIRDOM", "SpinVditorIRDOM", "HTML2VditorIRDOM", "Md2VditorDOM", "SpinVditorDOM", "HTML2VditorDOM"] as const) {
        const render = lute[method].bind(lute);
        lute[method] = (value: string) => keepHTMLSource(render(value));
    }
    return lute;
};
