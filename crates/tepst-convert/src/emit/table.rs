// 初版: Antigravity / Gemini 4 Argon / 2026-11-04 (#108)

//! 表の出力（`docs/03_rust_engine.md` §2.5、`docs/05_document_model.md` §2）。
//!
//! `TableBlock` の形の不変条件（`colSpan`・`rowSpan` が 1 以上、行ごとの列の数がそろう、結合が表や
//! 見出し行の外にはみ出さない、など）は、Rust で直接組み立てられた文書でも守られるよう、ここでも検査する。

use tepst_model::{TableBlock, TableCell, TepstError};

use super::block::mapped;
use super::{Context, Emit, invalid};
use crate::ast::{Call, Expr, Ident, Markup};

/// 縦の結合で、下の行のセルの位置をふさいでいる範囲。
struct RowSpanRange {
    /// ふさいでいる列の範囲（`start..end`）。
    start: u64,
    end: u64,
    /// ふさいでいる最後の行（この行を含む）。
    last_row: u64,
}

/// 表の列の数の上限。`colSpan` が巨大な表を Typst に渡すと、巨大なメモリを確保しようとして
/// プロセスごと落ちる。値と扱いは暫定で、#170 で決定待ち。
const MAX_TABLE_COLUMNS: u64 = 1000;

impl Emit for TableBlock {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let columns = check_table_shape(self)
            .map_err(|msg| invalid(format!("{msg}（ブロック {}）", self.id)))?;
        if columns > MAX_TABLE_COLUMNS {
            return Err(invalid(format!(
                "表の列の数が多すぎます（{columns} 列。上限は {MAX_TABLE_COLUMNS} 列）（ブロック {}）",
                self.id
            )));
        }
        let columns_i64 = i64::try_from(columns)
            .map_err(|_| invalid(format!("表の列の数が大きすぎます（ブロック {}）", self.id)))?;

        cx.in_block(&self.id, |cx| {
            let mut table = Call::new("table").named("columns", Expr::Int(columns_i64));
            let header_rows = self.header_rows as usize;
            let header_columns = u64::from(self.header_columns);

            let mut spans: Vec<RowSpanRange> = Vec::new();
            let mut header_cells: Vec<Expr> = Vec::new();
            let mut body_cells: Vec<Expr> = Vec::new();

            for (row_index, row) in self.rows.iter().enumerate() {
                let row_u64 = row_index as u64;
                spans.retain(|span| span.last_row >= row_u64);
                spans.sort_by_key(|span| span.start);
                let mut next_span = 0;
                let mut column = 0u64;
                let mut new_spans = Vec::new();
                let is_header_row = row_index < header_rows;

                cx.in_block(&row.id, |cx| -> Result<(), TepstError> {
                    for cell in &row.cells {
                        while let Some(span) =
                            spans.get(next_span).filter(|span| span.start == column)
                        {
                            column = span.end;
                            next_span += 1;
                        }
                        let end = column + u64::from(cell.col_span);
                        let last_row = row_u64 + u64::from(cell.row_span) - 1;
                        if last_row > row_u64 {
                            new_spans.push(RowSpanRange {
                                start: column,
                                end,
                                last_row,
                            });
                        }
                        let is_header_cell = is_header_row || column < header_columns;
                        let expr = emit_cell(cell, is_header_cell, cx)?;
                        if is_header_row {
                            header_cells.push(expr);
                        } else {
                            body_cells.push(expr);
                        }
                        column = end;
                    }
                    Ok(())
                })?;

                spans.extend(new_spans);
            }

            if !header_cells.is_empty() {
                let mut header = Call {
                    path: vec![Ident::fixed("table"), Ident::fixed("header")],
                    args: Vec::new(),
                    content: Vec::new(),
                };
                for cell in header_cells {
                    header = header.arg(cell);
                }
                table = table.arg(Expr::Call(header));
            }
            for cell in body_cells {
                table = table.arg(cell);
            }

            let centered = Markup::Embed(Expr::Call(center_table(table)));
            out.push(mapped(&self.id, vec![centered]));
            Ok(())
        })
    }
}

/// 表を中央に置く（03 §2.6）。`align(center, block(align(start, table(..))))` にする。
///
/// `align(center, table(..))` だけでは、セルの文字も中央になる。中身の幅に縮む `block` を挟み、その中の揃えを
/// 既定（`start`）に戻す。表の `align` 引数では戻さない（RawTypst の `#set table(align: ..)` などを上書きするため）。
fn center_table(table: Call) -> Call {
    let aligned = |alignment: &'static str, body: Call| {
        Call::new("align")
            .arg(Expr::Fixed(alignment))
            .arg(Expr::Call(body))
    };
    let body = Call::new("block").arg(Expr::Call(aligned("start", table)));
    aligned("center", body)
}

/// セル 1 つを式（`[..]` または `table.cell(..)[..]`）にする。
///
/// 見出し行・見出し列のセルは中身に `#set text(weight: "bold")` を付ける（セルが空でも付けない）。
/// `colSpan`・`rowSpan` がともに 1 のときは `[..]`、それ以外は `table.cell(colspan: .., rowspan: ..)[..]` にする。
fn emit_cell(
    cell: &TableCell,
    is_header_cell: bool,
    cx: &mut Context<'_>,
) -> Result<Expr, TepstError> {
    let body = cx.in_block(&cell.id, |cx| {
        cx.in_container(|cx| {
            let mut body = Vec::new();
            cell.children.emit(cx, &mut body)?;
            Ok::<_, TepstError>(body)
        })
    })?;
    let body = if is_header_cell && !body.is_empty() {
        let mut with_bold = vec![Markup::Set(
            Call::new("text").named("weight", Expr::Str("bold".to_owned())),
        )];
        with_bold.extend(body);
        with_bold
    } else {
        body
    };
    let mapped_body = vec![mapped(&cell.id, body)];
    if cell.col_span == 1 && cell.row_span == 1 {
        return Ok(Expr::Content(mapped_body));
    }
    let mut table_cell = Call {
        path: vec![Ident::fixed("table"), Ident::fixed("cell")],
        args: Vec::new(),
        content: Vec::new(),
    };
    if cell.col_span > 1 {
        table_cell = table_cell.named("colspan", Expr::Int(i64::from(cell.col_span)));
    }
    if cell.row_span > 1 {
        table_cell = table_cell.named("rowspan", Expr::Int(i64::from(cell.row_span)));
    }
    table_cell = table_cell.content(mapped_body);
    Ok(Expr::Call(table_cell))
}

/// 表の形を検査し、列の数を返す（05 §2）。
fn check_table_shape(table: &TableBlock) -> Result<u64, String> {
    if table.rows.is_empty() {
        return Err("表は 1 行以上の行を持たなければなりません".into());
    }
    let row_count = table.rows.len() as u64;
    let header_rows = u64::from(table.header_rows);
    if header_rows > row_count {
        return Err("表の headerRows が行の数を超えています".into());
    }
    let mut columns: Option<u64> = None;
    let mut spans: Vec<RowSpanRange> = Vec::new();
    for (row_index, row) in (0u64..).zip(&table.rows) {
        spans.retain(|span| span.last_row >= row_index);
        spans.sort_by_key(|span| span.start);
        let mut next_span = 0;
        let mut column = 0u64;
        let mut new_spans = Vec::new();
        for cell in &row.cells {
            if cell.col_span == 0 || cell.row_span == 0 {
                return Err("表のセルの colSpan と rowSpan は 1 以上でなければなりません".into());
            }
            while let Some(span) = spans.get(next_span).filter(|span| span.start == column) {
                column = span.end;
                next_span += 1;
            }
            let end = column + u64::from(cell.col_span);
            if columns.is_some_and(|columns| end > columns) {
                return Err(format!(
                    "表の {} 行目のセルが列の数を超えています",
                    row_index + 1
                ));
            }
            if spans.get(next_span).is_some_and(|span| span.start < end) {
                return Err(format!(
                    "表の {} 行目のセルが、上の行から結合されたセルと重なっています",
                    row_index + 1
                ));
            }
            let last_row = row_index + u64::from(cell.row_span) - 1;
            if last_row >= row_count {
                return Err(format!(
                    "表の {} 行目のセルの rowSpan が表の外にはみ出しています",
                    row_index + 1
                ));
            }
            if row_index < header_rows && last_row >= header_rows {
                return Err(format!(
                    "表の {} 行目の見出しのセルの rowSpan が見出し行の外にはみ出しています",
                    row_index + 1
                ));
            }
            if last_row > row_index {
                new_spans.push(RowSpanRange {
                    start: column,
                    end,
                    last_row,
                });
            }
            column = end;
        }
        while let Some(span) = spans.get(next_span).filter(|span| span.start == column) {
            column = span.end;
            next_span += 1;
        }
        match columns {
            None if column == 0 => return Err("表の 1 行目にセルがありません".into()),
            None => columns = Some(column),
            Some(columns) if column != columns => {
                return Err(format!(
                    "表の {} 行目の列の数が 1 行目と合いません",
                    row_index + 1
                ));
            }
            Some(_) => {}
        }
        spans.extend(new_spans);
    }
    let columns = columns.unwrap_or(0);
    if u64::from(table.header_columns) > columns {
        return Err("表の headerColumns が列の数を超えています".into());
    }
    Ok(columns)
}
