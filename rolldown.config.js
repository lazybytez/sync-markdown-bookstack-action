import { build, defineConfig } from "rolldown";
import { licensePlugin } from "rolldown-license-plugin";

const MERMAID_SCRIPT = "mermaid-script";

/**
 * Provides the script that draws diagrams in Chrome as a string, so the action
 * stays a single file.
 * @param {object[]} dependencies Collects the packages inside the script.
 */
function mermaidScript(dependencies) {
    return {
        name: MERMAID_SCRIPT,
        resolveId: (id) => (id === MERMAID_SCRIPT ? `\0${id}` : undefined),
        async load(id) {
            if (id !== `\0${MERMAID_SCRIPT}`) {
                return undefined;
            }
            const { output } = await build({
                input: "src/mermaid/page.js",
                platform: "browser",
                write: false,
                output: { format: "iife", minify: true, codeSplitting: false },
                plugins: [
                    licensePlugin({
                        failOnUnlicensed: true,
                        done: (found) => dependencies.push(...found),
                    }),
                ],
            });
            return `export default ${JSON.stringify(output[0].code)};`;
        },
    };
}

const scriptDependencies = [];

export default defineConfig({
    input: "src/index.js",
    platform: "node",
    resolve: {
        // Resolve glob's dependencies individually so their licenses are collected.
        alias: { glob$: "glob/raw" },
    },
    output: {
        file: "dist/index.js",
        format: "es",
        codeSplitting: false,
    },
    plugins: [
        mermaidScript(scriptDependencies),
        licensePlugin({
            failOnUnlicensed: true,
            done(dependencies, context) {
                const licenses = [...dependencies, ...scriptDependencies]
                    .map(
                        ({ name, version, license, licenseText }) =>
                            `${name}@${version}\n${license}\n${licenseText.trim()}`,
                    )
                    .sort();
                context.emitFile({
                    type: "asset",
                    fileName: "licenses.txt",
                    source: `${licenses.join("\n\n---\n\n")}\n`,
                });
            },
        }),
    ],
});
