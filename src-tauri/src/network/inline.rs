// Large multi-image responses can exceed the WebView's maximum string length.
// Leave the provider envelope intact, replacing inline bytes with staged handles.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs::OpenOptions,
    io::Write,
    path::{Path, PathBuf},
};

pub(crate) const THRESHOLD: usize = 4 * 1024 * 1024;

pub(super) struct StagedFiles {
    directory: PathBuf,
    ids: Vec<String>,
}

impl StagedFiles {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            directory: root.join("staging"),
            ids: Vec::new(),
        }
    }

    pub(super) fn write(&mut self, bytes: &[u8]) -> Result<String, String> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(self.directory.join(&id))
            .map_err(|e| e.to_string())?;
        let url = format!("staged:{id}");
        self.ids.push(id);
        file.write_all(bytes).map_err(|e| e.to_string())?;
        Ok(url)
    }

    pub(super) fn commit(mut self) -> Vec<String> {
        self.ids.drain(..).map(|id| format!("staged:{id}")).collect()
    }

    fn decode(&mut self, encoded: &str) -> Result<String, String> {
        let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
        self.write(&bytes)
    }

    fn file(&mut self, value: &mut Value) -> Result<(), String> {
        if let Some(data) = value["url"].as_str().filter(|url| url.starts_with("data:image/")) {
            value["url"] = Value::String(self.write(&crate::assets::decode_data_url(data)?)?);
        }
        Ok(())
    }
}

impl Drop for StagedFiles {
    fn drop(&mut self) {
        for id in &self.ids {
            let _ = std::fs::remove_file(self.directory.join(id));
        }
    }
}

fn items<'a>(value: &'a mut Value, key: &str) -> impl Iterator<Item = &'a mut Value> {
    value.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten()
}

fn compact_images(body: &mut Value, staged: &mut StagedFiles) -> Result<(), String> {
    for candidate in items(body, "candidates") {
        let Some(content) = candidate.get_mut("content") else {
            continue;
        };
        for part in items(content, "parts") {
            if let Some(fields) = part.as_object_mut() {
                fields.remove("thoughtSignature");
                if fields.get("thought") == Some(&Value::Bool(true)) {
                    fields.remove("inlineData");
                    continue;
                }
            }
            if let Some(data) = part["inlineData"]["data"].as_str().filter(|s| !s.is_empty()) {
                let url = staged.decode(data)?;
                let mime = part["inlineData"]["mimeType"].clone();
                part["inlineData"].take();
                part["fileData"] = json!({"fileUri":url,"mimeType":mime});
            }
        }
    }
    for step in items(body, "steps") {
        if step["type"] != "model_output" {
            continue;
        }
        for part in items(step, "content") {
            if part["type"] == "image" {
                if let Some(data) = part["data"].as_str().filter(|s| !s.is_empty()) {
                    let url = staged.decode(data)?;
                    part["data"].take();
                    part["uri"] = Value::String(url);
                }
            }
        }
    }
    for item in items(body, "data") {
        if let Some(data) = item["b64_json"].as_str().filter(|s| !s.is_empty()) {
            let url = staged.decode(data)?;
            item["b64_json"].take();
            item["url"] = Value::String(url);
        }
    }
    for key in ["images", "layers"] {
        for item in items(body, key) {
            staged.file(item)?;
        }
    }
    for key in ["image", "svg", "preview_image"] {
        if let Some(item) = body.get_mut(key) {
            staged.file(item)?;
        }
    }
    Ok(())
}

pub(crate) fn compact(root: &Path, bytes: impl AsRef<[u8]>, batch: bool) -> Result<(String, Vec<String>), String> {
    let raw = bytes.as_ref();
    if raw.len() < THRESHOLD {
        return Ok((String::from_utf8_lossy(raw).into_owned(), Vec::new()));
    }
    let Ok(mut response) = serde_json::from_slice::<Value>(raw) else {
        // Let the normal invalid-response / invalid-row handler report the error.
        return Ok((String::from_utf8_lossy(raw).into_owned(), Vec::new()));
    };
    drop(bytes);
    let mut staged = StagedFiles::new(root);
    if batch {
        if let Some(body) = response.get_mut("response") {
            compact_images(body, &mut staged)?;
        }
    } else {
        compact_images(&mut response, &mut staged)?;
    }
    Ok((response.to_string(), staged.commit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_stages_only_final_images_and_keeps_the_request_key() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("staging")).unwrap();
        let data = vec![123_u8; THRESHOLD];
        let row = json!({"key":"id","response":{"candidates":[{"content":{"parts":[
          {"thought":true,"inlineData":{"data":"YQ=="}},
          {"inlineData":{"mimeType":"image/png","data":STANDARD.encode(&data)},"thoughtSignature":"large"},
          {"fileData":{"fileUri":"https://example.com/image.png","mimeType":"image/png"}}
        ]}}]}});
        let (body, handles) = compact(root.path(), row.to_string(), true).unwrap();
        assert!(body.len() < 1024 && !body.contains("thoughtSignature"));
        let parsed: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["key"], "id");
        assert_eq!(handles.len(), 1);
        let parts = &parsed["response"]["candidates"][0]["content"]["parts"];
        assert_eq!(parts[1]["fileData"]["fileUri"], handles[0]);
        assert_eq!(parts[2]["fileData"]["fileUri"], "https://example.com/image.png");
        assert_eq!(
            std::fs::read(
                root.path()
                    .join("staging")
                    .join(handles[0].strip_prefix("staged:").unwrap())
            )
            .unwrap(),
            data
        );
    }

    #[test]
    fn invalid_image_rolls_back_earlier_files() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("staging");
        std::fs::create_dir(&directory).unwrap();
        let mut value = json!({"steps":[{"type":"model_output","content":[
            {"type":"image","data":"YQ=="},{"type":"image","data":"!"}
        ]}]});
        assert!(compact_images(&mut value, &mut StagedFiles::new(root.path())).is_err());
        assert_eq!(std::fs::read_dir(directory).unwrap().count(), 0);
    }

    #[test]
    fn keeps_provider_metadata_and_accepts_nested_files() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("staging")).unwrap();
        let mut files = StagedFiles::new(root.path());
        let mut body = json!({"data":[{"b64_json":"YQ==","media_type":"image/png"}],
        "steps":[{"type":"model_output","content":[{"type":"image","data":"Yg==","mime_type":"image/jpeg"}]}],
        "layers":[{"url":"data:image/png;base64,Yw=="}]});
        compact_images(&mut body, &mut files).unwrap();
        assert_eq!(files.ids.len(), 3);
        assert_eq!(body["steps"][0]["content"][0]["mime_type"], "image/jpeg");
        assert!(body["data"][0]["url"].as_str().unwrap().starts_with("staged:"));
        assert!(body["layers"][0]["url"].as_str().unwrap().starts_with("staged:"));
    }
}
