use crate::storage::Store;
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{metadata::Orientation, DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Cursor, Seek},
    path::Path,
};

pub(crate) fn decode_oriented(reader: ImageReader<impl BufRead + Seek>) -> Result<DynamicImage, String> {
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().map_err(|e| e.to_string())?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    image.apply_orientation(orientation);
    Ok(image)
}

/// Called before session editors or pending writes can hold additional mask references.
pub fn purge_orphan_masks(library: &Path, db: &rusqlite::Connection) -> Result<(), String> {
    if !library.is_dir() {
        return Ok(());
    }
    fn collect(value: &Value, keep: &mut std::collections::HashSet<String>) {
        match value {
            Value::Array(values) => {
                for value in values {
                    collect(value, keep);
                }
            }
            Value::Object(values) => {
                for (key, value) in values {
                    if key == "assetId" || key == "$asset" {
                        if let Some(id) = value.as_str() {
                            keep.insert(id.to_owned());
                        }
                    }
                    collect(value, keep);
                }
            }
            _ => {}
        }
    }
    let mut keep = std::collections::HashSet::new();
    let mut statement = db
        .prepare("SELECT body FROM records WHERE collection IN ('draft','creation','tasks','batches')")
        .map_err(|e| e.to_string())?;
    let references = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for record in references {
        let value: Value = serde_json::from_str(&record.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        collect(&value, &mut keep);
    }
    let mut statement = db
        .prepare("SELECT id,body FROM records WHERE collection='masks'")
        .map_err(|e| e.to_string())?;
    let masks = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for (id, body) in masks {
        if keep.contains(&id) {
            continue;
        }
        let value: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        for (key, folder) in [("path", "assets"), ("thumbnailPath", "thumbnails")] {
            let path = Path::new(value[key].as_str().ok_or("Missing mask path")?);
            if path.parent() != Some(library.join(folder).as_path()) {
                return Err("Mask path is outside the library".into());
            }
            match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        db.execute("DELETE FROM records WHERE collection='masks' AND id=?1", [&id])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn decode_data_url(data: &str) -> Result<Vec<u8>, String> {
    let (header, encoded) = data.split_once(',').ok_or("Invalid image data URL")?;
    if !header.starts_with("data:") || !header.ends_with(";base64") {
        return Err("Expected a Base64 data URL".into());
    }
    STANDARD.decode(encoded).map_err(|e| e.to_string())
}

pub fn save_asset(store: &Store, bytes: &[u8], source: &str, staged: bool) -> Result<Value, String> {
    save_image_with_id(
        store,
        bytes,
        source,
        uuid::Uuid::new_v4().to_string(),
        "assets",
        staged,
    )
}

pub(crate) fn save_generated_with_id(store: &Store, bytes: &[u8], id: String) -> Result<Value, String> {
    save_image_with_id(store, bytes, "generated", id, "assets", false)
}

pub(crate) struct ImageRender {
    pub dimensions: (u32, u32),
    pub pixels: DynamicImage,
}

const THUMBNAIL: u32 = 480;

impl ImageRender {
    pub fn raster(image: DynamicImage, thumbnail: bool) -> Self {
        Self {
            dimensions: image.dimensions(),
            pixels: if thumbnail {
                image.thumbnail(THUMBNAIL, THUMBNAIL)
            } else {
                image
            },
        }
    }

    pub fn svg(bytes: &[u8], thumbnail: bool) -> Result<Self, String> {
        let mut options = resvg::usvg::Options::default();
        // Generated documents may contain external links. Only resolve embedded image data.
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        options.fontdb_mut().load_system_fonts();
        let tree = resvg::usvg::Tree::from_data(bytes, &options).map_err(|e| e.to_string())?;
        let size = tree.size().to_int_size();
        // Rasterize the preview directly at display size, even on an 8K canvas.
        let scale = if thumbnail {
            THUMBNAIL as f32 / tree.size().width().max(tree.size().height())
        } else {
            1.
        };
        let width = (tree.size().width() * scale).round().max(1.) as u32;
        let height = (tree.size().height() * scale).round().max(1.) as u32;
        image::Limits::default()
            .reserve_buffer(width, height, image::ColorType::Rgba8)
            .map_err(|e| e.to_string())?;
        let mut pixmap = resvg::tiny_skia::Pixmap::new(width, height).ok_or("Invalid SVG dimensions")?;
        resvg::render(
            &tree,
            resvg::tiny_skia::Transform::from_scale(scale, scale),
            &mut pixmap.as_mut(),
        );
        let png = pixmap.encode_png().map_err(|e| e.to_string())?;
        Ok(Self {
            dimensions: (size.width(), size.height()),
            pixels: image::load_from_memory_with_format(&png, ImageFormat::Png).map_err(|e| e.to_string())?,
        })
    }
}

fn save_image_with_id(
    store: &Store,
    bytes: &[u8],
    source: &str,
    id: String,
    collection: &str,
    staged: bool,
) -> Result<Value, String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    if let Ok(existing) = image_entry(store, &id) {
        return Ok(existing);
    }
    let (decoded, extension, media_type) = match image::guess_format(bytes) {
        Ok(format) => (
            ImageRender::raster(
                decode_oriented(ImageReader::with_format(Cursor::new(bytes), format))?,
                true,
            ),
            format.extensions_str()[0],
            format.to_mime_type(),
        ),
        Err(_) => (ImageRender::svg(bytes, true)?, "svg", "image/svg+xml"),
    };
    let (width, height) = decoded.dimensions;
    let root = store.library.read().map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Library folder is unavailable".into());
    }
    let path = root.join("assets").join(format!("{id}.{extension}"));
    let thumbnail = root.join("thumbnails").join(format!("{id}.png"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    decoded
        .pixels
        .save_with_format(&thumbnail, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let mut entry = json!({
        "asset": { "id": id, "mediaType": media_type, "width": width, "height": height },
        "path": path, "thumbnailPath": thumbnail, "source": source,
        "addedAt": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_millis() as u64,
        "favorite": false, "boardIds": [], "tags": [], "bytes":bytes.len(), "availability":"available",
        "provenance":{"kind":if source=="imported"{"import"}else{"generation"}}
    });
    if staged {
        entry["staged"] = json!(true);
    }
    if collection == "assets" {
        entry["unlisted"] = json!(true);
    }
    store
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "INSERT INTO records(collection,id,body) VALUES(?1,?2,?3)",
            rusqlite::params![collection, id, entry.to_string()],
        )
        .map_err(|e| e.to_string())?;
    Ok(entry)
}

pub fn entry(store: &Store, id: &str) -> Result<Value, String> {
    read_entry(store, id, "collection='assets'")
}

fn image_entry(store: &Store, id: &str) -> Result<Value, String> {
    read_entry(store, id, "collection IN ('assets','masks')")
}

fn read_entry(store: &Store, id: &str, collection_filter: &str) -> Result<Value, String> {
    let body: String = store
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .query_row(
            &format!("SELECT body FROM records WHERE {collection_filter} AND id=?1"),
            [id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mask_save(store: tauri::State<Store>, data_url: String) -> Result<Value, String> {
    save_image_with_id(
        &store,
        &decode_data_url(&data_url)?,
        "imported",
        uuid::Uuid::new_v4().to_string(),
        "masks",
        false,
    )
}

// Report the host and transport cause without copying signed URLs into diagnostics.
fn download_error(error: reqwest::Error) -> String {
    use std::error::Error;
    let host = error
        .url()
        .and_then(|url| url.host_str())
        .unwrap_or_default()
        .to_owned();
    let mut source = error.source();
    let mut cause = None;
    while let Some(inner) = source {
        if let Some(io) = inner.downcast_ref::<std::io::Error>() {
            cause = Some(io.kind().to_string());
        }
        source = inner.source();
    }
    if error.is_timeout() {
        cause = Some(std::io::ErrorKind::TimedOut.to_string());
    }
    let message = error.without_url().to_string();
    [Some(host), Some(message), cause]
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(crate) async fn download_image(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(download_error)?
        .bytes()
        .await
        .map(|bytes| bytes.to_vec())
        .map_err(download_error)
}

#[tauri::command]
pub async fn asset_import(
    store: tauri::State<'_, Store>,
    path: Option<String>,
    data_url: Option<String>,
    url: Option<String>,
    staged: Option<bool>,
) -> Result<Value, String> {
    let bytes = match (path, data_url, url) {
        (Some(path), _, _) => std::fs::read(path).map_err(|e| e.to_string())?,
        (_, Some(data), _) => decode_data_url(&data)?,
        (_, _, Some(url)) => download_image(&reqwest::Client::new(), &url).await?,
        _ => return Err("Image source required".into()),
    };
    save_asset(&store, &bytes, "imported", staged == Some(true))
}

#[tauri::command]
pub async fn asset_download(store: tauri::State<'_, Store>, url: String, result_id: String) -> Result<Value, String> {
    let result_id = uuid::Uuid::parse_str(&result_id)
        .map_err(|e| e.to_string())?
        .to_string();
    if let Ok(existing) = entry(&store, &result_id) {
        return Ok(existing);
    }
    let bytes = if let Some(id) = url.strip_prefix("staged:") {
        let id = uuid::Uuid::parse_str(id).map_err(|e| e.to_string())?;
        std::fs::read(store.root.join("staging").join(id.to_string())).map_err(|e| e.to_string())?
    } else if url.starts_with("data:") {
        decode_data_url(&url)?
    } else {
        download_image(&reqwest::Client::new(), &url).await?
    };
    let result = save_generated_with_id(&store, &bytes, result_id)?;
    if let Some(id) = url.strip_prefix("staged:") {
        let id = uuid::Uuid::parse_str(id).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(store.root.join("staging").join(id.to_string()));
    }
    Ok(result)
}

#[tauri::command]
pub fn result_stage(store: tauri::State<Store>, data_url: String) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    std::fs::write(store.root.join("staging").join(&id), decode_data_url(&data_url)?).map_err(|e| e.to_string())?;
    Ok(format!("staged:{id}"))
}

#[tauri::command]
pub fn asset_data(store: tauri::State<Store>, id: String, preview: Option<bool>) -> Result<String, String> {
    let _guard = store.library.read().map_err(|e| e.to_string())?;
    let value = image_entry(&store, &id)?;
    let preview = preview.unwrap_or(false);
    let path = value[if preview { "thumbnailPath" } else { "path" }]
        .as_str()
        .ok_or("Missing asset path")?;
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let media = if preview {
        "image/png"
    } else {
        value["asset"]["mediaType"].as_str().ok_or("Missing media type")?
    };
    Ok(format!("data:{media};base64,{}", STANDARD.encode(bytes)))
}

#[tauri::command]
pub async fn asset_image_info(store: tauri::State<'_, Store>, id: String, include_data: bool) -> Result<Value, String> {
    let _guard = store.library.read().map_err(|e| e.to_string())?;
    let entry = image_entry(&store, &id)?;
    let asset = &entry["asset"];
    let media = asset["mediaType"].as_str().ok_or("Missing media type")?;
    let path = entry["path"].as_str().ok_or("Missing asset path")?;
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mut info = if media == "image/svg+xml" {
        json!({ "width": asset["width"], "height": asset["height"], "hasOrientation": false })
    } else {
        let format = image::guess_format(&bytes).map_err(|e| e.to_string())?;
        let mut decoder = ImageReader::with_format(std::io::Cursor::new(&bytes), format)
            .into_decoder()
            .map_err(|e| e.to_string())?;
        let (mut width, mut height) = decoder.dimensions();
        let orientation = decoder.orientation().map_err(|e| e.to_string())?;
        if matches!(
            orientation,
            Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH
        ) {
            std::mem::swap(&mut width, &mut height);
        }
        json!({ "width": width, "height": height, "hasOrientation": orientation != Orientation::NoTransforms })
    };
    if include_data {
        info["dataUrl"] = json!(format!("data:{media};base64,{}", STANDARD.encode(bytes)));
    }
    Ok(info)
}

#[tauri::command]
pub fn asset_exists(store: tauri::State<Store>, id: String) -> bool {
    let Ok(_guard) = store.library.read() else {
        return false;
    };
    image_entry(&store, &id)
        .ok()
        .and_then(|v| v["path"].as_str().map(|p| Path::new(p).is_file()))
        .unwrap_or(false)
}

#[tauri::command]
pub fn asset_export(store: tauri::State<Store>, id: String, destination: String) -> Result<(), String> {
    let _guard = store.library.read().map_err(|e| e.to_string())?;
    let value = entry(&store, &id)?;
    std::fs::copy(value["path"].as_str().ok_or("Missing asset path")?, destination).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn asset_delete(app: tauri::AppHandle, id: String, confirmed_protected: bool) -> Result<(), String> {
    use tauri::Manager;
    let store = app.state::<Store>();
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let root = store.library.read().map_err(|e| e.to_string())?;
    if crate::local_resources::in_use_ids(&app, &[])?.contains(&id) {
        return Err("ASSET_IN_USE".into());
    }
    let current = entry(&store, &id)?;
    if current["favorite"].as_bool().is_none()
        || !current["boardIds"]
            .as_array()
            .is_some_and(|boards| boards.iter().all(Value::is_string))
    {
        return Err("invalid".into());
    }
    if crate::cleanup_policy::is_protected(&current) && !confirmed_protected {
        return Err("ASSET_PROTECTED_CHANGED".into());
    }
    delete_asset_locked(&store, &id, &root)
}

pub fn delete_asset_locked(store: &Store, id: &str, root: &Path) -> Result<(), String> {
    let records = {
        let db = store.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = db
            .prepare("SELECT body FROM records WHERE collection='assets' AND id=?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    let [body] = records.as_slice() else {
        return Err("invalid".into());
    };
    let value: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let paths = crate::local_resources::safe_paths(root, id, &value).map_err(str::to_string)?;
    for path in [&paths.image, &paths.thumbnail] {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    store
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "DELETE FROM records WHERE collection='assets' AND id=?1",
            [id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn assets_export(
    store: tauri::State<'_, Store>,
    ids: Vec<String>,
    directory: String,
) -> Result<Value, String> {
    let sources = ids
        .into_iter()
        .map(|id| (id.clone(), entry(&store, &id)))
        .collect::<Vec<_>>();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = Path::new(&directory);
        if !directory.is_dir() {
            return Err("Output folder does not exist".to_string());
        }
        let mut saved = 0;
        let mut errors = Vec::new();
        for (id, source) in sources {
            let result = (|| -> Result<(), String> {
                let source = source?;
                let path = Path::new(source["path"].as_str().ok_or("Missing asset path")?);
                let stem = path.file_stem().and_then(|v| v.to_str()).ok_or("Invalid filename")?;
                let extension = path.extension().and_then(|v| v.to_str()).unwrap_or("png");
                for suffix in 0.. {
                    let name = if suffix == 0 {
                        format!("{stem}.{extension}")
                    } else {
                        format!("{stem} ({suffix}).{extension}")
                    };
                    let destination = directory.join(name);
                    let mut output = match std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&destination)
                    {
                        Ok(file) => file,
                        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                        Err(error) => return Err(error.to_string()),
                    };
                    let copied = std::fs::File::open(path).and_then(|mut input| std::io::copy(&mut input, &mut output));
                    if let Err(error) = copied {
                        drop(output);
                        let _ = std::fs::remove_file(destination);
                        return Err(error.to_string());
                    }
                    return Ok(());
                }
                unreachable!()
            })();
            match result {
                Ok(()) => saved += 1,
                Err(error) => errors.push(format!("{id}: {error}")),
            }
        }
        Ok(serde_json::json!({ "saved": saved, "errors": errors }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_thumbnail_preserves_canvas_dimensions_and_transparency() {
        let source = br#"<svg xmlns="http://www.w3.org/2000/svg" width="8192" height="4096">
            <rect width="4096" height="4096" fill="red"/>
        </svg>"#;
        let preview = ImageRender::svg(source, true).unwrap();
        assert_eq!(preview.dimensions, (8192, 4096));
        assert_eq!(preview.pixels.dimensions(), (480, 240));
        assert_eq!(preview.pixels.get_pixel(80, 120).0, [255, 0, 0, 255]);
        assert_eq!(preview.pixels.get_pixel(400, 120).0, [0, 0, 0, 0]);
    }

    #[test]
    fn svg_viewbox_supplies_dimensions_for_reuse() {
        let source = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600">
            <rect width="600" height="500" fill="blue"/>
        </svg>"#;
        let preview = ImageRender::svg(source, true).unwrap();
        assert_eq!(preview.dimensions, (1200, 600));
        assert_eq!(preview.pixels.dimensions(), (480, 240));
        assert_eq!(preview.pixels.get_pixel(120, 120).0, [0, 0, 255, 255]);
        assert_eq!(preview.pixels.get_pixel(360, 120).0, [0, 0, 0, 0]);
    }
}
