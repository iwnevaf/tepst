// 初版: Claude Code / Opus 5.5 / 2026-12-01 (#488)

//! 文書ごとの画像などのアセットの置き場（`docs/03_rust_engine.md` §5。#486 の 1・2）。
//!
//! 置き場は、ファイル（`FileHandle`）ではなく文書に結び付く。保存していない文書も、名前を付けて保存の前と後も、
//! 同じ置き場を使う。取り込んだ画像は終了まで残すので、保存の後に図を元に戻しても失わない。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tepst_model::TepstError;

use crate::asset_import::{ImageData, invalid_image};
use crate::documents::{file_fingerprint, random_hex};
use crate::{Limits, collect_assets};

/// 置き場を指す不透明なトークン。パスを含まない。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct AssetStoreHandle {
    /// トークン。
    pub id: String,
}

/// 置き場に取り込んだ画像（TS の `PickedAsset`）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PickedAsset {
    /// 文書の図が指す `assets/<ファイル名>`。
    pub id: String,
}

/// 置き場の、開いたときからあるアセット（TS の `StoredAsset`。#503）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct StoredAsset {
    /// `assets/…` の ZIP の名前（図の `asset` と同じ形。サブディレクトリの中のものは `/` を含む）。
    pub id: String,
    /// バイト数。
    pub size: u64,
    /// 「保存で書かない」の印があるか。
    pub excluded: bool,
}

/// 置き場の実体。
#[derive(Debug)]
pub(crate) struct AssetStore {
    /// 作業ディレクトリ。`assets/` をこの下に置く。
    pub(crate) work_dir: PathBuf,
    /// 開いたときからあったアセット（`assets/…` の ZIP の名前）。図が参照していなくても保存で書く。
    pub(crate) at_open: BTreeSet<String>,
    /// 開いたときから無かった、図のアセット（壊れた参照を持つファイル）。取り込むまで、保存の検査から外す。
    pub(crate) missing_at_open: BTreeSet<String>,
    /// 取り込んだ画像の ID。取り込みの間ロックし、1 つずつにする（重複と合計の検査から置くまでを分けない）。
    imported: Mutex<BTreeSet<String>>,
    /// 「保存で書かない」の印を付けた、開いたときからのアセット（#503）。図が参照していれば印があっても書く。
    /// 置き場の実体は消さないので、印を外せば次の保存からまた書く。
    excluded: Mutex<BTreeSet<String>>,
}

impl AssetStore {
    pub(crate) fn new(
        work_dir: PathBuf,
        at_open: BTreeSet<String>,
        missing_at_open: BTreeSet<String>,
    ) -> Self {
        Self {
            work_dir,
            at_open,
            missing_at_open,
            imported: Mutex::new(BTreeSet::new()),
            excluded: Mutex::new(BTreeSet::new()),
        }
    }

    /// 作業ディレクトリの中の `assets/`。
    pub(crate) fn asset_dir(&self) -> PathBuf {
        self.work_dir.join("assets")
    }

    /// 保存で書くアセットを、ZIP の名前とパスの組で返す（#486 の 2）。
    ///
    /// 開いたときからあるものは「保存で書かない」の印が無いもの全部、取り込んだものと印のあるものは図が参照するもの
    /// （`figures`）だけを返す。
    /// 図のアセットが無いとき（開いたときから無かったものを除く）と、開いたときからのアセットが消えているときは、
    /// 黙って落とさないように [`TepstError::Io`] を返す。名前は、大文字と小文字を区別して比べる
    /// （区別しないファイルシステムで見つかっても、保存で書く名前と違えば、開き直したときに見つからないため）。
    pub(crate) fn assets_to_save(
        &self,
        figures: &BTreeSet<String>,
    ) -> Result<Vec<(String, PathBuf)>, TepstError> {
        // 列挙と、取り込みの記録を、同じ状態から読む（間に取り込みが終わると、揃っている画像を無いと誤る）
        let imported = self.imported.lock().unwrap_or_else(PoisonError::into_inner);
        let mut assets = collect_assets(&self.asset_dir())?;
        let names: BTreeSet<&str> = assets.iter().map(|(name, _)| name.as_str()).collect();
        // 取り込んだ画像は、開いたときに欠けていたものでも、その後に消えたら落とさない
        let allowed =
            |asset: &String| self.missing_at_open.contains(asset) && !imported.contains(asset);
        if let Some(asset) = figures
            .iter()
            .find(|asset| !names.contains(asset.as_str()) && !allowed(asset))
        {
            return Err(TepstError::Io {
                message: format!(
                    "図の画像 {asset} が作業ディレクトリに見つからないので、保存しません。図を消すか、編集した内容を控えてから、元のファイルを開き直してください"
                ),
            });
        }
        if let Some(asset) = self
            .at_open
            .iter()
            .find(|asset| !names.contains(asset.as_str()))
        {
            return Err(TepstError::Io {
                message: format!(
                    "開いたときの画像などのアセット {asset} が見つからないので、保存しません。編集した内容を控えてから、元のファイルを開き直してください"
                ),
            });
        }
        let excluded = self.excluded.lock().unwrap_or_else(PoisonError::into_inner);
        assets.retain(|(name, _)| {
            (self.at_open.contains(name) && !excluded.contains(name)) || figures.contains(name)
        });
        Ok(assets)
    }

    /// 開いたときからあり、今も置き場にあるアセットを、名前順に返す（#503）。
    ///
    /// 取り込んだ画像は、図が参照しなければもともと保存で書かないので含めない。
    pub(crate) fn list(&self) -> Result<Vec<StoredAsset>, TepstError> {
        let assets = collect_assets(&self.asset_dir())?;
        let excluded = self.excluded.lock().unwrap_or_else(PoisonError::into_inner);
        let mut listed = Vec::new();
        for (id, path) in assets {
            if !self.at_open.contains(&id) {
                continue;
            }
            let size = fs::symlink_metadata(&path)
                .map_err(|error| TepstError::Io {
                    message: format!("画像の置き場を読めません: {error}"),
                })?
                .len();
            let is_excluded = excluded.contains(&id);
            listed.push(StoredAsset {
                id,
                size,
                excluded: is_excluded,
            });
        }
        Ok(listed)
    }

    /// 「保存で書かない」の印を付ける（`excluded` が `true`）・外す（#503）。
    ///
    /// 印を付けられるのは、開いたときからのアセットだけである。ほかの ID（取り込んだ画像・無い名前）に付けようとしたら、
    /// 呼び出し側の誤りとして [`TepstError::Internal`] を返し、どの印も変えない。外すときは、印の無い ID を無視する
    /// （組版で読んだ一覧をそのまま渡せるようにするため）。どちらも `assets/` で始まらない ID は断る。
    pub(crate) fn set_excluded(&self, ids: &[String], excluded: bool) -> Result<(), TepstError> {
        if let Some(id) = ids.iter().find(|id| {
            !id.starts_with("assets/") || (excluded && !self.at_open.contains(id.as_str()))
        }) {
            return Err(TepstError::Internal {
                message: format!(
                    "開いたときからのアセットでないものには、印を付けられません: {id}"
                ),
            });
        }
        let mut marks = self.excluded.lock().unwrap_or_else(PoisonError::into_inner);
        for id in ids {
            if excluded {
                marks.insert(id.clone());
            } else {
                marks.remove(id);
            }
        }
        Ok(())
    }

    /// 画像を置き場に置き、`assets/<ファイル名>` の ID を返す。同じ名前と中身の画像が既にあれば、その ID を返す。
    ///
    /// 別の名前で同じ中身のアセットは、探さない。
    pub(crate) fn import(&self, image: &ImageData, limits: Limits) -> Result<String, TepstError> {
        // ロックの中で値を壊す処理は無いので、poison していても続ける
        let mut imported = self.imported.lock().unwrap_or_else(PoisonError::into_inner);
        let asset_dir = self.asset_dir();
        if !asset_dir.is_dir() {
            return Err(TepstError::Io {
                message: "画像の置き場が見つかりません".to_owned(),
            });
        }
        if let Some(existing) = find_existing(&asset_dir, image)? {
            imported.insert(existing.clone());
            return Ok(existing);
        }
        // 開いたときからのアセットの名前は、今は消えていても使わない。名前は中身のハッシュとは限らないので、
        // 置くと、別の中身に入れ替わったまま保存できてしまう
        if let Some(lost) = self
            .at_open
            .iter()
            .find(|asset| asset.to_lowercase() == format!("assets/{}", image.name))
        {
            return Err(TepstError::Io {
                message: format!(
                    "開いたときの画像などのアセット {lost} が見つからないので、同じ名前の画像を取り込みません。編集した内容を控えてから、元のファイルを開き直してください"
                ),
            });
        }
        let used = used_bytes(&asset_dir)?;
        if used.saturating_add(image.data.len() as u64) > limits.total {
            return Err(invalid_image(format!(
                "文書の画像の合計が大きすぎます（上限 {} バイト）",
                limits.total
            )));
        }
        // 途中で失敗したものが保存の対象にならないように、assets/ の外に書き終えてから移す
        let temporary = self.work_dir.join(format!("import-{}.tmp", random_hex()?));
        let placed = fs::write(&temporary, &image.data)
            .and_then(|()| fs::rename(&temporary, asset_dir.join(&image.name)));
        if let Err(error) = placed {
            let _ = fs::remove_file(&temporary);
            return Err(store_error(error));
        }
        let id = format!("assets/{}", image.name);
        imported.insert(id.clone());
        Ok(id)
    }
}

/// 置き場の入出力の失敗。作業ディレクトリのパスは renderer に届けない（03 §5）。
#[allow(clippy::needless_pass_by_value, reason = "map_err に渡す")]
fn store_error(error: std::io::Error) -> TepstError {
    TepstError::Io {
        message: format!("画像を置き場に置けません: {error}"),
    }
}

/// 同じ名前のアセットがあれば、中身が同じことを確かめて ID を返す。
///
/// 開いたファイルには、大文字の拡張子など、大文字と小文字だけが違う名前や、名前と中身の合わないものがありうる。
/// 前者は、大文字と小文字を区別しないファイルシステムで同じファイルになるので、今ある名前を使う。
/// 後者を置き換えると開いたときからの画像を失うので、取り込みを断る。
fn find_existing(asset_dir: &Path, image: &ImageData) -> Result<Option<String>, TepstError> {
    for entry in fs::read_dir(asset_dir).map_err(store_error)? {
        let entry = entry.map_err(store_error)?;
        let name = entry.file_name();
        let Some(name) = name
            .to_str()
            .filter(|name| name.to_lowercase() == image.name)
        else {
            continue;
        };
        let same = entry.file_type().map_err(store_error)?.is_file()
            && file_fingerprint(&entry.path())? == image.digest;
        return if same {
            Ok(Some(format!("assets/{name}")))
        } else {
            Err(invalid_image(format!(
                "同じ名前で中身の違うアセット（{name}）が文書にあります"
            )))
        };
    }
    Ok(None)
}

/// 置き場のアセットの合計のバイト数。
fn used_bytes(asset_dir: &Path) -> Result<u64, TepstError> {
    let mut used: u64 = 0;
    let assets = collect_assets(asset_dir).map_err(|_| TepstError::Io {
        message: "画像の置き場を読めません".to_owned(),
    })?;
    for (_, path) in assets {
        let size = fs::metadata(path).map_err(store_error)?.len();
        used = used.saturating_add(size);
    }
    Ok(used)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::LIMITS;

    const PNG: &[u8] = include_bytes!("../tests/images/tiny.png");
    const GIF: &[u8] = include_bytes!("../tests/images/tiny.gif");

    fn store(name: &str) -> AssetStore {
        let work_dir =
            std::env::temp_dir().join(format!("tepst-native-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(work_dir.join("assets")).unwrap();
        AssetStore::new(work_dir, BTreeSet::new(), BTreeSet::new())
    }

    fn png() -> ImageData {
        ImageData::from_bytes(PNG, LIMITS).unwrap()
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn imports_the_same_image_once() {
        let store = store("same");
        let first = store.import(&png(), LIMITS).unwrap();
        assert_eq!(store.import(&png(), LIMITS).unwrap(), first);
        assert_eq!(names(&store.asset_dir()), [png().name]);
        // 一時ファイルを残さない
        assert_eq!(names(&store.work_dir), ["assets"]);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn limits_the_total_of_the_store() {
        let store = store("total");
        let limits = Limits {
            entry: 1024,
            total: (PNG.len() + GIF.len() - 1) as u64,
        };
        let first = store.import(&png(), limits).unwrap();
        let gif = ImageData::from_bytes(GIF, limits).unwrap();
        let error = store.import(&gif, limits).unwrap_err();
        assert!(error.to_string().contains("合計"), "{error}");
        assert_eq!(names(&store.asset_dir()), [png().name]);
        assert_eq!(names(&store.work_dir), ["assets"]);
        // 既にある画像は、上限に達していても同じ ID を返す
        assert_eq!(store.import(&png(), limits).unwrap(), first);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn reuses_the_existing_name_that_differs_only_in_case() {
        let store = store("case");
        let upper = png().name.to_uppercase();
        fs::write(store.asset_dir().join(&upper), PNG).unwrap();
        assert_eq!(
            store.import(&png(), LIMITS).unwrap(),
            format!("assets/{upper}")
        );
        assert_eq!(names(&store.asset_dir()), [upper]);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn does_not_replace_an_asset_with_other_content() {
        let store = store("conflict");
        let path = store.asset_dir().join(png().name);
        fs::write(&path, b"other").unwrap();
        assert!(matches!(
            store.import(&png(), LIMITS),
            Err(TepstError::InvalidDocument { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), b"other");
        // 同じ名前のディレクトリでも置き換えない
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(store.import(&png(), LIMITS).is_err());
        assert!(path.is_dir());
        assert_eq!(names(&store.work_dir), ["assets"]);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn import_fails_without_the_store_directory() {
        let store = store("gone");
        fs::remove_dir_all(&store.work_dir).unwrap();
        let error = store.import(&png(), LIMITS).unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert!(!store.work_dir.exists());
    }

    #[test]
    fn the_missing_allowance_ends_when_the_image_is_imported() {
        let mut store = store("allowance");
        let id = format!("assets/{}", png().name);
        store.missing_at_open.insert(id.clone());
        let figures = BTreeSet::from([id.clone()]);
        assert_eq!(store.assets_to_save(&figures).unwrap(), []);
        assert_eq!(store.import(&png(), LIMITS).unwrap(), id);
        assert_eq!(store.assets_to_save(&figures).unwrap().len(), 1);
        // 取り込んだ後に消えたら、黙って落とさない
        fs::remove_file(store.asset_dir().join(png().name)).unwrap();
        assert!(store.assets_to_save(&figures).is_err());
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    // 開いたときからのアセットの名前は、中身のハッシュとは限らない。消えた後に別の中身を置くと、保存の検査を通る
    #[test]
    fn does_not_reuse_the_name_of_a_lost_asset() {
        for name in [png().name, png().name.to_uppercase()] {
            let mut store = store("lost");
            store.at_open.insert(format!("assets/{name}"));
            let error = store.import(&png(), LIMITS).unwrap_err();
            assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
            assert_eq!(names(&store.asset_dir()), [] as [String; 0]);
            assert_eq!(names(&store.work_dir), ["assets"]);
            assert!(store.assets_to_save(&BTreeSet::new()).is_err());
            fs::remove_dir_all(&store.work_dir).unwrap();
        }
    }

    // 取り込みの途中（ロックの中）に始まった保存は、取り込みが終わってから列挙する
    #[test]
    fn saving_lists_the_assets_after_a_running_import() {
        let mut store = store("save-import");
        let id = format!("assets/{}", png().name);
        store.missing_at_open.insert(id.clone());
        let figures = BTreeSet::from([id.clone()]);
        std::thread::scope(|scope| {
            let mut imported = store.imported.lock().unwrap();
            let saving = scope.spawn(|| store.assets_to_save(&figures));
            // 列挙を先に行う実装なら、この間に列挙が終わる
            std::thread::sleep(std::time::Duration::from_millis(100));
            fs::write(store.asset_dir().join(png().name), PNG).unwrap();
            imported.insert(id.clone());
            drop(imported);
            assert_eq!(saving.join().unwrap().unwrap().len(), 1);
        });
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn concurrent_imports_do_not_exceed_the_total() {
        let store = store("concurrent-total");
        let images: Vec<_> = (0..8)
            .map(|index| {
                let svg = format!("<svg id=\"{index}\"/>").into_bytes();
                ImageData::from_bytes(&svg, LIMITS).unwrap()
            })
            .collect();
        let limits = Limits {
            entry: 1024,
            total: images[0].data.len() as u64 * 3,
        };
        std::thread::scope(|scope| {
            for image in &images {
                let store = &store;
                scope.spawn(move || store.import(image, limits));
            }
        });
        assert_eq!(names(&store.asset_dir()).len(), 3);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    /// 開いたときからのアセット `a.png`・`sub/b.dat` と、取り込んだ画像を持つ置き場。
    fn store_with_opened_assets(name: &str) -> (AssetStore, String) {
        let mut store = store(name);
        fs::write(store.asset_dir().join("a.png"), PNG).unwrap();
        fs::create_dir(store.asset_dir().join("sub")).unwrap();
        fs::write(store.asset_dir().join("sub").join("b.dat"), b"data").unwrap();
        store.at_open = BTreeSet::from(["assets/a.png".to_owned(), "assets/sub/b.dat".to_owned()]);
        let imported = store.import(&gif(), LIMITS).unwrap();
        (store, imported)
    }

    fn gif() -> ImageData {
        ImageData::from_bytes(GIF, LIMITS).unwrap()
    }

    fn saved_names(store: &AssetStore, figures: &[&str]) -> Vec<String> {
        let figures = figures.iter().map(|&figure| figure.to_owned()).collect();
        store
            .assets_to_save(&figures)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    }

    #[test]
    fn lists_only_the_assets_at_open_with_their_sizes() {
        let (store, _) = store_with_opened_assets("list");
        assert_eq!(
            store.list().unwrap(),
            [
                StoredAsset {
                    id: "assets/a.png".to_owned(),
                    size: PNG.len() as u64,
                    excluded: false,
                },
                StoredAsset {
                    id: "assets/sub/b.dat".to_owned(),
                    size: 4,
                    excluded: false,
                },
            ]
        );
        store
            .set_excluded(&["assets/a.png".to_owned()], true)
            .unwrap();
        assert!(store.list().unwrap()[0].excluded);
        // 消えたものは一覧に出さない（保存は従来どおり拒否する）
        fs::remove_file(store.asset_dir().join("a.png")).unwrap();
        assert_eq!(store.list().unwrap().len(), 1);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn marked_assets_are_not_saved_unless_a_figure_uses_them() {
        let (store, imported) = store_with_opened_assets("marks");
        assert_eq!(
            saved_names(&store, &[]),
            ["assets/a.png", "assets/sub/b.dat"]
        );
        let marks = ["assets/a.png".to_owned(), "assets/sub/b.dat".to_owned()];
        store.set_excluded(&marks, true).unwrap();
        assert_eq!(saved_names(&store, &[]), [] as [String; 0]);
        // 印があっても、図が参照すれば書く（Undo で戻した図など）
        assert_eq!(
            saved_names(&store, &["assets/a.png", &imported]),
            [imported.clone(), "assets/a.png".to_owned()]
        );
        // 実体は消さない。印を外せば、また書く
        assert_eq!(store.list().unwrap().len(), 2);
        store
            .set_excluded(&["assets/sub/b.dat".to_owned(), imported.clone()], false)
            .unwrap();
        assert_eq!(saved_names(&store, &[]), ["assets/sub/b.dat"]);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn marks_only_the_assets_at_open() {
        let (store, imported) = store_with_opened_assets("mark-check");
        for id in [
            imported.as_str(),
            "assets/none.png",
            "a.png",
            "assets/../a.png",
        ] {
            let ids = ["assets/a.png".to_owned(), id.to_owned()];
            assert!(
                matches!(
                    store.set_excluded(&ids, true),
                    Err(TepstError::Internal { .. })
                ),
                "{id}"
            );
            // 一部だけ付けることはしない
            assert!(!store.list().unwrap()[0].excluded, "{id}");
        }
        // 外すときは、印の無い ID を無視する。`assets/` で始まらない ID は断る
        store
            .set_excluded(&[imported, "assets/none.png".to_owned()], false)
            .unwrap();
        assert!(store.set_excluded(&["a.png".to_owned()], false).is_err());
        fs::remove_dir_all(&store.work_dir).unwrap();
    }

    #[test]
    fn concurrent_imports_of_the_same_image_agree() {
        let store = store("concurrent");
        let ids: BTreeSet<String> = std::thread::scope(|scope| {
            let imports: Vec<_> = (0..4)
                .map(|_| scope.spawn(|| store.import(&png(), LIMITS).unwrap()))
                .collect();
            imports
                .into_iter()
                .map(|import| import.join().unwrap())
                .collect()
        });
        assert_eq!(ids.len(), 1);
        assert_eq!(names(&store.asset_dir()), [png().name]);
        assert_eq!(names(&store.work_dir), ["assets"]);
        fs::remove_dir_all(&store.work_dir).unwrap();
    }
}
