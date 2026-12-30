pub const PROMPT: &str = "ModelPort API Key（输入隐藏） ";
pub const READY: &str = "已为 Codex CLI 和桌面版配置 ModelPort，模型";
pub const RESTART: &str = "请完全重启 Codex 并新建对话。改图时直接附上图片。预览和原图链接短期有效，请及时保存，不要转发链接。";
pub const REMOVED: &str = "已移除 ModelPort 配置和本机凭据。";
pub const HELP: &str = "modelport setup      配置 Codex 和远程图片工具，保留原生搜索\nmodelport uninstall  恢复安装前的设置并删除本机凭据";
pub fn error(code: &str) -> &'static str {
    match code {
        "invalid_api_key" | "access_denied" => "请检查个人 API Key、有效期和访问权限。",
        "keychain_unavailable" => "请解锁系统凭据存储，Linux 需要可用的 Secret Service。",
        "invalid_config" | "config_changed" => {
            "请检查 Codex 配置语法及 ModelPort 配置项。不会覆盖冲突设置。"
        }
        "catalog_unavailable" | "no_compatible_model" => {
            "当前套餐没有可用的完整 Responses 模型，请检查套餐和网关。"
        }
        "mcp_unavailable" => "未能确认远程工具可用，请检查网关版本和代理设置。",
        "bad_arguments" => HELP,
        "rate_limited" => "请检查并发请求、预留点数和账户限额。",
        "insufficient_quota" => "请检查可用点数。",
        _ => "操作失败，请检查网络连接、配置目录和系统权限。",
    }
}
