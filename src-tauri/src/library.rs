use crate::{assets, storage::Store};
use rusqlite::{params_from_iter, types::Value as SqlValue};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::Manager;

const CURATED: &str = "collection='assets' AND COALESCE(json_extract(body,'$.staged'),0)<>1 AND (json_extract(body,'$.favorite')=1 OR COALESCE(json_array_length(body,'$.boardIds'),0)>0)";

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryQuery {
    pub collection: Option<String>,
    pub board_id: Option<String>,
    pub favorite: Option<bool>,
    pub search: Option<String>,
    pub from: Option<i64>,
    pub until: Option<i64>,
    pub orientation: Option<String>,
    pub kind: Option<String>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub tag: Option<String>,
    pub availability: Option<String>,
    pub sort: Option<String>,
    pub through: Option<i64>,
    pub ids: Option<Vec<String>>,
}

fn query_sql(query: &GalleryQuery) -> (String, Vec<SqlValue>) {
    let mut clauses = vec![CURATED.to_string()];
    let mut values = vec![];
    let mut add = |sql: &str, value: SqlValue| {
        clauses.push(sql.into());
        values.push(value);
    };
    if let Some(ids) = &query.ids {
        add(
            "id IN (SELECT value FROM json_each(?))",
            serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()).into(),
        );
    }
    let mut board_id = query.board_id.as_deref();
    if let Some(collection) = query.collection.as_deref().filter(|v| *v != "all") {
        match collection {
            "favorites" => add("json_extract(body,'$.favorite')= ?", 1.into()),
            "generated" | "imported" => add("json_extract(body,'$.source')= ?", collection.to_string().into()),
            _ => board_id = Some(collection),
        }
    }
    if let Some(id) = board_id {
        add(
            "EXISTS(SELECT 1 FROM json_each(body,'$.boardIds') WHERE value= ?)",
            id.to_string().into(),
        );
    }
    if let Some(favorite) = query.favorite {
        add(
            "COALESCE(json_extract(body,'$.favorite'),0)= ?",
            i64::from(favorite).into(),
        );
    }
    if let Some(search) = query.search.as_ref().filter(|v| !v.trim().is_empty()) {
        add("instr(lower(id), lower(?)) > 0", search.trim().to_string().into());
    }
    for (bound, sql) in [
        (&query.from, "json_extract(body,'$.addedAt') >= ?"),
        (&query.until, "json_extract(body,'$.addedAt') < ?"),
        (&query.through, "json_extract(body,'$.addedAt') <= ?"),
    ] {
        if let Some(bound) = bound {
            add(sql, (*bound).into());
        }
    }
    for (value, field) in [
        (&query.kind, "kind"),
        (&query.model, "model"),
        (&query.provider, "provider"),
    ] {
        if let Some(value) = value.as_ref().filter(|v| v.as_str() != "all" && !v.is_empty()) {
            let sql = if field == "kind" {
                "COALESCE(json_extract(body,'$.provenance.kind'), CASE json_extract(body,'$.source') WHEN 'imported' THEN 'import' ELSE 'generation' END)= ?".to_string()
            } else {
                format!("json_extract(body,'$.provenance.{field}')= ?")
            };
            add(&sql, value.clone().into());
        }
    }
    if let Some(tag) = query.tag.as_ref().filter(|v| !v.is_empty()) {
        add(
            "EXISTS(SELECT 1 FROM json_each(body,'$.tags') WHERE value= ?)",
            tag.clone().into(),
        );
    }
    if let Some(availability) = query.availability.as_ref().filter(|v| v.as_str() != "all") {
        add(
            "COALESCE(json_extract(body,'$.availability'),'unknown')= ?",
            availability.clone().into(),
        );
    }
    match query.orientation.as_deref() {
        Some("square") => clauses.push("json_extract(body,'$.asset.width')=json_extract(body,'$.asset.height')".into()),
        Some("landscape") => {
            clauses.push("json_extract(body,'$.asset.width')>json_extract(body,'$.asset.height')".into())
        }
        Some("portrait") => {
            clauses.push("json_extract(body,'$.asset.width')<json_extract(body,'$.asset.height')".into())
        }
        _ => {}
    }
    let sort = match query.sort.as_deref() {
        Some("oldest") => "json_extract(body,'$.addedAt') ASC, id ASC",
        Some("size") => "json_extract(body,'$.bytes') IS NULL, json_extract(body,'$.bytes') DESC, id ASC",
        _ => "json_extract(body,'$.addedAt') DESC, id ASC",
    };
    (
        format!("FROM records WHERE {} ORDER BY {sort}", clauses.join(" AND ")),
        values,
    )
}

#[tauri::command]
pub fn gallery_query(
    store: tauri::State<Store>,
    query: GalleryQuery,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<Value, String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    let (sql, mut values) = query_sql(&query);
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) {sql}"),
            params_from_iter(values.iter()),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    values.push(i64::from(limit.unwrap_or(80).clamp(1, 200)).into());
    values.push(i64::from(offset.unwrap_or(0)).into());
    let mut statement = db
        .prepare(&format!("SELECT body {sql} LIMIT ? OFFSET ?"))
        .map_err(|e| e.to_string())?;
    let entries = statement
        .query_map(params_from_iter(values.iter()), |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .map(|row| serde_json::from_str::<Value>(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"entries":entries,"total":total}))
}

#[tauri::command]
pub fn gallery_ids(store: tauri::State<Store>, query: GalleryQuery) -> Result<Vec<String>, String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    let (sql, values) = query_sql(&query);
    let mut statement = db.prepare(&format!("SELECT id {sql}")).map_err(|e| e.to_string())?;
    let result = statement
        .query_map(params_from_iter(values.iter()), |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string());
    result
}

#[tauri::command]
pub fn gallery_entries(store: tauri::State<Store>, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    let mut result = vec![];
    let mut stmt = db
        .prepare("SELECT body FROM records WHERE collection='assets' AND id=?1")
        .map_err(|e| e.to_string())?;
    for id in ids {
        if let Ok(body) = stmt.query_row([id], |row| row.get::<_, String>(0)) {
            result.push(serde_json::from_str(&body).map_err(|e| e.to_string())?);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn gallery_facets(store: tauri::State<Store>) -> Result<Value, String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    let mut result = json!({"counts":{}});
    for (name, condition) in [
        ("all", "1"),
        ("generated", "json_extract(body,'$.source')='generated'"),
        ("imported", "json_extract(body,'$.source')='imported'"),
        ("favorites", "json_extract(body,'$.favorite')=1"),
    ] {
        result["counts"][name] = json!(db
            .query_row(
                &format!("SELECT count(*) FROM records WHERE {CURATED} AND {condition}"),
                [],
                |row| row.get::<_, i64>(0)
            )
            .map_err(|e| e.to_string())?);
    }
    {
        let mut stmt = db
            .prepare(&format!(
                "SELECT value,count(*) FROM records,json_each(body,'$.boardIds') WHERE {CURATED} GROUP BY value"
            ))
            .map_err(|e| e.to_string())?;
        for row in stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
            .map_err(|e| e.to_string())?
        {
            let (id, count) = row.map_err(|e| e.to_string())?;
            result["counts"][id] = json!(count);
        }
    }
    for field in ["model", "provider"] {
        let mut stmt=db.prepare(&format!("SELECT DISTINCT json_extract(body,'$.provenance.{field}') FROM records WHERE {CURATED} AND json_extract(body,'$.provenance.{field}') IS NOT NULL ORDER BY 1")).map_err(|e|e.to_string())?;
        result[field] = json!(stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?);
    }
    let mut stmt = db
        .prepare(&format!(
            "SELECT DISTINCT value FROM records,json_each(body,'$.tags') WHERE {CURATED} ORDER BY value COLLATE NOCASE"
        ))
        .map_err(|e| e.to_string())?;
    result["tags"] = json!(stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?);
    Ok(result)
}

fn is_curated(entry: &Value) -> bool {
    entry["favorite"] == true || entry["boardIds"].as_array().is_some_and(|boards| !boards.is_empty())
}

fn update_protection(entry: &mut Value, was_curated: bool, now: u64) -> Result<(), String> {
    let curated = is_curated(entry);
    let object = entry.as_object_mut().ok_or("Invalid image entry")?;
    object.insert("unlisted".into(), json!(!curated));
    if curated {
        object.remove("staged");
        object.remove("unprotectedSince");
    } else if was_curated {
        object.insert("unprotectedSince".into(), json!(now));
    }
    Ok(())
}

#[tauri::command]
pub fn gallery_mutate(
    store: tauri::State<Store>,
    ids: Vec<String>,
    action: String,
    value: String,
    from: Option<String>,
) -> Result<(), String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let mut db = store.db.lock().map_err(|e| e.to_string())?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    if action == "board" || action == "move" {
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM records WHERE collection='boards' AND id=?1)",
                [value.trim()],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("Board not found".into());
        }
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    for id in ids {
        let (collection, body): (String, String) = tx
            .query_row(
                "SELECT collection,body FROM records WHERE collection='assets' AND id=?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let mut entry: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        let was_curated = is_curated(&entry);
        match action.as_str() {
            "favorite" => {
                entry["favorite"] = json!(if value == "toggle" {
                    entry["favorite"] != true
                } else {
                    value == "true"
                })
            }
            "tag" | "untag" | "rename-tag" | "board" | "move" | "unboard" => {
                let field = if action.contains("tag") { "tags" } else { "boardIds" };
                let mut list = entry[field].as_array().cloned().unwrap_or_default();
                if let Some(ref old) = from {
                    if action == "move" || action == "rename-tag" {
                        list.retain(|item| item.as_str() != Some(old));
                    }
                }
                if action == "untag" || action == "unboard" {
                    list.retain(|item| item.as_str() != Some(&value));
                } else if !value.trim().is_empty() && !list.iter().any(|item| item.as_str() == Some(value.trim())) {
                    list.push(json!(value.trim()));
                }
                entry[field] = json!(list);
            }
            _ => return Err("Unknown gallery action".into()),
        }
        update_protection(&mut entry, was_curated, now)?;
        tx.execute(
            "UPDATE records SET body=?3 WHERE collection=?1 AND id=?2",
            rusqlite::params![collection, id, entry.to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn gallery_delete_board(store: tauri::State<Store>, id: String) -> Result<(), String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let mut db = store.db.lock().map_err(|e| e.to_string())?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    let entries = {
        let mut stmt = tx.prepare("SELECT collection,id,body FROM records WHERE collection='assets' AND EXISTS(SELECT 1 FROM json_each(body,'$.boardIds') WHERE value=?1)").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    for (collection, asset_id, body) in entries {
        let mut entry: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        let was_curated = is_curated(&entry);
        let mut boards = entry["boardIds"].as_array().cloned().unwrap_or_default();
        boards.retain(|board| board.as_str() != Some(&id));
        entry["boardIds"] = json!(boards);
        update_protection(&mut entry, was_curated, now)?;
        tx.execute(
            "UPDATE records SET body=?3 WHERE collection=?1 AND id=?2",
            rusqlite::params![collection, asset_id, entry.to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    if tx
        .execute("DELETE FROM records WHERE collection='boards' AND id=?1", [&id])
        .map_err(|e| e.to_string())?
        == 0
    {
        return Err("Board not found".into());
    }
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn asset_provenance(store: tauri::State<Store>, id: String, provenance: Value) -> Result<(), String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    db.execute(
        "UPDATE records SET body=json_set(body,'$.provenance',json(?2)) WHERE collection='assets' AND id=?1",
        rusqlite::params![id, provenance.to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn gallery_backfill_provenance(store: tauri::State<Store>, entries: Vec<Value>) -> Result<(), String> {
    let mut db = store.db.lock().map_err(|e| e.to_string())?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    for entry in entries {
        let id = entry["id"].as_str().ok_or("Invalid asset ID")?;
        tx.execute("UPDATE records SET body=json_set(body,'$.provenance',json(?2)) WHERE collection='assets' AND id=?1 AND json_extract(body,'$.provenance.model') IS NULL",rusqlite::params![id,entry["provenance"].to_string()]).map_err(|e|e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn asset_copy(
    store: tauri::State<Store>,
    clipboard: tauri::State<crate::clipboard::Clipboard>,
    id: String,
) -> Result<(), String> {
    let entry = assets::entry(&store, &id)?;
    let path = entry["path"].as_str().ok_or("Missing image")?;
    let image = decode_image(Path::new(path))?.into_rgba8();
    let (width, height) = image.dimensions();
    clipboard.with(|clipboard| {
        clipboard.set_image(arboard::ImageData {
            width: width as usize,
            height: height as usize,
            bytes: std::borrow::Cow::Owned(image.into_raw()),
        })
    })
}

#[tauri::command]
pub fn asset_paste(
    store: tauri::State<Store>,
    clipboard: tauri::State<crate::clipboard::Clipboard>,
    staged: Option<bool>,
) -> Result<Value, String> {
    let image = clipboard.with(|clipboard| clipboard.get_image())?;
    let rgba = image::RgbaImage::from_raw(
        image.width.try_into().map_err(|_| "Invalid clipboard dimensions")?,
        image.height.try_into().map_err(|_| "Invalid clipboard dimensions")?,
        image.bytes.into_owned(),
    )
    .ok_or("Invalid clipboard image")?;
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    assets::save_asset(&store, &bytes.into_inner(), "imported", staged == Some(true))
}

#[tauri::command]
pub fn assets_publish(store: tauri::State<Store>, ids: Vec<String>) -> Result<(), String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    store
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "UPDATE records SET body=json_set(json_remove(body,'$.staged'),'$.unlisted',json(CASE WHEN json_extract(body,'$.favorite')=1 OR COALESCE(json_array_length(body,'$.boardIds'),0)>0 THEN 'false' ELSE 'true' END)) WHERE collection='assets' AND json_extract(body,'$.staged')=1 AND id IN (SELECT value FROM json_each(?1))",
            rusqlite::params![serde_json::to_string(&ids).map_err(|e| e.to_string())?],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn staging_purge(
    store: tauri::State<Store>,
    keep: Vec<String>,
    ids: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let root = store.library.read().map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Ok(vec![]);
    }
    let ids = {
        let db = store.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = db
            .prepare(
                "SELECT id FROM records WHERE collection='assets' AND json_extract(body,'$.staged')=1 AND json_type(body,'$.favorite')='false' AND json_type(body,'$.boardIds')='array' AND json_array_length(body,'$.boardIds')=0 AND id NOT IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                rusqlite::params![
                    serde_json::to_string(&keep).map_err(|e| e.to_string())?,
                    ids.map(|ids| serde_json::to_string(&ids))
                        .transpose()
                        .map_err(|e| e.to_string())?
                ],
                |row| row.get::<_, String>(0),
            )
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        rows
    };
    for id in &ids {
        assets::delete_asset_locked(&store, id, &root)?;
    }
    Ok(ids)
}

fn decode_image(path: &Path) -> Result<image::DynamicImage, String> {
    if !path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("svg"))
    {
        let reader = image::ImageReader::open(path).map_err(|e| e.to_string())?;
        return assets::decode_oriented(reader);
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mut options = resvg::usvg::Options::default();
    options.fontdb_mut().load_system_fonts();
    let tree = resvg::usvg::Tree::from_data(&bytes, &options).map_err(|e| e.to_string())?;
    let size = tree.size().to_int_size();
    let mut pixmap = resvg::tiny_skia::Pixmap::new(size.width(), size.height()).ok_or("Invalid SVG size")?;
    resvg::render(&tree, resvg::tiny_skia::Transform::default(), &mut pixmap.as_mut());
    image::load_from_memory(&pixmap.encode_png().map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn rows(store: &Store) -> Result<Vec<(String, String, Value)>, String> {
    let db = store.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare("SELECT collection,id,body FROM records WHERE collection IN ('assets','masks')")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.map(|row| {
        let (collection, id, body) = row.map_err(|e| e.to_string())?;
        Ok((collection, id, serde_json::from_str(&body).map_err(|e| e.to_string())?))
    })
    .collect()
}

#[tauri::command]
pub async fn library_stats(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || library_stats_inner(&app.state::<Store>()))
        .await
        .map_err(|error| error.to_string())?
}

fn library_stats_inner(store: &Store) -> Result<Value, String> {
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let root = store.library_root()?;
    let all: Vec<Value> = {
        let db = store.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = db
            .prepare("SELECT body FROM records WHERE collection IN ('assets','masks')")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.map(|row| serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?
    };
    let mut result = json!({"directory":root,"available":root.is_dir(),"count":all.len(),"bytes":0u64,"thumbnailBytes":0u64,"missing":0});
    for entry in all {
        if let Some(id) = entry["asset"]["id"]
            .as_str()
            .filter(|id| uuid::Uuid::parse_str(id).ok().map(|id| id.to_string()).as_deref() == Some(*id))
        {
            if let Ok((_, bytes)) = crate::local_resources::checked_file(&root, "assets", &entry, "path", id) {
                result["bytes"] = json!(result["bytes"].as_u64().unwrap_or(0) + bytes.unwrap_or(0));
                if bytes.is_none() {
                    result["missing"] = json!(result["missing"].as_u64().unwrap_or(0) + 1);
                }
            }
            if let Ok((_, bytes)) =
                crate::local_resources::checked_file(&root, "thumbnails", &entry, "thumbnailPath", id)
            {
                result["thumbnailBytes"] = json!(result["thumbnailBytes"].as_u64().unwrap_or(0) + bytes.unwrap_or(0));
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn library_maintain(app: tauri::AppHandle, action: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || library_maintain_inner(&app.state::<Store>(), action))
        .await
        .map_err(|error| error.to_string())?
}

fn library_maintain_inner(store: &Store, action: String) -> Result<Value, String> {
    if action != "scan" && action != "thumbnails" {
        return Err("Unknown maintenance action".into());
    }
    let _mutation = store.library_mutation.lock().map_err(|e| e.to_string())?;
    let root = store.library.read().map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Library folder is unavailable".into());
    }
    let all = rows(&store)?;
    let mut missing = vec![];
    let mut repaired = 0;
    for (collection, id, mut entry) in all {
        if uuid::Uuid::parse_str(&id).ok().map(|id| id.to_string()).as_deref() != Some(&id)
            || entry["asset"]["id"].as_str() != Some(&id)
        {
            continue;
        }
        let (image_path, bytes) = match crate::local_resources::checked_file(&root, "assets", &entry, "path", &id) {
            Ok(path) => path,
            Err(_) => continue,
        };
        let mut dimensions = None;
        if bytes.is_none() {
            missing.push(id.clone());
            entry["availability"] = json!("missing");
        } else {
            entry["availability"] = json!("available");
            entry["bytes"] = json!(bytes);
            if action == "thumbnails" {
                if let Ok(paths) = crate::local_resources::safe_paths(&root, &id, &entry) {
                    let image = decode_image(&image_path)?;
                    image
                        .thumbnail(480, 480)
                        .save_with_format(&paths.thumbnail, image::ImageFormat::Png)
                        .map_err(|e| e.to_string())?;
                    dimensions = Some((image.width(), image.height()));
                    repaired += 1;
                }
            }
        }
        store
            .db
            .lock()
            .map_err(|e| e.to_string())?
            .execute(
                "UPDATE records SET body=json_set(body,'$.availability',?3,'$.bytes',?4,
                    '$.asset.width',COALESCE(?5,json_extract(body,'$.asset.width')),
                    '$.asset.height',COALESCE(?6,json_extract(body,'$.asset.height'))) WHERE collection=?1 AND id=?2",
                rusqlite::params![
                    collection,
                    id,
                    entry["availability"].as_str(),
                    entry["bytes"].as_u64(),
                    dimensions.map(|(width, _)| width),
                    dimensions.map(|(_, height)| height)
                ],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(json!({"missing":missing,"repaired":repaired}))
}

fn export_to_directory(entry: &Value, directory: &str) -> Result<(), String> {
    let source = Path::new(entry["path"].as_str().ok_or("Invalid asset")?);
    let target = Path::new(directory).join(source.file_name().ok_or("Invalid filename")?);
    if target.exists() {
        if std::fs::read(&target).map_err(|e| e.to_string())? == std::fs::read(source).map_err(|e| e.to_string())? {
            return Ok(());
        }
        return Err("Output file already exists".into());
    }
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|e| e.to_string())?;
    if let Err(error) = std::fs::File::open(source).and_then(|mut input| std::io::copy(&mut input, &mut output)) {
        drop(output);
        let _ = std::fs::remove_file(target);
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn asset_auto_export(store: tauri::State<Store>, id: String, directory: String) -> Result<(), String> {
    let _guard = store.library.read().map_err(|e| e.to_string())?;
    let entry = assets::entry(&store, &id)?;
    export_to_directory(&entry, &directory)
}
