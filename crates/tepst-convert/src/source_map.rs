// 初版: Antigravity / Gemini 4 / 2026-10-30 (#21)

//! Typst ソースのバイト範囲とノード ID の対応表（`docs/03_rust_engine.md` §2.2）。
//!
//! ブロック単位で記録する。入れ子のブロック（リストの項目の中の段落など）も記録するので、範囲は入れ子になる。
//! エントリは文書の中の順（親が子より先）に並ぶ。

use std::ops::Range;

/// ソースマップに記録したブロックの種類。診断の範囲を TS に渡せるかを決めるのに使う（03 §2.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceMapBlockKind {
    /// `RawTypst` のブロック。出力はユーザーが書いた `src` そのものなので、出力の中の位置が `src` の中の位置になる。
    RawTypst,
    /// そのほかのブロック。出力はエスケープや関数の呼び出しを含み、出力の中の位置は文書の中の位置にならない。
    Other,
}

/// 1 つのブロックノードに対応する Typst ソース上の UTF-8 バイト範囲。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceMapEntry {
    /// Typst ソース（`main.typ`）内の UTF-8 バイト範囲（`start..end`）。
    pub byte_range: Range<usize>,
    /// 対応するブロックの ID（`ParagraphBlock::id` など）。
    pub node_id: String,
    /// ブロックの種類。
    pub kind: SourceMapBlockKind,
}

/// Typst ソースの UTF-8 バイト範囲とブロックノード ID の対応表。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SourceMap {
    entries: Vec<SourceMapEntry>,
}

impl SourceMap {
    /// エントリの列からソースマップを作る。
    #[must_use]
    pub(crate) fn new(entries: Vec<SourceMapEntry>) -> Self {
        Self { entries }
    }

    /// 記録されている全エントリを返す。
    #[must_use]
    pub fn entries(&self) -> &[SourceMapEntry] {
        &self.entries
    }

    /// 指定した UTF-8 バイト位置を含むブロックのうち、最も内側のブロックのノード ID を返す。
    #[must_use]
    pub fn lookup(&self, byte_offset: usize) -> Option<&str> {
        self.lookup_entry(byte_offset)
            .map(|entry| entry.node_id.as_str())
    }

    /// 指定した UTF-8 バイト位置を含むブロックのうち、最も内側のブロックのエントリを返す。
    ///
    /// エントリは親が子より先に並ぶので、位置を含む最後のエントリが最も内側である。
    #[must_use]
    pub fn lookup_entry(&self, byte_offset: usize) -> Option<&SourceMapEntry> {
        self.entries.iter().rfind(|entry| {
            if entry.byte_range.is_empty() {
                entry.byte_range.start == byte_offset
            } else {
                entry.byte_range.contains(&byte_offset)
            }
        })
    }

    /// 指定した UTF-8 バイト範囲をすべて含むブロックのうち、最も内側のブロックのエントリを返す
    /// （診断をノード ID に変換するのに使う。`docs/03_rust_engine.md` §2.2）。
    ///
    /// 空の範囲（`p..p`）は、`start <= p <= end` のブロックに含まれるとみなす。ブロックの末尾を指す診断
    /// （閉じ忘れなど）も、そのブロックに結び付けるため。範囲が複数のブロックにまたがるときは、両方を含む親を返す。
    #[must_use]
    pub fn lookup_range(&self, byte_range: &Range<usize>) -> Option<&SourceMapEntry> {
        self.entries.iter().rfind(|entry| {
            entry.byte_range.start <= byte_range.start && byte_range.end <= entry.byte_range.end
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_up_node_id_by_byte_offset() {
        let map = SourceMap::new(vec![
            SourceMapEntry {
                byte_range: 0..5,
                node_id: "block-1".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 7..13,
                node_id: "block-2".into(),
                kind: SourceMapBlockKind::Other,
            },
        ]);

        assert_eq!(map.lookup(0), Some("block-1"));
        assert_eq!(map.lookup(4), Some("block-1"));
        assert_eq!(map.lookup(5), None);
        assert_eq!(map.lookup(6), None);
        assert_eq!(map.lookup(7), Some("block-2"));
        assert_eq!(map.lookup(12), Some("block-2"));
        assert_eq!(map.lookup(13), None);
    }

    #[test]
    fn looks_up_innermost_block() {
        let map = SourceMap::new(vec![
            SourceMapEntry {
                byte_range: 0..20,
                node_id: "list".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 2..8,
                node_id: "item-1".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 3..5,
                node_id: "paragraph".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 10..18,
                node_id: "item-2".into(),
                kind: SourceMapBlockKind::Other,
            },
        ]);
        assert_eq!(map.lookup(0), Some("list"));
        assert_eq!(map.lookup(2), Some("item-1"));
        assert_eq!(map.lookup(4), Some("paragraph"));
        assert_eq!(map.lookup(5), Some("item-1"));
        assert_eq!(map.lookup(9), Some("list"));
        assert_eq!(map.lookup(12), Some("item-2"));
        assert_eq!(map.lookup(20), None);
        assert_eq!(
            map.lookup_entry(4).map(|entry| entry.byte_range.clone()),
            Some(3..5)
        );
    }

    #[test]
    fn looks_up_innermost_block_containing_whole_range() {
        let map = SourceMap::new(vec![
            SourceMapEntry {
                byte_range: 0..20,
                node_id: "list".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 2..8,
                node_id: "item-1".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 10..18,
                node_id: "item-2".into(),
                kind: SourceMapBlockKind::Other,
            },
            SourceMapEntry {
                byte_range: 25..25,
                node_id: "empty".into(),
                kind: SourceMapBlockKind::Other,
            },
        ]);
        let id = |range: Range<usize>| map.lookup_range(&range).map(|e| e.node_id.as_str());
        assert_eq!(id(3..5), Some("item-1"));
        assert_eq!(id(2..8), Some("item-1"));
        // 2 つの項目にまたがる範囲は、両方を含む親
        assert_eq!(id(4..12), Some("list"));
        // 空の範囲は、ブロックの末尾の位置も含む
        assert_eq!(id(8..8), Some("item-1"));
        assert_eq!(id(9..9), Some("list"));
        // 子のブロックの外で、親の中（親の出力の先頭・項目の間・末尾）
        assert_eq!(id(0..2), Some("list"));
        assert_eq!(id(8..10), Some("list"));
        assert_eq!(id(18..20), Some("list"));
        assert_eq!(id(25..25), Some("empty"));
        // どのブロックにも含まれない
        assert_eq!(id(18..22), None);
        assert_eq!(id(21..21), None);
        assert_eq!(id(25..26), None);
    }

    #[test]
    fn looks_up_empty_range_at_exact_offset() {
        let map = SourceMap::new(vec![SourceMapEntry {
            byte_range: 0..0,
            node_id: "empty-block".into(),
            kind: SourceMapBlockKind::Other,
        }]);
        assert_eq!(map.lookup(0), Some("empty-block"));
        assert_eq!(map.lookup(1), None);
    }
}
