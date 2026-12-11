// 初版: Claude Code / Opus 5.5 / 2026-12-08 (#555)

//! 開いている `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書く（`docs/03_rust_engine.md` §3.4・§5）。
//!
//! すでに PDF があれば、その永続 ID（trailer の `/ID` の 1 つ目）を、これから書く PDF の永続 ID と比べる。
//! 一致すれば黙って上書きし、違うか読めなければ書かずに「衝突」を返す。ユーザーが確かめた後に `overwrite` で呼び直す。
//! これから書く PDF の永続 ID は、Typst が文書の永続 ID（`meta.docId`）から作ったものである（§3.4）。

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tepst_model::TepstError;

use crate::{io_error, temporary_path};

/// 永続 ID を探す、PDF の末尾のバイト数。trailer（または xref stream の辞書）は末尾にある。
const TAIL_BYTES: u64 = 1024 * 1024;

/// TS の `SameNamePdfResult`（04 §2）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SameNamePdfResult {
    /// 書いた。
    Written {
        /// 書いた PDF のファイル名（フォルダを含まない）。
        name: String,
    },
    /// 同じ名前の PDF があり、この文書から出力したものと確かめられなかったので、書かなかった。
    Conflict {
        /// 同じ名前の PDF のファイル名（フォルダを含まない）。
        name: String,
    },
}

/// `document` の `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で `data` を書く。
///
/// 同じ名前のファイルがあれば、`overwrite` でない限り、永続 ID が `data` と一致するときだけ上書きする。
/// 一時ファイルに書いてから名前を変えるので、失敗しても元の PDF を壊さない。
///
/// `data` は、`meta.docId` のある文書から出力した PDF でなければならない。`docId` の無い文書では、Typst が永続 ID を
/// 題名と著者（どちらも無ければ内容）から作るので、別の文書の PDF と一致しうる（03 §3.4）。ここでは確かめられないので、
/// 呼び出し側が守る。
///
/// # Errors
///
/// `data` が PDF でないか永続 ID を読めない・`document` の拡張子が `.pdf` のときは [`TepstError::Internal`]、
/// ほかのアプリが PDF を開いていて書けない（Windows）ときは [`TepstError::FileInUse`]、
/// そのほかの読み書きの失敗は [`TepstError::Io`] を返す。
pub(crate) fn write_same_name_pdf(
    document: &Path,
    data: &[u8],
    overwrite: bool,
) -> Result<SameNamePdfResult, TepstError> {
    if !data.starts_with(b"%PDF-") {
        return Err(TepstError::Internal {
            message: "書く内容が PDF ではありません".to_owned(),
        });
    }
    let Some(new_id) = permanent_id(tail(data)) else {
        return Err(TepstError::Internal {
            message: "書く PDF の永続 ID を読めません".to_owned(),
        });
    };
    let target = same_name_pdf_path(document)?;
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !overwrite {
        // 無いと確かめられたときだけ照合を飛ばす。ほかの理由で有無が分からなければ、読めないものと同じく「不一致」にする
        let matches = match fs::symlink_metadata(&target) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => true,
            Err(error) if is_in_use(&error) => return Err(in_use_error(&target, &error)),
            Err(_) => false,
            Ok(_) => match read_permanent_id(&target) {
                Ok(existing) => existing.as_deref() == Some(new_id.as_slice()),
                Err(error) if is_in_use(&error) => return Err(in_use_error(&target, &error)),
                // 読めないものは、この文書のものと確かめられないので「不一致」にする
                Err(_) => false,
            },
        };
        if !matches {
            return Ok(SameNamePdfResult::Conflict { name });
        }
    }
    write_replacing(&target, data)?;
    Ok(SameNamePdfResult::Written { name })
}

/// `.tepst` と同じフォルダの、拡張子を `.pdf` に替えたパス。
fn same_name_pdf_path(document: &Path) -> Result<PathBuf, TepstError> {
    // `.pdf` の文書なら、文書そのものに書いてしまう
    if document
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("pdf"))
        || document.file_name().is_none()
    {
        return Err(TepstError::Internal {
            message: "この文書のファイル名からは、PDF の名前を作れません".to_owned(),
        });
    }
    Ok(document.with_extension("pdf"))
}

/// 一時ファイルに書き、`sync_all` してから `rename` で置き換える。失敗したら一時ファイルを消す。
fn write_replacing(target: &Path, data: &[u8]) -> Result<(), TepstError> {
    let temporary = temporary_path(target);
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut file| {
            file.write_all(data)?;
            file.sync_all()
        });
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(io_error(&temporary, error));
    }
    if let Err(error) = fs::rename(&temporary, target) {
        let _ = fs::remove_file(&temporary);
        return Err(rename_error(target, &error));
    }
    Ok(())
}

/// 置き換えの失敗を、ほかのアプリが開いているためかどうかで分ける。
fn rename_error(target: &Path, error: &io::Error) -> TepstError {
    if is_in_use(error) {
        return in_use_error(target, error);
    }
    // Windows で、共有の削除を許さずに開かれたファイルへの置き換えは「アクセスが拒否されました」になる。
    // 削除の権限で開き直して、共有違反になれば、ほかのアプリが開いていると分かる（中身は変えない）
    if error.kind() == io::ErrorKind::PermissionDenied
        && let Some(probe) = delete_sharing_violation(target)
    {
        return in_use_error(target, &probe);
    }
    io_error(target, error)
}

/// 削除の権限（`DELETE`）で開き、共有違反になればその誤りを返す。置き換えを妨げるのは、ほかのアプリが
/// 削除の共有（`FILE_SHARE_DELETE`）を許さずに開いていることなので、読み取り・書き込みの共有の有無には依らない。
#[cfg(windows)]
fn delete_sharing_violation(target: &Path) -> Option<io::Error> {
    use std::os::windows::fs::OpenOptionsExt;
    /// `DELETE` のアクセス権。
    const DELETE: u32 = 0x0001_0000;
    OpenOptions::new()
        .access_mode(DELETE)
        .open(target)
        .err()
        .filter(is_in_use)
}

/// Windows 以外では、開いているファイルも置き換えられるので、共有違反は無い。
#[cfg(not(windows))]
const fn delete_sharing_violation(_target: &Path) -> Option<io::Error> {
    None
}

/// ほかのアプリが開いているための失敗か（Windows の共有違反・ロック違反）。
fn is_in_use(error: &io::Error) -> bool {
    /// `ERROR_SHARING_VIOLATION`。
    const SHARING_VIOLATION: i32 = 32;
    /// `ERROR_LOCK_VIOLATION`。
    const LOCK_VIOLATION: i32 = 33;
    cfg!(windows)
        && matches!(
            error.raw_os_error(),
            Some(SHARING_VIOLATION | LOCK_VIOLATION)
        )
}

fn in_use_error(target: &Path, error: &io::Error) -> TepstError {
    TepstError::FileInUse {
        message: format!("{}: {error}", target.display()),
    }
}

/// 既存の PDF の末尾を読み、永続 ID を返す。形式が違えば `None`。
fn read_permanent_id(path: &Path) -> io::Result<Option<Vec<u8>>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TAIL_BYTES)))?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    Ok(permanent_id(&bytes))
}

/// バイト列の末尾 [`TAIL_BYTES`] バイト。
fn tail(data: &[u8]) -> &[u8] {
    let start = data
        .len()
        .saturating_sub(usize::try_from(TAIL_BYTES).unwrap_or(usize::MAX));
    &data[start..]
}

/// PDF の空白文字（ISO 32000-1 の 7.2.2）。
const fn is_pdf_whitespace(byte: u8) -> bool {
    matches!(byte, b'\0' | b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')
}

/// 最後の `/ID [<1 つ目> <2 つ目>]` の 1 つ目（永続 ID）を、文字列の中身のバイト列で返す。
///
/// 増分更新した PDF では、最後の trailer（または xref stream の辞書）が最新である。文字列は、Typst が書く
/// リテラル文字列 `(...)` のほか、ほかのツールが書き直した 16 進文字列 `<...>` も読む。空なら `None`。
pub(crate) fn permanent_id(bytes: &[u8]) -> Option<Vec<u8>> {
    const KEY: &[u8] = b"/ID";
    let mut end = bytes.len();
    while let Some(start) = bytes[..end]
        .windows(KEY.len())
        .rposition(|window| window == KEY)
    {
        let rest = &bytes[start + KEY.len()..];
        let rest = skip_whitespace(rest);
        if let Some(array) = rest.strip_prefix(b"[") {
            // `/ID` の後が配列でなければ（`/IDTree` などの別の名前）、その前を探す
            return parse_string(skip_whitespace(array)).filter(|id| !id.is_empty());
        }
        end = start;
    }
    None
}

fn skip_whitespace(bytes: &[u8]) -> &[u8] {
    let count = bytes
        .iter()
        .take_while(|&&byte| is_pdf_whitespace(byte))
        .count();
    &bytes[count..]
}

/// PDF の文字列（リテラルか 16 進）を読む。閉じていなければ `None`。
fn parse_string(bytes: &[u8]) -> Option<Vec<u8>> {
    match bytes.first()? {
        b'(' => parse_literal(&bytes[1..]),
        b'<' => parse_hex(&bytes[1..]),
        _ => None,
    }
}

/// リテラル文字列の中身（ISO 32000-1 の 7.3.4.2）。最初の `(` の後から読む。
fn parse_literal(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut depth = 0_usize;
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        index += 1;
        match byte {
            b'\\' => {
                let escaped = *bytes.get(index)?;
                index += 1;
                match escaped {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(0x08),
                    b'f' => out.push(0x0c),
                    b'0'..=b'7' => {
                        let mut value = u32::from(escaped - b'0');
                        for _ in 0..2 {
                            match bytes.get(index) {
                                Some(&digit @ b'0'..=b'7') => {
                                    value = value * 8 + u32::from(digit - b'0');
                                    index += 1;
                                }
                                _ => break,
                            }
                        }
                        // 3 桁の 8 進数の上位の桁あふれは無視する（7.3.4.2）
                        out.push(value.to_le_bytes()[0]);
                    }
                    // 行末の `\` は、文字列を次の行に続ける（改行を入れない）
                    b'\r' => {
                        if bytes.get(index) == Some(&b'\n') {
                            index += 1;
                        }
                    }
                    b'\n' => {}
                    // `\(`・`\)`・`\\` と、知らない文字（`\` を無視する）
                    other => out.push(other),
                }
            }
            b'(' => {
                depth += 1;
                out.push(byte);
            }
            b')' => {
                if depth == 0 {
                    return Some(out);
                }
                depth -= 1;
                out.push(byte);
            }
            // 文字列の中の行末は、どの形でも `\n` にする
            b'\r' => {
                if bytes.get(index) == Some(&b'\n') {
                    index += 1;
                }
                out.push(b'\n');
            }
            _ => out.push(byte),
        }
    }
    None
}

/// 16 進文字列の中身（ISO 32000-1 の 7.3.4.3）。最初の `<` の後から読む。
fn parse_hex(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut high: Option<u8> = None;
    for &byte in bytes {
        if byte == b'>' {
            // 桁が奇数なら、最後の桁の後に 0 があるものとする
            if let Some(high) = high {
                out.push(high << 4);
            }
            return Some(out);
        }
        if is_pdf_whitespace(byte) {
            continue;
        }
        let digit = char::from(byte).to_digit(16)?;
        let digit = u8::try_from(digit).ok()?;
        match high.take() {
            Some(high) => out.push(high << 4 | digit),
            None => high = Some(digit),
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Typst が書くのと同じ形の、最小の PDF（中身は読まない）。
    fn pdf(id: &str) -> Vec<u8> {
        format!(
            "%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\nxref\n0 1\ntrailer\n<</Size 2/Root 1 0 R/ID[({id})(instance{id})]>>\nstartxref\n9\n%%EOF"
        )
        .into_bytes()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "tepst-native-same-name-pdf-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    /// 一時ファイルが残っていないことを確かめる。
    fn assert_only(dir: &Path, names: &[&str]) {
        let mut found: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        found.sort();
        assert_eq!(found, names);
    }

    #[test]
    fn reads_the_first_id_of_the_last_trailer() {
        assert_eq!(permanent_id(&pdf("abc+/=")), Some(b"abc+/=".to_vec()));
        // 増分更新で後ろに足した trailer が最新
        let mut updated = pdf("old");
        updated.extend_from_slice(b"\ntrailer\n<< /Prev 9 /ID [ <6E6577> <00> ] >>\n%%EOF");
        assert_eq!(permanent_id(&updated), Some(b"new".to_vec()));
        // 16 進の奇数桁・空白
        assert_eq!(permanent_id(b"/ID[<41 4 >]"), Some(vec![0x41, 0x40]));
        // リテラル文字列のエスケープと入れ子の括弧
        assert_eq!(
            permanent_id(b"/ID [(a\\)b\\050(c)\\\nd\\q\r\n)()]"),
            Some(b"a)b((c)dq\n".to_vec())
        );
    }

    /// Typst が出力した PDF（fixtures）から、文書の永続 ID ごとに違う値を読める（03 §3.4 の試作の結果）。
    #[test]
    fn reads_ids_of_pdfs_from_typst() {
        let paragraph = include_bytes!("../../../fixtures/expected/paragraph-en.pdf");
        let japanese = include_bytes!("../../../fixtures/expected/japanese-ja.pdf");
        let id = permanent_id(tail(paragraph)).unwrap();
        // 128 ビットのハッシュの Base64
        assert_eq!(id.len(), 24);
        assert_ne!(permanent_id(tail(japanese)).unwrap(), id);
    }

    /// 既存の PDF は末尾の [`TAIL_BYTES`] バイトだけを読む。`/ID` がちょうど境界から始まれば読め、1 バイトでも外なら衝突にする。
    #[test]
    fn reads_only_the_tail_of_existing_pdfs() {
        let dir = temp_dir("tail");
        let document = dir.join("a.tepst");
        let target = dir.join("a.pdf");
        let id = b"/ID[(a)(x)]";
        let tail_bytes = usize::try_from(TAIL_BYTES).unwrap();
        for (padding, expected_written) in [
            (tail_bytes - id.len(), true),
            (tail_bytes - id.len() + 1, false),
        ] {
            let mut existing = b"%PDF-1.7\n".to_vec();
            existing.resize(existing.len() + 1024, b'%');
            existing.extend_from_slice(id);
            existing.resize(existing.len() + padding, b' ');
            fs::write(&target, &existing).unwrap();
            let result = write_same_name_pdf(&document, &pdf("a"), false).unwrap();
            assert_eq!(
                matches!(result, SameNamePdfResult::Written { .. }),
                expected_written,
                "{padding}"
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }

    /// ほかのツールが書き直した、xref stream の辞書に `/ID` があり、後ろに圧縮されたバイト列が続く形も読む。
    #[test]
    fn reads_ids_in_xref_stream_dictionaries() {
        let mut updated = b"%PDF-1.7\n9 0 obj\n<</Type/XRef/Size 10/W[1 2 1]/ID[<61> <00FF>]/Filter/FlateDecode/Length 6>>stream\n".to_vec();
        updated.extend_from_slice(&[0x78, 0x9c, 0x29, 0x49, 0xff, 0x00]);
        updated.extend_from_slice(b"\nendstream\nendobj\nstartxref\n9\n%%EOF\n");
        assert_eq!(permanent_id(&updated), Some(b"a".to_vec()));
    }

    #[test]
    fn ignores_other_names_and_broken_ids() {
        assert_eq!(permanent_id(b"<</IDTree 1 0 R>>"), None);
        assert_eq!(permanent_id(b"/ID[(a)()]/IDTree[(b)]"), Some(b"a".to_vec()));
        assert_eq!(permanent_id(b"/ID[(abc"), None);
        assert_eq!(permanent_id(b"/ID[<4G>]"), None);
        assert_eq!(permanent_id(b"/ID[()()]"), None);
        assert_eq!(permanent_id(b"/ID 1 0 R"), None);
        assert_eq!(permanent_id(b""), None);
    }

    #[test]
    fn writes_beside_the_document_when_there_is_no_pdf() {
        let dir = temp_dir("new");
        let document = dir.join("報告.tepst");
        let result = write_same_name_pdf(&document, &pdf("a"), false).unwrap();
        assert_eq!(
            result,
            SameNamePdfResult::Written {
                name: "報告.pdf".to_owned()
            }
        );
        assert_eq!(fs::read(dir.join("報告.pdf")).unwrap(), pdf("a"));
        assert_only(&dir, &["報告.pdf"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn overwrites_only_the_pdf_of_the_same_document() {
        let dir = temp_dir("same");
        let document = dir.join("a.tepst");
        let target = dir.join("a.pdf");
        fs::write(&target, pdf("a")).unwrap();
        let mut edited = pdf("a");
        edited.extend_from_slice(b"\n% edited");
        assert!(matches!(
            write_same_name_pdf(&document, &edited, false).unwrap(),
            SameNamePdfResult::Written { .. }
        ));
        assert_eq!(fs::read(&target).unwrap(), edited);

        // 別の文書の PDF は、確かめるまで変えない
        let other = pdf("b");
        assert_eq!(
            write_same_name_pdf(&document, &other, false).unwrap(),
            SameNamePdfResult::Conflict {
                name: "a.pdf".to_owned()
            }
        );
        assert_eq!(fs::read(&target).unwrap(), edited);
        assert!(matches!(
            write_same_name_pdf(&document, &other, true).unwrap(),
            SameNamePdfResult::Written { .. }
        ));
        assert_eq!(fs::read(&target).unwrap(), other);
        assert_only(&dir, &["a.pdf"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unreadable_pdfs_are_conflicts() {
        let dir = temp_dir("unreadable");
        let document = dir.join("a.tepst");
        let target = dir.join("a.pdf");
        // 永続 ID の無いファイル
        fs::write(&target, b"not a pdf").unwrap();
        assert!(matches!(
            write_same_name_pdf(&document, &pdf("a"), false).unwrap(),
            SameNamePdfResult::Conflict { .. }
        ));
        assert_eq!(fs::read(&target).unwrap(), b"not a pdf");
        // 読めない（ディレクトリ）。強制しても置き換えられず、IO になる
        fs::remove_file(&target).unwrap();
        fs::create_dir(&target).unwrap();
        assert!(matches!(
            write_same_name_pdf(&document, &pdf("a"), false).unwrap(),
            SameNamePdfResult::Conflict { .. }
        ));
        let error = write_same_name_pdf(&document, &pdf("a"), true).unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert!(target.is_dir());
        assert_only(&dir, &["a.pdf"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_data_that_is_not_a_pdf_and_pdf_documents() {
        let dir = temp_dir("reject");
        let document = dir.join("a.tepst");
        for data in [b"hello".to_vec(), b"%PDF-1.7\n%%EOF".to_vec()] {
            let error = write_same_name_pdf(&document, &data, true).unwrap_err();
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        for name in ["a.pdf", "a.PDF"] {
            let error = write_same_name_pdf(&dir.join(name), &pdf("a"), true).unwrap_err();
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        assert_only(&dir, &[]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_result_is_tagged_with_status() {
        assert_eq!(
            serde_json::to_value(SameNamePdfResult::Written {
                name: "a.pdf".to_owned()
            })
            .unwrap(),
            serde_json::json!({ "status": "written", "name": "a.pdf" })
        );
        assert_eq!(
            serde_json::to_value(SameNamePdfResult::Conflict {
                name: "a.pdf".to_owned()
            })
            .unwrap(),
            serde_json::json!({ "status": "conflict", "name": "a.pdf" })
        );
    }

    /// Windows で、ほかのアプリ（共有を許さずに開いたビューア）が開いている PDF には、専用のエラーを返し、元の PDF を変えない。
    #[cfg(windows)]
    #[test]
    fn pdfs_open_in_another_app_are_reported_as_in_use() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = temp_dir("in-use");
        let document = dir.join("a.tepst");
        let target = dir.join("a.pdf");
        fs::write(&target, pdf("a")).unwrap();
        // 読み取りの共有だけを許す（削除・書き込みは許さない）ビューアをまねる
        let viewer = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&target)
            .unwrap();
        let error = write_same_name_pdf(&document, &pdf("a"), false).unwrap_err();
        assert!(matches!(error, TepstError::FileInUse { .. }), "{error:?}");
        // 読み取り・書き込みは共有し、削除だけを共有しないビューアも同じ
        drop(viewer);
        let viewer = OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&target)
            .unwrap();
        let error = write_same_name_pdf(&document, &pdf("a"), false).unwrap_err();
        assert!(matches!(error, TepstError::FileInUse { .. }), "{error:?}");
        // 共有を何も許さないときは、読むときに分かる
        drop(viewer);
        let viewer = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();
        let error = write_same_name_pdf(&document, &pdf("b"), false).unwrap_err();
        assert!(matches!(error, TepstError::FileInUse { .. }), "{error:?}");
        drop(viewer);
        assert_eq!(fs::read(&target).unwrap(), pdf("a"));
        assert_only(&dir, &["a.pdf"]);
        fs::remove_dir_all(dir).unwrap();
    }
}
