use crate::{api::Client, config::Binding, images, locale, vault};
use rmcp::{
    RoleServer, ServerHandler, ServiceExt,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock, ServerCapabilities, ServerConfig},
    schemars,
    service::RequestContext,
    tool, tool_router,
};
use std::time::Duration;
use tokio::time::timeout;

#[derive(Clone)]
struct Images {
    binding: Binding,
    client: Client,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Draw {
    prompt: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Edit {
    prompt: String,
    filename: String,
}

impl Images {
    async fn execute(
        &self,
        prompt: String,
        name: Option<String>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let task = async {
            let prompt = prompt.trim();
            if !(1..=4000).contains(&prompt.chars().count()) {
                return Err("invalid_prompt");
            }
            let dir = dirs::home_dir()
                .ok_or("home_unavailable")?
                .join(".modelport-images");
            images::ensure(&dir)?;
            let source = name.map(|n| images::reference(&dir, &n)).transpose()?;
            let b = self.binding.clone();
            let key = tokio::task::spawn_blocking(move || vault::get(&b))
                .await
                .map_err(|_| "keychain_unavailable")??;
            let result = self
                .client
                .image(&key, &self.binding.model, prompt, source)
                .await?;
            if context.ct.is_cancelled() {
                return Err("cancelled");
            }
            images::publish(&dir, &result)
        };
        let result = tokio::select! {
            biased;
            _=context.ct.cancelled()=>Err("cancelled"),
            v=timeout(Duration::from_secs(280),task)=>v.unwrap_or(Err("timeout"))
        };
        match result {
            Ok(path) => CallToolResult::success(vec![ContentBlock::text(path)]),
            Err(code) => CallToolResult::error(vec![ContentBlock::text(format!(
                "{code} {}",
                locale::error(code)
            ))]),
        }
    }
}

#[tool_router]
impl Images {
    #[tool(
        description = "Generate one image when the user requests it. Uses ModelPort credits. Return the saved local JPEG path. Never automatically retry."
    )]
    async fn generate_image(
        &self,
        Parameters(input): Parameters<Draw>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        self.execute(input.prompt, None, context).await
    }
    #[tool(
        description = "Edit an explicitly selected image. Send only its file name from ~/.modelport-images/ (PNG or JPEG up to 5 MiB). Uses ModelPort credits and returns a new local JPEG path. Never automatically retry."
    )]
    async fn edit_image(
        &self,
        Parameters(input): Parameters<Edit>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        self.execute(input.prompt, Some(input.filename), context)
            .await
    }
}

#[rmcp::tool_handler]
impl ServerHandler for Images {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }
}

pub async fn serve(binding: Binding) -> crate::Result<()> {
    let client = Client::new(binding.endpoint)?;
    let service = Images { binding, client };
    let running = timeout(
        Duration::from_secs(15),
        service.serve(rmcp::transport::stdio()),
    )
    .await
    .map_err(|_| "timeout")?
    .map_err(|_| "mcp_failed")?;
    running.waiting().await.map_err(|_| "mcp_failed")?;
    Ok(())
}
