//! Requests to a person's own Cloudflare account, made for the page.
//!
//! Cloudflare's address doesn't answer pages in a browser, and the page's
//! content rules keep it away from the web. So the page asks here, and this
//! part only talks to two places: Cloudflare's own API, and Client Vault's own
//! service on workers.dev. The key passes through; it is never kept or logged.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};
use ureq::http::{Request, Uri};

const ANSWER_MAX: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Ask {
    method: String,
    url: String,
    #[serde(default)]
    key: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    body: Option<String>,
}

#[derive(Serialize)]
pub struct Answer {
    status: u16,
    body: String,
}

/// Only Cloudflare's API and addresses like client-vault-x.name.workers.dev.
fn allowed(url: &str) -> bool {
    let Ok(uri) = url.parse::<Uri>() else {
        return false;
    };
    let (Some("https"), Some(host), Some(at)) = (uri.scheme_str(), uri.host(), uri.authority()) else {
        return false;
    };
    // No port and no name or password in front of the host.
    if at.as_str() != host || url.contains("..") {
        return false;
    }
    if host == "api.cloudflare.com" {
        return uri.path().starts_with("/client/v4/");
    }
    let Some(name) = host.strip_suffix(".workers.dev") else {
        return false;
    };
    let plain = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    match name.split_once('.') {
        Some((app, account)) => app.starts_with("client-vault") && plain(app) && plain(account),
        None => false,
    }
}

fn clean(s: &str) -> bool {
    s.bytes().all(|b| (0x20..0x7f).contains(&b))
}

fn send(ask: Ask) -> Result<Answer, String> {
    if !allowed(&ask.url) || !matches!(ask.method.as_str(), "GET" | "POST" | "PUT" | "DELETE") {
        return Err("not_allowed".into());
    }
    if !clean(&ask.key) || !clean(&ask.kind) {
        return Err("bad_request".into());
    }
    let tls = ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .tls_config(tls)
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        // A 4 MB piece of a file on a slow phone connection takes a while.
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(170)))
        .build()
        .into();
    let mut req = Request::builder().method(ask.method.as_str()).uri(&ask.url);
    if !ask.key.is_empty() {
        req = req.header("authorization", format!("Bearer {}", ask.key));
    }
    if !ask.kind.is_empty() {
        req = req.header("content-type", &ask.kind);
    }
    let sent = match ask.body {
        Some(b) => {
            let bytes = STANDARD.decode(b).map_err(|_| "bad_request".to_string())?;
            agent.run(req.body(bytes).map_err(|_| "bad_request".to_string())?)
        }
        None => agent.run(req.body(()).map_err(|_| "bad_request".to_string())?),
    };
    // The reason could hold the address, so the page only hears that it failed.
    let mut res = sent.map_err(|_| "offline".to_string())?;
    let body = res
        .body_mut()
        .with_config()
        .limit(ANSWER_MAX)
        .read_to_vec()
        .map_err(|_| "offline".to_string())?;
    Ok(Answer {
        status: res.status().as_u16(),
        body: STANDARD.encode(body),
    })
}

#[tauri::command]
pub async fn cloud_send(ask: Ask) -> Result<Answer, String> {
    tauri::async_runtime::spawn_blocking(move || send(ask))
        .await
        .map_err(|_| "offline".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_two_places() {
        for ok in [
            "https://api.cloudflare.com/client/v4/accounts?per_page=50",
            "https://client-vault-sync.vault-abc123.workers.dev/v1/hello",
        ] {
            assert!(allowed(ok), "{ok}");
        }
        for no in [
            "http://api.cloudflare.com/client/v4/accounts",
            "https://api.cloudflare.com/other",
            "https://api.cloudflare.com/client/v4/../../x",
            "https://api.cloudflare.com.example.com/client/v4/x",
            "https://api.cloudflare.com:8443/client/v4/x",
            "https://me:pw@api.cloudflare.com/client/v4/x",
            "https://api.cloudflare.com@example.com/client/v4/x",
            "https://example.com/client/v4/x",
            "https://other.name.workers.dev/v1/hello",
            "https://client-vault-test.workers.dev/v1/hello",
            "https://client-vault-test.a.b.workers.dev/v1/hello",
            "https://client-vault-test.name.workers.dev.example.com/",
            "file:///etc/passwd",
            "",
        ] {
            assert!(!allowed(no), "{no}");
        }
    }

    #[test]
    fn refuses_odd_requests() {
        let ask = |method: &str, key: &str| Ask {
            method: method.into(),
            url: "https://api.cloudflare.com/client/v4/ips".into(),
            key: key.into(),
            kind: String::new(),
            body: None,
        };
        assert_eq!(send(ask("TRACE", "")).err().as_deref(), Some("not_allowed"));
        assert_eq!(send(ask("GET", "a\r\nx: y")).err().as_deref(), Some("bad_request"));
    }
}
