import { useStore } from "zustand";
import { setupText as text } from "../../shared/locale/zh.ts";
import { Brand, Warning } from "../components/common.tsx";
import { CopyAction } from "../components/copy.ts";
import { platforms, type Setup, setupView } from "../view-models/setup.ts";

export function SetupView({ model }: { readonly model: Setup }) {
    const { platform, command, replace, remove } = setupView(useStore(model.state));
    return (
        <main className="setup">
            <div className="setupGuide">
                <Brand />
                <h1>{text.title}</h1>
                <p>{text.intro}</p>
                <fieldset className="setupPlatforms" aria-label={text.system}>
                    {platforms.map((item) => (
                        <button
                            key={item}
                            type="button"
                            aria-pressed={platform === item}
                            onClick={() => model.select(item)}
                        >
                            {item}
                        </button>
                    ))}
                </fieldset>
                {!platform ? (
                    <p role="status">{text.choose}</p>
                ) : (
                    <ol key={platform}>
                        <li>
                            <h2>{text.install[platform]}</h2>
                            <p>{text.open[platform]}</p>
                            {command.kind === "loading" && <p role="status">{text.loading}</p>}
                            {command.kind === "failed" && (
                                <>
                                    <Warning message={command.message} />
                                    <button type="button" className="solid" onClick={model.load}>
                                        {text.retry}
                                    </button>
                                </>
                            )}
                            {command.kind === "ready" && (
                                <>
                                    <CopyAction label={text.copy} read={() => command.value} />
                                    <details>
                                        <summary>{text.inspect}</summary>
                                        <pre>
                                            <code>{command.value}</code>
                                        </pre>
                                    </details>
                                </>
                            )}
                        </li>
                        <li>
                            <h2>{text.key}</h2>
                            <p>{text.hidden}</p>
                        </li>
                        <li>
                            <h2>{text.restart}</h2>
                            <p>{text.verify}</p>
                        </li>
                    </ol>
                )}
                {platform && (
                    <details className="setupManage">
                        <summary>{text.manage}</summary>
                        <p>{text.change}</p>
                        <pre>
                            <code>{replace}</code>
                        </pre>
                        <p>{text.uninstall}</p>
                        <pre>
                            <code>{remove}</code>
                        </pre>
                    </details>
                )}
                <a href="https://github.com/acmerfight/modelport/blob/main/docs/guides/CODEX.md">{text.help}</a>
            </div>
            <div className="print" aria-hidden="true" />
        </main>
    );
}
