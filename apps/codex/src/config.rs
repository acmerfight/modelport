use crate::{Result, api::Endpoint, vault};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use toml_edit::{Array, DocumentMut, Item, Table, value};
use uuid::Uuid;

const PROVIDER: &str = "modelport";
const TABLES: [&str; 2] = ["model_providers", "mcp_servers"];
const PREFS: [&str; 5] = [
    "model_provider",
    "model",
    "model_reasoning_effort",
    "model_catalog_json",
    "web_search",
];

#[derive(Clone, Serialize, Deserialize)]
pub struct Binding {
    pub id: String,
    pub endpoint: Endpoint,
    pub model: String,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    binding: Binding,
    original: String,
    installed: String,
}

fn read(file: &Path) -> Result<String> {
    match fs::symlink_metadata(file) {
        Ok(meta) if meta.is_file() && meta.len() < 4 * 1024 * 1024 => {
            fs::read_to_string(file).map_err(|_| "invalid_config")
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        _ => Err("invalid_config"),
    }
}

fn parse(text: &str) -> Result<DocumentMut> {
    text.parse().map_err(|_| "invalid_config")
}

fn atomic(file: &Path, bytes: &[u8]) -> Result<()> {
    let mut tmp =
        NamedTempFile::new_in(file.parent().ok_or("write_failed")?).map_err(|_| "write_failed")?;
    tmp.write_all(bytes)
        .and_then(|()| tmp.as_file().sync_all())
        .map_err(|_| "write_failed")?;
    tmp.persist(file).map_err(|_| "write_failed")?;
    Ok(())
}

fn lock(home: &Path) -> Result<File> {
    crate::files::create_private_dir(home, true).map_err(|_| "write_failed")?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(home.join(".modelport.lock"))
        .map_err(|_| "write_failed")?;
    file.try_lock().map_err(|_| "setup_in_progress")?;
    Ok(file)
}

fn path(home: &Path, id: &str) -> PathBuf {
    home.join(format!(".modelport-{id}.json"))
}

fn receipt(home: &Path, doc: &DocumentMut) -> Result<Option<Receipt>> {
    let Some(args) = doc
        .get(TABLES[0])
        .and_then(|table| table.get(PROVIDER))
        .and_then(|provider| provider.get("auth"))
        .and_then(|auth| auth.get("args"))
        .and_then(Item::as_array)
    else {
        return Ok(None);
    };
    if args.get(0).and_then(|v| v.as_str()) != Some("credential") {
        return Ok(None);
    }
    let id = args
        .get(1)
        .and_then(|v| v.as_str())
        .ok_or("invalid_config")?;
    Uuid::try_parse(id).map_err(|_| "invalid_config")?;
    let r: Receipt = serde_json::from_str(&read(&path(home, id))?).map_err(|_| "invalid_config")?;
    if r.binding.id != id
        || doc[TABLES[0]][PROVIDER]
            .get("base_url")
            .and_then(Item::as_str)
            != Some(&r.binding.endpoint.base())
    {
        return Err("config_changed");
    }
    Ok(Some(r))
}

pub fn binding(home: &Path, id: &str) -> Result<Binding> {
    let doc = parse(&read(&home.join("config.toml"))?)?;
    receipt(home, &doc)?
        .map(|s| s.binding)
        .filter(|b| {
            b.id == id
                && (doc
                    .get(TABLES[1])
                    .and_then(|servers| servers.get(PROVIDER))
                    .and_then(|m| m.get("url"))
                    .and_then(Item::as_str)
                    == Some(&b.endpoint.mcp()))
        })
        .ok_or("config_changed")
}

fn set_table(doc: &mut DocumentMut, group: &str, item: Item) -> Result<()> {
    if !doc.contains_key(group) {
        let mut table = Table::new();
        table.set_implicit(true);
        doc[group] = Item::Table(table);
    }
    let table = doc[group].as_table_mut().ok_or("invalid_config")?;
    table.insert(PROVIDER, item);
    Ok(())
}

fn select(doc: &DocumentMut) -> Result<String> {
    let mut saved = DocumentMut::new();
    for k in PREFS {
        if let Some((key, item)) = doc.as_table().get_key_value(k) {
            saved.as_table_mut().insert_formatted(key, item.clone());
        }
    }
    for group in TABLES {
        if let Some(item) = doc.get(group).and_then(|t| t.get(PROVIDER)) {
            set_table(&mut saved, group, item.clone())?;
        }
    }
    Ok(saved.to_string())
}

fn shell_arg(exe: &str) -> Result<String> {
    // Codex runs this helper via the platform shell, unlike provider.auth.command.
    if exe.chars().any(char::is_control)
        || (cfg!(windows) && exe.contains(['"', '%', '!', '^', '&', '|', '<', '>']))
    {
        return Err("invalid_path");
    }
    let cmd = if cfg!(windows) {
        format!("\"{exe}\"")
    } else {
        format!("'{}'", exe.replace('\'', "'\\''"))
    };
    Ok(cmd)
}

fn remote_server(exe: &str, b: &Binding, home: &Path) -> Result<Table> {
    let cmd = shell_arg(exe)?;
    // The MCP helper has a restricted environment which omits CODEX_HOME.
    let dir = shell_arg(home.to_str().ok_or("invalid_path")?)?;
    let mut server = Table::new();
    server["url"] = value(b.endpoint.mcp());
    server["http_headers_helper"] = value(format!("{cmd} mcp-headers {} {dir}", b.id));
    Ok(server)
}

fn configure(doc: &mut DocumentMut, exe: &str, b: &Binding, home: &Path) -> Result<()> {
    let mut provider = Table::new();
    provider["name"] = value("ModelPort");
    provider["base_url"] = value(b.endpoint.base());
    provider["wire_api"] = value("responses");
    provider["request_max_retries"] = value(0);
    provider["stream_max_retries"] = value(0);
    provider["stream_idle_timeout_ms"] = value(300000);
    let mut headers = Table::new();
    headers["X-ModelPort-Image-References"] = value("v1");
    provider["http_headers"] = Item::Table(headers);
    let mut auth = Table::new();
    auth["command"] = value(exe);
    auth["args"] = value(Array::from_iter(["credential", &b.id]));
    auth["timeout_ms"] = value(10000);
    auth["refresh_interval_ms"] = value(60000);
    provider["auth"] = Item::Table(auth);
    let mut mcp = remote_server(exe, b, home)?;
    mcp["tool_timeout_sec"] = value(300);
    mcp["enabled_tools"] = value(Array::from_iter(["generate_image", "edit_image"]));
    set_table(doc, TABLES[0], Item::Table(provider))?;
    set_table(doc, TABLES[1], Item::Table(mcp))?;
    doc["model_provider"] = value(PROVIDER);
    doc["model"] = value(&b.model);
    doc.remove("model_catalog_json");
    doc.remove("model_reasoning_effort");
    if !doc.contains_key("web_search") {
        doc["web_search"] = value("live");
    }
    Ok(())
}

fn restore(doc: &mut DocumentMut, receipt: &Receipt) -> Result<()> {
    let old = parse(&receipt.original)?;
    let installed = parse(&receipt.installed)?;
    for k in PREFS {
        if doc.get(k).and_then(Item::as_str) == installed.get(k).and_then(Item::as_str) {
            doc.remove(k);
            if let Some((key, item)) = old.as_table().get_key_value(k) {
                doc.as_table_mut().insert_formatted(key, item.clone());
            }
        }
    }
    for group in TABLES {
        let previous = old.get(group).and_then(|t| t.get(PROVIDER));
        if let Some(item) = doc.get_mut(group) {
            let table = item.as_table_mut().ok_or("invalid_config")?;
            let expected = installed
                .get(group)
                .and_then(|t| t.get(PROVIDER))
                .ok_or("invalid_config")?;
            if table
                .get(PROVIDER)
                .is_some_and(|v| v.to_string() != expected.to_string())
            {
                return Err("config_changed");
            }
            table.remove(PROVIDER);
            if table.is_empty() && table.is_implicit() {
                doc.remove(group);
            }
        }
        if let Some(item) = previous {
            set_table(doc, group, item.clone())?;
        }
    }
    Ok(())
}

fn replace(file: &Path, before: &str, doc: &DocumentMut) -> Result<()> {
    let output = doc.to_string();
    parse(&output)?;
    if read(file)? != before {
        return Err("config_changed");
    }
    atomic(file, output.as_bytes())
}

fn forget(home: &Path, b: &Binding) -> Result<()> {
    vault::delete(b)?;
    fs::remove_file(path(home, &b.id)).map_err(|_| "cleanup_failed")
}

pub fn setup(
    home: &Path,
    exe: &Path,
    endpoint: Endpoint,
    model: &str,
    key: &str,
) -> Result<String> {
    let _lock = lock(home)?;
    let file = home.join("config.toml");
    let before = read(&file)?;
    let mut doc = parse(&before)?;
    let prior = receipt(home, &doc)?;
    if let Some(old) = &prior {
        restore(&mut doc, old)?;
    }
    let original = select(&doc)?;
    let binding = Binding {
        id: Uuid::new_v4().to_string(),
        endpoint,
        model: model.to_owned(),
    };
    configure(
        &mut doc,
        exe.to_str().ok_or("invalid_path")?,
        &binding,
        home,
    )?;
    let record = Receipt {
        binding,
        original,
        installed: select(&doc)?,
    };
    let b = &record.binding;
    atomic(
        &path(home, &b.id),
        &serde_json::to_vec(&record).map_err(|_| "invalid_config")?,
    )?;
    if let Err(code) = vault::store(b, key).and_then(|()| replace(&file, &before, &doc)) {
        forget(home, b)?;
        return Err(code);
    }
    if let Some(old) = prior {
        forget(home, &old.binding)?;
    }
    Ok(doc["web_search"].as_str().unwrap_or_default().to_owned())
}

pub fn uninstall(home: &Path) -> Result<()> {
    let _lock = lock(home)?;
    let file = home.join("config.toml");
    let before = read(&file)?;
    let mut doc = parse(&before)?;
    let Some(record) = receipt(home, &doc)? else {
        return Err("not_configured");
    };
    restore(&mut doc, &record)?;
    replace(&file, &before, &doc)?;
    forget(home, &record.binding)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn given_preferences_when_installing_then_clients_share_one_secret_free_config() {
        let mut doc = parse(
            "# keep\nmodel='old'\nweb_search='disabled'\n[model_providers.office]\nname='office'\n[mcp_servers.drive]\ncommand='drive'\n",
        ).unwrap();
        let original = select(&doc).unwrap();
        let b = Binding {
            id: Uuid::new_v4().to_string(),
            endpoint: Endpoint::Hosted,
            model: "authorized".into(),
        };
        configure(
            &mut doc,
            "/Example Folder/modelport",
            &b,
            Path::new("/home"),
        )
        .unwrap();
        let s = doc.to_string();
        assert!(s.contains("# keep"));
        assert!(!s.contains("env_key") && !s.contains("bearer_token"));
        let mut doc = parse(&s).unwrap();
        assert_eq!(doc["model"].as_str(), Some("authorized"));
        assert_eq!(doc["web_search"].as_str(), Some("disabled"));
        assert_eq!(
            doc[TABLES[0]][PROVIDER]["auth"]["args"][0].as_str(),
            Some("credential")
        );
        let server = &doc[TABLES[1]][PROVIDER];
        assert_eq!(server["url"].as_str(), Some("https://api.strayhum.com/mcp"));
        assert!(server.get("command").is_none() && server.get("http_headers").is_none());
        let helper = server["http_headers_helper"].as_str().unwrap();
        assert!(helper.contains(&b.id) && helper.contains("/home"));
        assert_eq!(
            doc[TABLES[0]][PROVIDER]["http_headers"]["X-ModelPort-Image-References"].as_str(),
            Some("v1")
        );
        let tools = doc[TABLES[1]][PROVIDER]["enabled_tools"]
            .as_array()
            .unwrap();
        assert_eq!(
            tools.iter().filter_map(|t| t.as_str()).collect::<Vec<_>>(),
            ["generate_image", "edit_image"]
        );
        let receipt = Receipt {
            binding: b,
            original,
            installed: select(&doc).unwrap(),
        };
        doc["web_search"] = value("indexed");
        doc["mcp_servers"]["drive"]["command"] = value("drive2");
        restore(&mut doc, &receipt).unwrap();
        assert_eq!(doc["model"].as_str(), Some("old"));
        assert_eq!(doc["web_search"].as_str(), Some("indexed"));
        assert_eq!(
            doc["model_providers"]["office"]["name"].as_str(),
            Some("office")
        );
        assert_eq!(
            doc["mcp_servers"]["drive"]["command"].as_str(),
            Some("drive2")
        );
        assert!(!doc.to_string().contains("modelport"));
        assert!(doc.to_string().contains("# keep"));
    }
    #[test]
    fn given_broken_preferences_when_setting_up_then_no_credentials_or_files_are_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.toml");
        let broken = "[broken";
        fs::write(&config, broken).unwrap();
        assert_eq!(
            setup(
                dir.path(),
                Path::new("test"),
                Endpoint::Hosted,
                "example",
                "unused",
            ),
            Err("invalid_config")
        );
        assert_eq!(read(&config).unwrap(), broken);
    }
    #[test]
    fn given_a_concurrent_edit_when_saving_then_the_users_edit_wins() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("config.toml");
        atomic(&file, b"model='changed'").unwrap();
        assert_eq!(
            replace(&file, "", &DocumentMut::new()),
            Err("config_changed")
        );
        assert_eq!(read(&file).unwrap(), "model='changed'");
    }
}
