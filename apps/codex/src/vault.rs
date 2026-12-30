use crate::{Key, Result, config::Binding};
#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store;
#[cfg(target_os = "linux")]
use dbus_secret_service_keyring_store::Store;
use keyring_core::{CredentialStore, Entry};
#[cfg(target_os = "windows")]
use windows_native_keyring_store::Store;
use zeroize::Zeroizing;

fn entry(binding: &Binding) -> Result<Entry> {
    let service = format!("com.strayhum.modelport.codex:{}", binding.endpoint.base());
    let store: std::sync::Arc<CredentialStore> =
        Store::new().map_err(|_| "keychain_unavailable")?;
    Entry::new_in_store(&store, &service, &binding.id).map_err(|_| "keychain_unavailable")
}

pub fn get(binding: &Binding) -> Result<Key> {
    entry(binding)?
        .get_password()
        .map(Zeroizing::new)
        .map_err(|_| "keychain_unavailable")
}

pub fn store(binding: &Binding, key: &str) -> Result<()> {
    entry(binding)?
        .set_password(key)
        .map_err(|_| "keychain_unavailable")
}

pub fn delete(binding: &Binding) -> Result<()> {
    match entry(binding)?.delete_credential() {
        Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
        _ => Err("keychain_unavailable"),
    }
}
