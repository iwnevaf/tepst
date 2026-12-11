// 初版: Antigravity / Gemini 4 Neon / 2026-11-25 (#397)

//! `tepst-render` のビルド識別子（Git コミットハッシュ先頭 8 桁＋未コミット変更の `-dirty`）を
//! コンパイル時に環境変数 `TEPST_ENGINE_BUILD_ID` として埋め込む（03 §5、#397）。
//!
//! 環境変数 `TEPST_BUILD_ID` が非空ならそちらを優先する。
//! Git が使えない環境（ソースアーカイブなど）では設定せず、`option_env!` が `None` になる。

use std::path::{Path, PathBuf};
use std::process::Command;

fn git_output(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

fn git_path(spec: &str) -> Option<PathBuf> {
    let raw = git_output(&["rev-parse", "--git-path", spec])?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(PathBuf::from(trimmed))
}

fn emit_rerun_if_exists(path: &Path) {
    if path.exists() {
        println!("cargo:rerun-if-changed={}", path.display());
    }
}

fn emit_git_rerun_hints() {
    if let Some(head_path) = git_path("HEAD") {
        emit_rerun_if_exists(&head_path);
        if let Ok(head_contents) = std::fs::read_to_string(&head_path)
            && let Some(reference) = head_contents.trim().strip_prefix("ref: ")
            && let Some(ref_path) = git_path(reference.trim())
        {
            emit_rerun_if_exists(&ref_path);
        }
    }
    for name in ["packed-refs", "index"] {
        if let Some(path) = git_path(name) {
            emit_rerun_if_exists(&path);
        }
    }
}

fn resolve_build_id() -> Option<String> {
    if let Ok(env_id) = std::env::var("TEPST_BUILD_ID") {
        let trimmed = env_id.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }

    let head = git_output(&["rev-parse", "HEAD"])?;
    let sha = head.trim();
    if sha.len() != 40 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let short_sha = sha[..8].to_ascii_lowercase();

    let status = git_output(&["status", "--porcelain", "--untracked-files=no"])?;
    if status.trim().is_empty() {
        Some(short_sha)
    } else {
        Some(format!("{short_sha}-dirty"))
    }
}

fn main() {
    println!("cargo:rerun-if-env-changed=TEPST_BUILD_ID");
    println!("cargo:rerun-if-changed=build.rs");
    emit_git_rerun_hints();

    if let Some(build_id) = resolve_build_id() {
        println!("cargo:rustc-env=TEPST_ENGINE_BUILD_ID={build_id}");
    }
}
