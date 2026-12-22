import mermaid from "mermaid";

/**
 * Draws a diagram on the page. The build embeds this module and Mermaid as one
 * script, which the renderer runs in Chrome.
 * @param {string} source
 */
globalThis.drawDiagram = async (source) => {
    mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
    });
    const { svg } = await mermaid.render("diagram", source);
    document.body.innerHTML = svg;

    const element = document.querySelector("svg");
    const { width, height } = element.viewBox.baseVal;
    element.style.maxWidth = "none";
    element.setAttribute("width", Math.ceil(width));
    element.setAttribute("height", Math.ceil(height));
};
