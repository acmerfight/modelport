use crate::Result;
use reqwest::{Method, StatusCode, redirect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{num::NonZeroU16, time::Duration};

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
pub enum Endpoint {
    Hosted,
    Local(NonZeroU16),
}

impl Endpoint {
    pub fn base(self) -> String {
        match self {
            Self::Hosted => "https://api.strayhum.com/v1".to_owned(),
            Self::Local(port) => format!("http://127.0.0.1:{port}/v1"),
        }
    }
}

#[derive(Clone)]
pub struct Client {
    endpoint: Endpoint,
    http: reqwest::Client,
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
            .timeout(Duration::from_secs(270))
            .build()
            .map_err(|_| "http_unavailable")?;
        Ok(Self { endpoint, http })
    }

    async fn request(&self, key: &str, route: &str, body: Option<Value>) -> Result<Value> {
        let mut req = self
            .http
            .request(
                if body.is_some() {
                    Method::POST
                } else {
                    Method::GET
                },
                format!("{}/{}", self.endpoint.base(), route),
            )
            .bearer_auth(key);
        if let Some(payload) = body {
            req = req
                .header("idempotency-key", uuid::Uuid::new_v4().to_string())
                .json(&payload);
        } else {
            req = req.timeout(Duration::from_secs(15));
        }
        // An agent may dispatch its tool while the preceding turn still holds a reservation.
        // A quota_reserved refusal occurs before admission. Never retry any uncertain outcome.
        let mut backoff = [250, 500, 1000, 2000, 4000].into_iter();
        loop {
            let res = req
                .try_clone()
                .ok_or("request_failed")?
                .send()
                .await
                .map_err(transport_error)?;
            match res.status() {
                StatusCode::OK => return Self::decode(res, 16 * 1024 * 1024).await,
                StatusCode::UNAUTHORIZED => return Err("invalid_api_key"),
                StatusCode::FORBIDDEN => return Err("access_denied"),
                StatusCode::PAYMENT_REQUIRED => return Err("insufficient_quota"),
                StatusCode::TOO_MANY_REQUESTS if route == "responses" => {
                    let error = Self::decode(res, 8192).await?;
                    if error["error"]["code"] != "quota_reserved" {
                        return Err("rate_limited");
                    }
                    let delay = backoff.next().ok_or("quota_reserved")?;
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                StatusCode::TOO_MANY_REQUESTS => return Err("rate_limited"),
                _ => return Err("request_failed"),
            }
        }
    }

    async fn decode(mut res: reqwest::Response, limit: usize) -> Result<Value> {
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(transport_error)? {
            if data.len() + chunk.len() > limit {
                return Err("response_too_large");
            }
            data.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&data).map_err(|_| "unexpected_response")
    }

    pub async fn model(&self, key: &str) -> Result<String> {
        let plan = self.request(key, "usage", None).await?;
        let catalog: Catalog = serde_json::from_value(self.request(key, "models", None).await?)
            .map_err(|_| "catalog_unavailable")?;
        let preferred = plan
            .get("default_model")
            .and_then(Value::as_str)
            .unwrap_or("gpt-6.3-astra");
        let capabilities = serde_json::from_value(self.request(key, "capabilities", None).await?)
            .map_err(|_| "catalog_unavailable")?;
        select(catalog, capabilities, preferred)
    }

    pub async fn image(
        &self,
        key: &str,
        model: &str,
        prompt: &str,
        source: Option<String>,
    ) -> Result<String> {
        let mut content = vec![json!({"type":"input_text","text":prompt})];
        if let Some(url) = source {
            content.push(json!({"type":"input_image","image_url":url}));
        }
        let body = json!({
            "model":model,"store":false,"parallel_tool_calls":false,"tool_choice":"required",
            "instructions":"Generate one image. When given a reference, edit it and preserve all unrelated details.",
            "input":[{"role":"user","content":content}],
            "tools":[{"type":"image_generation","quality":"low","size":"1024x1024","output_format":"jpeg"}]
        });
        let mut reply = self.request(key, "responses", Some(body)).await?;
        if reply["status"] != "completed" {
            return Err("unexpected_response");
        }
        let file = reply["output"]
            .as_array_mut()
            .and_then(|items| {
                items.iter_mut().find(|item| {
                    item["type"] == "image_generation_call" && item["status"] == "completed"
                })
            })
            .ok_or("missing_generated_image")?;
        match file["result"].take() {
            Value::String(s) => Ok(s),
            _ => Err("missing_generated_image"),
        }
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
