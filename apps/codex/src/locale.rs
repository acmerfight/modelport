#[cfg(windows)]
pub const PROMPT: &str = "请粘贴 ModelPort API Key，看到星号后按回车验证。留空回车退出。\n> ";
#[cfg(not(windows))]
pub const PROMPT: &str = "ModelPort API Key（输入隐藏） ";
pub const CHECKING: &str = "正在验证 Key、可用模型和图片工具…";
pub const RETRY: &str = "Key 无效或无权访问。请重新粘贴完整的个人 Key，直接回车可退出。";
fn deadline(iso: &str) -> String {
    match iso.strip_suffix('Z').and_then(|utc| utc.split_once('.')) {
        Some((time, _)) => format!("{} UTC", time.replace('T', " ").escape_default()),
        None => iso.escape_default().to_string(),
    }
}

pub fn ready(model: &str, search: &str, plan: &crate::api::Plan) {
    let mode = match search {
        "live" => "实时",
        "cached" => "缓存",
        "disabled" => "已按原设置关闭",
        _ => "沿用原设置",
    };
    println!("✓ 个人 Key 验证通过，已为 Codex CLI 和桌面版配置 ModelPort");
    println!("模型  {}    原生搜索  {mode}", model.escape_default());
    println!("图片工具  已检测到生图和改图");
    println!(
        "可用点数  {} / {}",
        plan.available_points, plan.included_points
    );
    if plan.key_expires_at.as_ref() != Some(&plan.expires_at) {
        println!("本期结束  {}", deadline(&plan.expires_at));
    }
    if let Some(expiry) = &plan.key_expires_at {
        println!("Key 到期  {}", deadline(expiry));
    }
    println!("{RESTART}");
}
pub const RESTART: &str = "请完全重启 Codex 并新建对话。改图时直接附上图片。预览和原图链接短期有效，请及时保存，不要转发链接。";
pub const REMOVED: &str = "已移除 ModelPort 配置和本机凭据。";
pub const HELP: &str = "modelport setup      配置 Codex 和远程图片工具，保留原生搜索\nmodelport uninstall  恢复安装前的设置并删除本机凭据";
pub fn error(code: &str) -> &'static str {
    match code {
        "invalid_api_key" | "access_denied" => "请检查个人 API Key、有效期和访问权限。",
        "cancelled" => "已取消配置。",
        "timeout" | "request_failed" => "无法连接网关。请检查网络和代理后重新运行配置命令。",
        "not_configured" => "当前 Codex 目录没有 ModelPort 安装记录。",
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
        "subscription_expired" => "套餐已到期，请联系发放 Key 的人。",
        "insufficient_quota" => "本期点数已用完，请联系发放 Key 的人。",
        _ => "操作失败，请检查网络连接、配置目录和系统权限。",
    }
}
