// 初版: Antigravity / Gemini 4 Neon / 2026-11-19 (#134)

//! アプリ設定の永続化（`docs/04_frontend.md` §2、`docs/02_architecture.md` §7.2）。
//!
//! 保存先のディレクトリは呼び出し側（Tauri の path API・Electron の `userData` など）から受け取り、
//! このクレート自身では OS の設定ディレクトリを探さない。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tepst_model::{DocumentSettings, TepstError};

use crate::{io_error, temporary_path};

const SETTINGS_FILE_NAME: &str = "settings.json";
const DEFAULT_SPLIT_RATIO: f64 = 0.5;
const MIN_SPLIT_RATIO: f64 = 0.2;
const MAX_SPLIT_RATIO: f64 = 0.8;
const DEFAULT_EDITOR_ZOOM: u16 = 100;
const MIN_EDITOR_ZOOM: u16 = 50;
const MAX_EDITOR_ZOOM: u16 = 200;

/// アプリの表示言語（01 §4・04 §7）。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AppLocale {
    /// 日本語（既定）。
    #[default]
    Ja,
    /// 英語。
    En,
}

/// アプリのテーマ（01 §4・04 §7）。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AppTheme {
    /// ライトテーマ（既定）。
    #[default]
    Light,
    /// ダークテーマ。
    Dark,
}

/// 数式の既定の入力記法（#135）。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DefaultMathSyntax {
    /// Typst 記法（既定）。
    #[default]
    Typst,
    /// LaTeX 記法。
    Latex,
}

/// プレビューの表示モード（04 §5）。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ViewMode {
    /// エディタのみ（既定）。
    #[default]
    Editor,
    /// エディタとプレビューを並べて表示。
    Split,
}

const fn default_split_ratio() -> f64 {
    DEFAULT_SPLIT_RATIO
}

const fn default_editor_zoom() -> u16 {
    DEFAULT_EDITOR_ZOOM
}

/// 文書の設定がこの項目で違うとき、開いたときにダイアログを出す項目の既定値（ADR-0011）。
fn default_dialog_items() -> Vec<String> {
    vec!["math.trailingPunctuation".to_owned()]
}

/// 型の合わない値は無視して `T::default()` にする。1 項目の破損で、ファイル全体を既定値に戻さないため。
fn lenient_document_settings<'de, D>(deserializer: D) -> Result<DocumentSettings, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// 文字列の配列でない値は既定の集合にする（`lenient_document_settings` と同じ理由）。
fn lenient_dialog_items<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_else(|_| default_dialog_items()))
}

/// 数値でない値や `f64` の範囲外の数値は既定値にする（`lenient_document_settings` と同じ理由）。
fn lenient_editor_zoom<'de, D>(deserializer: D) -> Result<u16, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Box::<serde_json::value::RawValue>::deserialize(deserializer)?;
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw.get()) else {
        return Ok(DEFAULT_EDITOR_ZOOM);
    };
    Ok(value
        .as_f64()
        .filter(|zoom| zoom.is_finite())
        .map_or(DEFAULT_EDITOR_ZOOM, normalize_editor_zoom))
}

fn normalize_split_ratio(ratio: f64) -> f64 {
    if ratio.is_finite() {
        ratio.clamp(MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
    } else {
        DEFAULT_SPLIT_RATIO
    }
}

fn normalize_editor_zoom(zoom: f64) -> u16 {
    if !zoom.is_finite() {
        return DEFAULT_EDITOR_ZOOM;
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "50..=200 に丸めて収めた後の有限数であり、u16 の範囲に確実に収まる"
    )]
    let normalized = zoom
        .round()
        .clamp(f64::from(MIN_EDITOR_ZOOM), f64::from(MAX_EDITOR_ZOOM)) as u16;
    normalized
}

/// アプリ設定（TS の `AppSettings` と一致させる）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// 表示言語。
    #[serde(default)]
    pub locale: AppLocale,
    /// テーマ。
    #[serde(default)]
    pub theme: AppTheme,
    /// 数式の既定の入力記法。
    #[serde(default)]
    pub default_math_syntax: DefaultMathSyntax,
    /// 表示モード。
    #[serde(default)]
    pub view_mode: ViewMode,
    /// 並べて表示の分割比率（0.2〜0.8）。
    #[serde(default = "default_split_ratio")]
    pub split_ratio: f64,
    /// エディタのズーム倍率（50〜200%、既定 100%）。
    #[serde(
        default = "default_editor_zoom",
        deserialize_with = "lenient_editor_zoom"
    )]
    pub editor_zoom: u16,
    /// 既定の文書の設定。新しい文書はこれから作る（ADR-0011）。
    /// 手で壊された値は、他の設定を巻き込まずに既定値へ戻す。
    #[serde(default, deserialize_with = "lenient_document_settings")]
    pub default_document_settings: DocumentSettings,
    /// 開いた文書の設定が既定と違うとき、ダイアログを出す項目（設定のパス。例: `math.trailingPunctuation`）。
    #[serde(
        default = "default_dialog_items",
        deserialize_with = "lenient_dialog_items"
    )]
    pub document_settings_dialog_items: Vec<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            locale: AppLocale::default(),
            theme: AppTheme::default(),
            default_math_syntax: DefaultMathSyntax::default(),
            view_mode: ViewMode::default(),
            split_ratio: DEFAULT_SPLIT_RATIO,
            editor_zoom: DEFAULT_EDITOR_ZOOM,
            default_document_settings: DocumentSettings::default(),
            document_settings_dialog_items: default_dialog_items(),
        }
    }
}

/// `setSettings` で受け取る部分更新。
#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsPatch {
    /// 表示言語。
    pub locale: Option<AppLocale>,
    /// テーマ。
    pub theme: Option<AppTheme>,
    /// 数式の既定の入力記法。
    pub default_math_syntax: Option<DefaultMathSyntax>,
    /// 表示モード。
    pub view_mode: Option<ViewMode>,
    /// 並べて表示の分割比率（0.2〜0.8 に収める）。
    pub split_ratio: Option<f64>,
    /// エディタのズーム倍率（50〜200 に収める）。
    pub editor_zoom: Option<f64>,
    /// 既定の文書の設定。
    pub default_document_settings: Option<DocumentSettings>,
    /// ダイアログを出す項目の集合。
    pub document_settings_dialog_items: Option<Vec<String>>,
}

/// アプリ設定を保存・読み込みするストア。
///
/// 保存先のディレクトリは呼び出し側が渡す（02 §7.2 の 1）。
#[derive(Debug)]
pub struct SettingsStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl SettingsStore {
    /// `dir` の直下の `settings.json` を使うストアを作る。
    #[must_use]
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join(SETTINGS_FILE_NAME),
            lock: Mutex::new(()),
        }
    }

    /// 現在の設定を読む。ファイルが無い・JSON が壊れているときは既定値を返す。
    ///
    /// # Errors
    ///
    /// ファイルの読み込みに失敗したときは [`TepstError::Io`] を返す。
    pub fn get(&self) -> Result<AppSettings, TepstError> {
        let _guard = self.lock.lock().map_err(|_| lock_error())?;
        read_settings(&self.path)
    }

    /// 設定の一部を更新して保存し、更新後の設定を返す。
    ///
    /// # Errors
    ///
    /// `split_ratio` が有限の数でないときは [`TepstError::Internal`]、
    /// ファイルの読み書きに失敗したときは [`TepstError::Io`] を返す。
    pub fn set(&self, patch: &AppSettingsPatch) -> Result<AppSettings, TepstError> {
        if let Some(ratio) = patch.split_ratio
            && !ratio.is_finite()
        {
            return Err(TepstError::Internal {
                message: "分割比率は有限の数でなければなりません".to_owned(),
            });
        }
        if let Some(zoom) = patch.editor_zoom
            && !zoom.is_finite()
        {
            return Err(TepstError::Internal {
                message: "エディタの倍率は有限の数でなければなりません".to_owned(),
            });
        }
        let _guard = self.lock.lock().map_err(|_| lock_error())?;
        let mut settings = read_settings(&self.path)?;
        if let Some(locale) = patch.locale {
            settings.locale = locale;
        }
        if let Some(theme) = patch.theme {
            settings.theme = theme;
        }
        if let Some(default_math_syntax) = patch.default_math_syntax {
            settings.default_math_syntax = default_math_syntax;
        }
        if let Some(view_mode) = patch.view_mode {
            settings.view_mode = view_mode;
        }
        if let Some(ratio) = patch.split_ratio {
            settings.split_ratio = normalize_split_ratio(ratio);
        }
        if let Some(zoom) = patch.editor_zoom {
            settings.editor_zoom = normalize_editor_zoom(zoom);
        }
        if let Some(document_settings) = &patch.default_document_settings {
            settings.default_document_settings = document_settings.clone();
        }
        if let Some(items) = &patch.document_settings_dialog_items {
            settings.document_settings_dialog_items.clone_from(items);
        }
        write_json_atomic(&self.path, &settings)?;
        Ok(settings)
    }
}

fn read_settings(path: &Path) -> Result<AppSettings, TepstError> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppSettings::default());
        }
        Err(error) => return Err(io_error(path, error)),
    };
    // 破損した JSON は既定値へフォールバックし、次の set で正常な JSON に回復できるようにする（Web 版と統一）
    let Ok(mut settings) = serde_json::from_str::<AppSettings>(&text) else {
        return Ok(AppSettings::default());
    };
    settings.split_ratio = normalize_split_ratio(settings.split_ratio);
    Ok(settings)
}

pub(crate) fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), TepstError> {
    let mut json = serde_json::to_string_pretty(value).map_err(|error| TepstError::Internal {
        message: error.to_string(),
    })?;
    json.push('\n');
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| io_error(parent, error))?;
    let temporary = temporary_path(path);
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|error| io_error(&temporary, error))?;
        file.write_all(json.as_bytes())
            .map_err(|error| io_error(&temporary, error))?;
        file.sync_all()
            .map_err(|error| io_error(&temporary, error))?;
        drop(file);
        fs::rename(&temporary, path).map_err(|error| io_error(path, error))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn lock_error() -> TepstError {
    TepstError::Internal {
        message: "設定ストアのロックに失敗しました".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("tepst-settings-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn returns_default_when_file_is_missing() {
        let dir = temp_dir("default");
        let store = SettingsStore::new(&dir);
        assert_eq!(store.get().unwrap(), AppSettings::default());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn persists_across_restarts_and_merges_patches() {
        let dir = temp_dir("persist");
        let store = SettingsStore::new(&dir);
        store
            .set(&AppSettingsPatch {
                locale: Some(AppLocale::En),
                theme: Some(AppTheme::Dark),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        store
            .set(&AppSettingsPatch {
                view_mode: Some(ViewMode::Split),
                split_ratio: Some(0.65),
                ..AppSettingsPatch::default()
            })
            .unwrap();

        // 別のインスタンス（再起動を模擬）から同じ設定が読める
        let reopened = SettingsStore::new(&dir);
        assert_eq!(
            reopened.get().unwrap(),
            AppSettings {
                locale: AppLocale::En,
                theme: AppTheme::Dark,
                default_math_syntax: DefaultMathSyntax::Typst,
                view_mode: ViewMode::Split,
                split_ratio: 0.65,
                editor_zoom: DEFAULT_EDITOR_ZOOM,
                default_document_settings: DocumentSettings::default(),
                document_settings_dialog_items: default_dialog_items(),
            }
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn clamps_split_ratio_and_rejects_non_finite() {
        let dir = temp_dir("clamp");
        let store = SettingsStore::new(&dir);
        let updated = store
            .set(&AppSettingsPatch {
                split_ratio: Some(0.95),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert!((updated.split_ratio - MAX_SPLIT_RATIO).abs() < f64::EPSILON);

        let updated = store
            .set(&AppSettingsPatch {
                split_ratio: Some(0.05),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert!((updated.split_ratio - MIN_SPLIT_RATIO).abs() < f64::EPSILON);

        let error = store
            .set(&AppSettingsPatch {
                split_ratio: Some(f64::NAN),
                ..AppSettingsPatch::default()
            })
            .unwrap_err();
        assert!(matches!(error, TepstError::Internal { .. }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn fills_missing_fields_and_ignores_unknown_fields_in_file() {
        let dir = temp_dir("forward-compat");
        fs::write(
            dir.join(SETTINGS_FILE_NAME),
            r#"{"theme":"dark","futureFlag":true}"#,
        )
        .unwrap();
        let store = SettingsStore::new(&dir);
        assert_eq!(
            store.get().unwrap(),
            AppSettings {
                theme: AppTheme::Dark,
                ..AppSettings::default()
            }
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn recovers_from_corrupted_json_on_get_and_set() {
        let dir = temp_dir("corrupted");
        fs::write(dir.join(SETTINGS_FILE_NAME), "{ broken json").unwrap();
        let store = SettingsStore::new(&dir);
        assert_eq!(store.get().unwrap(), AppSettings::default());

        let updated = store
            .set(&AppSettingsPatch {
                theme: Some(AppTheme::Dark),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.theme, AppTheme::Dark);
        assert_eq!(SettingsStore::new(&dir).get().unwrap(), updated);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stores_default_document_settings_and_dialog_items() {
        let dir = temp_dir("document-settings");
        let store = SettingsStore::new(&dir);
        let mut document_settings = DocumentSettings::default();
        document_settings.math.trailing_punctuation = vec![".".to_owned()];
        let updated = store
            .set(&AppSettingsPatch {
                default_document_settings: Some(document_settings.clone()),
                document_settings_dialog_items: Some(vec![]),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.default_document_settings, document_settings);
        assert_eq!(updated.document_settings_dialog_items, Vec::<String>::new());
        assert_eq!(SettingsStore::new(&dir).get().unwrap(), updated);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn fills_document_settings_defaults_for_files_written_before() {
        let dir = temp_dir("document-settings-old");
        fs::write(dir.join(SETTINGS_FILE_NAME), r#"{"theme":"dark"}"#).unwrap();
        let settings = SettingsStore::new(&dir).get().unwrap();
        assert_eq!(
            settings.default_document_settings,
            DocumentSettings::default()
        );
        assert_eq!(
            settings.document_settings_dialog_items,
            vec!["math.trailingPunctuation".to_owned()]
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn broken_new_fields_do_not_reset_other_settings() {
        let dir = temp_dir("broken-new-fields");
        fs::write(
            dir.join(SETTINGS_FILE_NAME),
            r#"{"theme":"dark","locale":"en","documentSettingsDialogItems":[1],"defaultDocumentSettings":{"text":{"font":"XITS"}}}"#,
        )
        .unwrap();
        let store = SettingsStore::new(&dir);
        let settings = store.get().unwrap();
        assert_eq!(settings.theme, AppTheme::Dark);
        assert_eq!(settings.locale, AppLocale::En);
        assert_eq!(
            settings.document_settings_dialog_items,
            vec!["math.trailingPunctuation".to_owned()]
        );
        assert_eq!(
            settings.default_document_settings,
            DocumentSettings::default()
        );

        let updated = store
            .set(&AppSettingsPatch {
                split_ratio: Some(0.6),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.theme, AppTheme::Dark);
        assert_eq!(updated.locale, AppLocale::En);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stores_clamps_and_validates_editor_zoom() {
        let dir = temp_dir("editor-zoom");
        let store = SettingsStore::new(&dir);

        let updated = store
            .set(&AppSettingsPatch {
                editor_zoom: Some(124.6),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.editor_zoom, 125);
        assert_eq!(SettingsStore::new(&dir).get().unwrap().editor_zoom, 125);

        let updated = store
            .set(&AppSettingsPatch {
                editor_zoom: Some(250.0),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.editor_zoom, MAX_EDITOR_ZOOM);

        let updated = store
            .set(&AppSettingsPatch {
                editor_zoom: Some(10.0),
                ..AppSettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.editor_zoom, MIN_EDITOR_ZOOM);

        let error = store
            .set(&AppSettingsPatch {
                editor_zoom: Some(f64::NAN),
                ..AppSettingsPatch::default()
            })
            .unwrap_err();
        assert!(matches!(error, TepstError::Internal { .. }));
        assert_eq!(store.get().unwrap().editor_zoom, MIN_EDITOR_ZOOM);

        fs::write(
            dir.join(SETTINGS_FILE_NAME),
            r#"{"theme":"dark","editorZoom":"invalid"}"#,
        )
        .unwrap();
        let recovered = store.get().unwrap();
        assert_eq!(recovered.theme, AppTheme::Dark);
        assert_eq!(recovered.editor_zoom, DEFAULT_EDITOR_ZOOM);

        fs::write(
            dir.join(SETTINGS_FILE_NAME),
            r#"{"theme":"dark","editorZoom":320}"#,
        )
        .unwrap();
        let clamped = store.get().unwrap();
        assert_eq!(clamped.theme, AppTheme::Dark);
        assert_eq!(clamped.editor_zoom, MAX_EDITOR_ZOOM);

        for out_of_range in [
            r#"{"theme":"dark","editorZoom":1e400}"#,
            r#"{"theme":"dark","editorZoom":-1e400}"#,
        ] {
            fs::write(dir.join(SETTINGS_FILE_NAME), out_of_range).unwrap();
            let recovered_overflow = store.get().unwrap();
            assert_eq!(recovered_overflow.theme, AppTheme::Dark);
            assert_eq!(recovered_overflow.editor_zoom, DEFAULT_EDITOR_ZOOM);

            let updated_after_overflow = store
                .set(&AppSettingsPatch {
                    split_ratio: Some(0.6),
                    ..AppSettingsPatch::default()
                })
                .unwrap();
            assert_eq!(updated_after_overflow.theme, AppTheme::Dark);
            assert_eq!(updated_after_overflow.editor_zoom, DEFAULT_EDITOR_ZOOM);
        }

        fs::remove_dir_all(dir).unwrap();
    }
}
