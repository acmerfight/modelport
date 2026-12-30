use crate::Result;
use reqwest::{StatusCode, redirect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{num::NonZeroU16, time::Duration};

const MCP_VERSION: &str = "2025-11-25";

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
pub enum Endpoint {
    Hosted,
    Local(NonZeroU16),
}

impl Endpoint {
    pub fn mcp(self) -> String {
        format!("{}/mcp", self.base().trim_end_matches("/v1"))
    }

    pub fn base(self) -> String {
        match self {
            Self::Hosted => "https://api.strayhum.com/v1".to_owned(),
            Self::Local(port) => format!("http://127.0.0.1:{port}/v1"),
        }
    }
}

pub struct Client {
    endpoint: Endpoint,
    http: reqwest::Client,
}

#[derive(Deserialize)]
pub struct Plan {
    status: String,
    default_model: Option<String>,
    pub available_points: f64,
    pub included_points: f64,
    pub expires_at: String,
    pub key_expires_at: Option<String>,
}

#[derive(Deserialize)]
struct Model {
    slug: String,
    use_responses_lite: bool,
}
#[derive(Deserialize)]
struct Catalog {
    models: Vec<Model>,
}

#[derive(Deserialize)]
struct Capabilities {
    data: Vec<Capability>,
}
#[derive(Deserialize)]
struct Capability {
    id: String,
    hosted_tools: Vec<String>,
    input: Vec<String>,
}

fn select(catalog: Catalog, capabilities: Capabilities, preferred: &str) -> Result<String> {
    catalog
        .models
        .into_iter()
        .filter(|model| {
            !model.use_responses_lite
                && capabilities.data.iter().any(|c| {
                    c.id == model.slug
                        && c.input.iter().any(|s| s == "image")
                        && ["web_search", "image_generation"]
                            .iter()
                            .all(|tool| c.hosted_tools.iter().any(|s| s == tool))
                })
        })
        .min_by_key(|m| m.slug != preferred)
        .map(|m| m.slug)
        .ok_or("no_compatible_model")
}

fn transport_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else {
        "request_failed"
    }
}

impl Client {
    pub fn new(endpoint: Endpoint) -> Result<Self> {
        let http = reqwest::Client::builder()
            .redirect(redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "http_unavailable")?;
        Ok(Self { endpoint, http })
    }

    async fn request(&self, key: &str, route: &str) -> Result<Value> {
        let res = self
            .http
            .get(format!("{}/{}", self.endpoint.base(), route))
            .bearer_auth(key)
            .send()
            .await
            .map_err(transport_error)?;
        match res.status() {
            StatusCode::OK => serde_json::from_slice(&Self::read(res, 16 * 1024 * 1024).await?)
                .map_err(|_| "unexpected_response"),
            StatusCode::UNAUTHORIZED => Err("invalid_api_key"),
            StatusCode::FORBIDDEN => Err("access_denied"),
            StatusCode::PAYMENT_REQUIRED => Err("insufficient_quota"),
            StatusCode::TOO_MANY_REQUESTS => Err("rate_limited"),
            _ => Err("request_failed"),
        }
    }

    async fn read(mut res: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(transport_error)? {
            if data.len() + chunk.len() > limit {
                return Err("response_too_large");
            }
            data.extend_from_slice(&chunk);
        }
        Ok(data)
    }

    async fn rpc(&self, key: &str, message: Value) -> Result<Value> {
        let res = self
            .http
            .post(self.endpoint.mcp())
            .bearer_auth(key)
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", MCP_VERSION)
            .json(&message)
            .send()
            .await
            .map_err(transport_error)?;
        if res.status() == StatusCode::ACCEPTED && message.get("id").is_none() {
            return Ok(Value::Null);
        }
        if res.status() != StatusCode::OK {
            return Err("mcp_unavailable");
        }
        let mime = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next());
        let sse = match mime.map(str::trim) {
            Some("text/event-stream") => true,
            Some("application/json") => false,
            _ => return Err("mcp_unavailable"),
        };
        let data = Self::read(res, 64 * 1024).await?;
        // The stateless gateway sends a single response, optionally
        // preceded by SSE keepalive comments. A JSON-RPC error can also be HTTP 200.
        let payload = if sse {
            std::str::from_utf8(&data)
                .map_err(|_| "mcp_unavailable")?
                .lines()
                .filter_map(|line| line.strip_prefix("data:"))
                .collect::<Vec<_>>()
                .join("\n")
                .into_bytes()
        } else {
            data
        };
        let reply: Value = serde_json::from_slice(&payload).map_err(|_| "mcp_unavailable")?;
        if reply["jsonrpc"] != "2.0" || reply["id"] != message["id"] || reply.get("error").is_some()
        {
            return Err("mcp_unavailable");
        }
        Ok(reply)
    }

    async fn check_mcp(&self, key: &str) -> Result<()> {
        let reply = self
            .rpc(
                key,
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                    "protocolVersion":MCP_VERSION,"capabilities":{},
                    "clientInfo":{"name":"modelport","version":env!("CARGO_PKG_VERSION")}
                }}),
            )
            .await?;
        if reply["result"]["protocolVersion"] != MCP_VERSION
            || !reply["result"]["capabilities"]["tools"].is_object()
        {
            return Err("mcp_unavailable");
        }
        self.rpc(
            key,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        )
        .await?;
        let list = self
            .rpc(key, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
            .await?;
        let tools = list["result"]["tools"]
            .as_array()
            .ok_or("mcp_unavailable")?;
        if !["generate_image", "edit_image"]
            .iter()
            .all(|name| tools.iter().any(|tool| tool["name"] == *name))
        {
            return Err("mcp_unavailable");
        }
        Ok(())
    }

    pub async fn verify(&self, key: &str) -> Result<(String, Plan)> {
        let plan: Plan = serde_json::from_value(self.request(key, "usage").await?)
            .map_err(|_| "unexpected_response")?;
        match plan.status.as_str() {
            "active" => {}
            "expired" => return Err("subscription_expired"),
            "exhausted" => return Err("insufficient_quota"),
            _ => return Err("unexpected_response"),
        }
        let catalog: Catalog = serde_json::from_value(self.request(key, "models").await?)
            .map_err(|_| "catalog_unavailable")?;
        let preferred = plan.default_model.as_deref().unwrap_or("gpt-6.3-astra");
        let capabilities = serde_json::from_value(self.request(key, "capabilities").await?)
            .map_err(|_| "catalog_unavailable")?;
        let model = select(catalog, capabilities, preferred)?;
        self.check_mcp(key).await?;
        Ok((model, plan))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn given_a_text_only_default_when_configuring_then_only_a_full_tool_model_is_selected() {
        let catalog = || Catalog {
            models: ["preferred", "lite", "other"]
                .into_iter()
                .map(|id| Model {
                    slug: id.into(),
                    use_responses_lite: id == "lite",
                })
                .collect(),
        };
        let capabilities = || Capabilities {
            data: ["preferred", "lite", "other"]
                .into_iter()
                .map(|id| Capability {
                    id: id.into(),
                    input: vec!["image".into()],
                    hosted_tools: if id == "preferred" {
                        vec!["web_search".into()]
                    } else {
                        vec!["web_search".into(), "image_generation".into()]
                    },
                })
                .collect(),
        };
        assert_eq!(
            select(catalog(), capabilities(), "preferred").unwrap(),
            "other"
        );
        assert_eq!(
            select(catalog(), Capabilities { data: vec![] }, "preferred"),
            Err("no_compatible_model")
        );
    }
}
