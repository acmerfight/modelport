mod api;
mod config;
mod files;
mod locale;
mod vault;

use std::{
    env,
    io::{self, IsTerminal, Read, Write},
    path::PathBuf,
    process::ExitCode,
};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, &'static str>;
type Key = Zeroizing<String>;

fn home() -> Result<PathBuf> {
    let dir = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|d| d.join(".codex")))
        .ok_or("home_unavailable")?;
    if !dir.is_absolute() {
        return Err("invalid_codex_home");
    }
    Ok(dir)
}

fn read_key() -> Result<Key> {
    let input = if io::stdin().is_terminal() {
        rpassword::prompt_password(locale::PROMPT).map_err(|_| "input_unavailable")?
    } else {
        let mut buf = String::new();
        io::stdin()
            .take(256)
            .read_to_string(&mut buf)
            .map_err(|_| "input_unavailable")?;
        buf
    };
    let input = Zeroizing::new(input);
    let key = input.trim();
    if !key
        .strip_prefix("sk-month-")
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("invalid_api_key");
    }
    Ok(Zeroizing::new(key.to_owned()))
}

fn run() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let cmd = args.first().map(String::as_str).unwrap_or("setup");
    let home = match (cmd, args.get(2)) {
        ("mcp-headers", Some(dir)) if std::path::Path::new(dir).is_absolute() => PathBuf::from(dir),
        ("mcp-headers", _) => return Err("invalid_codex_home"),
        _ => home()?,
    };
    match (cmd, args.get(1..).unwrap_or_default()) {
        ("setup", rest) => {
            let endpoint = match rest {
                [] => api::Endpoint::Hosted,
                [flag, port] if flag == "--local" && env::var_os("CODEX_HOME").is_some() => {
                    api::Endpoint::Local(port.parse().map_err(|_| "invalid_port")?)
                }
                _ => return Err("bad_arguments"),
            };
            let key = read_key()?;
            let client = api::Client::new(endpoint)?;
            let model = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| "runtime_unavailable")?
                .block_on(client.model(&key))?;
            let exe = env::current_exe().map_err(|_| "executable_unavailable")?;
            config::setup(&home, &exe, endpoint, &model, &key)?;
            println!("{} {model}\n{}", locale::READY, locale::RESTART);
        }
        ("uninstall", []) => {
            config::uninstall(&home)?;
            println!("{}", locale::REMOVED);
        }
        ("credential", [id]) | ("mcp-headers", [id, _]) if !io::stdout().is_terminal() => {
            let remote = cmd == "mcp-headers";
            let binding = config::binding(&home, id)?;
            let key = vault::get(&binding)?;
            if remote {
                writeln!(
                    io::stdout().lock(),
                    "{{\"Authorization\":\"Bearer {}\"}}",
                    key.as_str()
                )
            } else {
                writeln!(io::stdout().lock(), "{}", key.as_str())
            }
            .map_err(|_| "credential_output_failed")?;
        }
        ("--version", []) => println!("modelport {}", env!("CARGO_PKG_VERSION")),
        ("--help", []) => println!("{}", locale::HELP),
        _ => return Err("bad_arguments"),
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(code) => {
            eprintln!("ModelPort [{code}] {}", locale::error(code));
            ExitCode::FAILURE
        }
    }
}
