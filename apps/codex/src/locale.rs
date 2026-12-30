pub const PROMPT: &str = "ModelPort API Key（输入隐藏） ";
pub const READY: &str = "已为 Codex CLI 和桌面版配置 ModelPort，模型";
pub const RESTART: &str = "请完全重启 Codex 并新建对话。图片保存在 ~/.modelport-images/。移除配置请运行 modelport uninstall。";
pub const REMOVED: &str = "已移除 ModelPort 配置和本机凭据，保留生成的图片。";
pub const HELP: &str = "modelport setup      连接 ModelPort，使用系统凭据存储\nmodelport uninstall  恢复安装前的设置并删除本机凭据";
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
        "bad_arguments" => HELP,
        "rate_limited" | "quota_reserved" => "请检查并发请求、预留点数和账户限额。",
        "insufficient_quota" => "请检查可用点数。",
        "invalid_reference" | "unsafe_directory" => {
            "请检查私人图片目录及参考文件名、图片格式与大小。"
        }
        "request_failed" | "unexpected_response" | "timeout" | "cancelled" => {
            "请先检查文件和用量，避免重复消费。"
        }
        _ => "操作失败，请检查网络连接、配置目录和系统权限。",
    }
}
