use crate::storage::Store;
use futures_util::StreamExt;
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, sync::Mutex};
use tauri::ipc::Channel;
use tokio::sync::watch;

pub(crate) mod inline;
mod recraft;

pub(crate) fn credential(app: &tauri::AppHandle, provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&app.config().identifier, provider).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn credential_save(app: tauri::AppHandle, provider: String, secret: String) -> Result<(), String> {
    credential(&app, &provider)?
        .set_password(&secret)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn credential_present(app: tauri::AppHandle, provider: String) -> Result<bool, String> {
    match credential(&app, &provider)?.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn credential_remove(app: tauri::AppHandle, provider: String) -> Result<(), String> {
    match credential(&app, &provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn credential_check(app: tauri::AppHandle, provider: String) -> Result<(), String> {
    // Only authenticated read-only operations; never generate an image to probe credentials.
    let (url, header, prefix) = match provider.as_str() {
        "openrouter" => ("https://openrouter.ai/api/v1/key", "Authorization", "Bearer "),
        "google" => (
            "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
            "x-goog-api-key",
            "",
        ),
        _ => return Err("unsupported".into()),
    };
    let secret = credential(&app, &provider)?.get_password().map_err(|e| e.to_string())?;
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .header(header, format!("{prefix}{secret}"))
        .send()
        .await
        .map_err(|_| "Connection failed")?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", response.status().as_u16()))
    }
}

#[tauri::command]
pub async fn writer_discover_efforts(
    app: tauri::AppHandle,
    provider: String,
    endpoint: String,
    model: String,
    secret: Option<String>,
) -> Result<Vec<String>, String> {
    let secret = match secret.filter(|value| !value.trim().is_empty()) {
        Some(value) => value,
        None => credential(&app, &provider)?
            .get_password()
            .map_err(|_| "Credential unavailable")?,
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| "Discovery unavailable")?;
    let response = client
        .get(format!("{}/models", endpoint.trim_end_matches('/')))
        .bearer_auth(secret)
        .send()
        .await
        .map_err(|_| "Discovery failed")?
        .error_for_status()
        .map_err(|_| "Discovery failed")?;
    let data: Value = response.json().await.map_err(|_| "Invalid model list")?;
    let models = data.get("data").and_then(Value::as_array).ok_or("Invalid model list")?;
    let entry = models
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(&model));
    let Some(levels) = entry
        .and_then(|item| item.pointer("/reasoning/supported_efforts"))
        .and_then(Value::as_array)
    else {
        return Ok(Vec::new());
    };
    let mut result = Vec::new();
    for level in levels {
        let value = level.as_str().ok_or("Invalid reasoning level")?;
        if value.is_empty()
            || value.len() > 32
            || !value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("Invalid reasoning level".into());
        }
        if !result.iter().any(|item| item == value) {
            result.push(value.to_owned());
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    #[serde(default)]
    pub stage_images: bool,
    pub url: String,
    pub method: String,
    pub provider: String,
    pub auth_header: String,
    pub auth_prefix: String,
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<Value>,
    pub multipart: Option<Vec<MultipartPart>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultipartPart {
    name: String,
    text: Option<String>,
    data_url: Option<String>,
    file_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    status: u16,
    body: String,
    retry_after: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    staged: Vec<String>,
}

fn prepare(app: &tauri::AppHandle, request: HttpRequest) -> Result<reqwest::RequestBuilder, String> {
    let secret = credential(app, &request.provider)?
        .get_password()
        .map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|e| e.to_string())?;
    let method = reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|e| e.to_string())?;
    let mut builder = client
        .request(method, request.url)
        .header(request.auth_header, format!("{}{}", request.auth_prefix, secret));
    if let Some(timeout_ms) = request.timeout_ms {
        builder = builder.timeout(std::time::Duration::from_millis(timeout_ms));
    }
    for (name, value) in request.headers {
        builder = builder.header(name, value);
    }
    if let Some(parts) = request.multipart {
        let mut form = reqwest::multipart::Form::new();
        for part in parts {
            if let Some(data) = part.data_url {
                let mime = data
                    .strip_prefix("data:")
                    .and_then(|v| v.split_once(';'))
                    .map(|v| v.0)
                    .ok_or("Invalid media type")?;
                let file = reqwest::multipart::Part::bytes(crate::assets::decode_data_url(&data)?)
                    .file_name(part.file_name.unwrap_or_else(|| "image.png".into()))
                    .mime_str(mime)
                    .map_err(|e| e.to_string())?;
                form = form.part(part.name, file);
            } else if let Some(text) = part.text {
                form = form.text(part.name, text);
            }
        }
        builder = builder.multipart(form);
    } else if let Some(body) = request.body {
        builder = builder.json(&body);
    }
    Ok(builder)
}

fn transport_error(error: reqwest::Error) -> Value {
    let message = error.to_string();
    if error.is_builder() {
        return Value::String(message);
    }
    serde_json::json!({ "networkError": message })
}

#[tauri::command]
pub async fn http_request(
    app: tauri::AppHandle,
    store: tauri::State<'_, Store>,
    request: HttpRequest,
) -> Result<HttpResponse, Value> {
    let is_recraft = request.provider == "recraft";
    let stage_images = request.stage_images;
    let response = prepare(&app, request)?.send().await.map_err(transport_error)?;
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let multipart = is_recraft
        && response.status().is_success()
        && response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value
                    .split(';')
                    .next()
                    .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("multipart/form-data"))
            });
    let (body, staged) = if multipart {
        (recraft::multipart_result(&store, response).await?, Vec::new())
    } else if stage_images && response.status().is_success() {
        let bytes = response.bytes().await.map_err(transport_error)?;
        let root = store.root.clone();
        tauri::async_runtime::spawn_blocking(move || inline::compact(&root, bytes, false))
            .await
            .map_err(|e| e.to_string())??
    } else {
        (response.text().await.map_err(transport_error)?, Vec::new())
    };
    Ok(HttpResponse {
        status,
        body,
        retry_after,
        staged,
    })
}

#[tauri::command]
pub async fn http_stream(app: tauri::AppHandle, request: HttpRequest, channel: Channel<Vec<u8>>) -> Result<(), String> {
    let response = prepare(&app, request)?.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        return Err(format!(
            "{}: {}",
            status,
            response.text().await.map_err(|e| e.to_string())?
        ));
    }
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        channel
            .send(chunk.map_err(|e| e.to_string())?.to_vec())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Default)]
pub struct WriterStreams(Mutex<HashMap<String, watch::Sender<()>>>);

#[tauri::command]
pub fn writer_stream_open(streams: tauri::State<WriterStreams>) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let (lifetime, _) = watch::channel(());
    streams
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .insert(id.clone(), lifetime);
    Ok(id)
}

#[tauri::command]
pub fn writer_stream_close(streams: tauri::State<WriterStreams>, id: String) -> Result<(), String> {
    streams.0.lock().map_err(|error| error.to_string())?.remove(&id);
    Ok(())
}

#[tauri::command]
pub async fn writer_stream(
    app: tauri::AppHandle,
    streams: tauri::State<'_, WriterStreams>,
    id: String,
    request: HttpRequest,
    channel: Channel<Vec<u8>>,
) -> Result<(), String> {
    let mut lifetime = streams
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .get(&id)
        .map(watch::Sender::subscribe)
        .ok_or("cancelled")?;
    tokio::select! {
        biased;
        _ = lifetime.changed() => Err("cancelled".into()),
        result = http_stream(app, request, channel) => result,
    }
}
