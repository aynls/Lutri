use super::*;
use std::sync::{Mutex, RwLock};

fn test_store(root: &Path) -> Store {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE records (collection TEXT, id TEXT, body TEXT, PRIMARY KEY(collection, id));")
        .unwrap();
    for folder in ["assets", "thumbnails"] {
        std::fs::create_dir(root.join(folder)).unwrap();
    }
    Store {
        root: root.into(),
        db: Mutex::new(db),
        library: RwLock::new(root.into()),
        library_mutation: Mutex::new(()),
    }
}

fn registered_sources(count: u32) -> Vec<LayerSource> {
    (0..count)
        .map(|z_index| LayerSource {
            url: format!("{z_index}.png"),
            z_index,
            bounds: None,
            normalized_bounds: Some([0., 0., 1000., 1000.]),
            name: None,
            description: None,
        })
        .collect()
}

#[test]
fn registered_layers_accept_8k_without_relaxing_tile_limits() {
    for (width, height) in [(8192, 8192), (22528, 2816), (4096, 16384)] {
        assert!(validate_canvas(width, height, true).is_ok());
        assert!(validate_canvas(width, height, false).is_err());
    }
    assert!(validate_canvas(8193, 8192, true).is_err());
    assert!(validate_canvas(30001, 10, true).is_err());
}

#[test]
fn registered_layers_preserve_order_and_coordinates() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = test_store(root);
    let red = Rgba([255, 0, 0, 255]);
    let blue = Rgba([0, 0, 255, 255]);
    let yellow = Rgba([255, 255, 0, 255]);
    RgbaImage::from_pixel(8, 4, yellow).save(root.join("0.png")).unwrap();
    let mut first = RgbaImage::new(8, 4);
    first.put_pixel(1, 2, red);
    first.put_pixel(3, 2, red);
    first.save(root.join("1.png")).unwrap();
    let mut second = RgbaImage::new(8, 4);
    second.put_pixel(3, 2, blue);
    second.save(root.join("2.png")).unwrap();
    let label = "青い梨 · 蓝梨";
    let save = || {
        let mut sources = registered_sources(3);
        sources[2].name = Some(label.into());
        compose_and_save(
            &store,
            uuid::Uuid::new_v4().to_string(),
            root.display().to_string(),
            root.into(),
            sources,
            true,
        )
    };
    let result = save().unwrap();
    let delivery = &result["delivery"];
    assert_eq!(delivery["status"], "completed");
    let composite = image::open(delivery["compositePath"].as_str().unwrap())
        .unwrap()
        .into_rgba8();
    assert_eq!(*composite.get_pixel(0, 0), yellow);
    assert_eq!(*composite.get_pixel(1, 2), red);
    assert_eq!(*composite.get_pixel(3, 2), blue);
    let psd = std::fs::read(delivery["psdPath"].as_str().unwrap()).unwrap();
    assert_eq!(&psd[..4], b"8BPS");
    assert_eq!(&psd[42..44], &(-3_i16).to_be_bytes());
    let utf16: Vec<_> = label.encode_utf16().flat_map(u16::to_be_bytes).collect();
    assert!(psd.windows(utf16.len()).any(|bytes| bytes == utf16));
    assert!(!root.join("1-tile.png").exists());
    RgbaImage::new(6, 4).save(root.join("1.png")).unwrap();
    assert_eq!(save().unwrap_err(), "invalid_layer_bounds");
}

#[test]
fn registered_composite_rounds_once_and_preserves_opaque_backgrounds() {
    let mut canvas = RgbaImage::from_pixel(256, 1, Rgba([0, 0, 255, 255]));
    let layer = RgbaImage::from_fn(256, 1, |x, _| Rgba([255, 0, 0, x as u8]));
    composite_registered(&mut canvas, &layer);
    for (x, _, pixel) in canvas.enumerate_pixels() {
        assert_eq!(*pixel, Rgba([x as u8, 0, 255 - x as u8, 255]));
    }
    let mut base = RgbaImage::from_pixel(2, 1, Rgba([0, 0, 255, 128]));
    base.get_pixel_mut(1, 0)[3] = 0;
    let top = RgbaImage::from_pixel(2, 1, Rgba([255, 0, 0, 128]));
    composite_registered(&mut base, &top);
    assert_eq!(*base.get_pixel(0, 0), Rgba([170, 0, 85, 192]));
    assert_eq!(*base.get_pixel(1, 0), *top.get_pixel(1, 0));
}
