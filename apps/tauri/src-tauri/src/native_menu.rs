// 初版: Codex / GPT-6.2 Sol / 2026-11-30 (#474)

//! 共通の表示データをウィンドウメニューに反映し、項目の選択を画面へ返す。

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{
    CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
};
use tauri::{Emitter, Manager, WebviewWindow, Window, Wry};
use tepst_model::ErrorPayload;

use crate::commands::internal_error;

const SELECTION_EVENT: &str = "tepst://native-menu-selection";

#[derive(Deserialize, PartialEq)]
pub struct MenuGroup {
    label: String,
    #[serde(default)]
    disabled: bool,
    items: Vec<MenuEntry>,
}

#[derive(Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
enum MenuEntry {
    Item {
        id: String,
        label: String,
        #[serde(default)]
        disabled: bool,
        checked: Option<bool>,
        shortcut: Option<String>,
    },
    Separator,
    Submenu {
        #[serde(flatten)]
        group: MenuGroup,
    },
}

struct Action {
    id: String,
    enabled: bool,
    check: Option<(CheckMenuItem<Wry>, bool)>,
}

struct ActiveMenu {
    session: String,
    groups: Vec<MenuGroup>,
    submenus: Vec<Submenu<Wry>>,
    actions: HashMap<MenuId, Action>,
}

#[derive(Default)]
pub struct NativeMenu(Mutex<Option<ActiveMenu>>);

#[derive(Clone, Serialize)]
struct Selection<'a> {
    session: &'a str,
    id: &'a str,
}

/// Win32 のタブ区切りでキーを表示する。翻訳やファイル名に含まれる & は文字として出す。
fn menu_text(label: &str, shortcut: Option<&str>) -> String {
    let mut text = label
        .replace(['\0', '\t', '\r', '\n'], " ")
        .replace('&', "&&");
    if let Some(shortcut) = shortcut {
        text.push('\t');
        text.push_str(shortcut);
    }
    text
}

fn build_group(
    window: &WebviewWindow,
    group: &MenuGroup,
    actions: &mut HashMap<MenuId, Action>,
) -> tauri::Result<Submenu<Wry>> {
    let submenu = Submenu::new(window, menu_text(&group.label, None), !group.disabled)?;
    for entry in &group.items {
        match entry {
            MenuEntry::Separator => submenu.append(&PredefinedMenuItem::separator(window)?)?,
            MenuEntry::Submenu { group } => {
                submenu.append(&build_group(window, group, actions)?)?;
            }
            MenuEntry::Item {
                id,
                label,
                disabled,
                checked,
                shortcut,
            } => {
                let text = menu_text(label, shortcut.as_deref());
                let (native_id, check) = if let Some(checked) = checked {
                    let item = CheckMenuItem::new(window, text, !disabled, *checked, None::<&str>)?;
                    submenu.append(&item)?;
                    (item.id().clone(), Some((item, *checked)))
                } else {
                    let item = MenuItem::new(window, text, !disabled, None::<&str>)?;
                    submenu.append(&item)?;
                    (item.id().clone(), None)
                };
                actions.insert(
                    native_id,
                    Action {
                        id: id.clone(),
                        enabled: !disabled,
                        check,
                    },
                );
            }
        }
    }
    Ok(submenu)
}

fn recent_id(entry: &MenuEntry) -> Option<&str> {
    match entry {
        MenuEntry::Item {
            id,
            checked: None,
            shortcut: None,
            ..
        } if id.starts_with("recent:") => Some(id),
        _ => None,
    }
}

fn is_recent_group(group: &MenuGroup) -> bool {
    !group.items.is_empty() && group.items.iter().all(|entry| recent_id(entry).is_some())
}

fn recent_item_positions(before: &[MenuEntry], after: &[MenuEntry]) -> Vec<Option<usize>> {
    after
        .iter()
        .map(|entry| {
            let id = recent_id(entry)?;
            before.iter().position(|old| recent_id(old) == Some(id))
        })
        .collect()
}

/// 履歴の項目は、新しい項目を作らずに既存の項目の並べ替え・削除・更新だけで反映する。
///
/// Muda はプロセス全体の 16 ビットのコマンド ID を順に割り当て、使い切ると先頭へ戻る。
/// 生きている項目の ID と重なると、選択が別の項目に配送される（#479）。差分の更新で
/// 項目を作らなければ、生きている項目はすべて直近の作り直しでまとめて割り当てた
/// 連続した ID を持つので、重ならない。新しいファイル ID は [`same_layout`] で作り直しに回す。
///
/// この前提: (a) 同じウィンドウに、長く生きる別の Muda のメニュー（コンテキストメニュー・
/// トレイなど）を付けない。Muda はそれらの木も同じ下位 16 ビットで探すので、足すときは
/// ID の重なりを考え直す。(b) 1 つのメニューの項目数（作り直しの前後の合計）が、
/// 一巡の 60,440 個より十分小さい。
fn update_recent_items(
    submenu: &Submenu<Wry>,
    before: &[MenuEntry],
    after: &[MenuEntry],
    actions: &mut HashMap<MenuId, Action>,
) -> tauri::Result<()> {
    let positions = recent_item_positions(before, after);
    let in_same_order = before.len() == after.len()
        && positions
            .iter()
            .enumerate()
            .all(|(index, old)| *old == Some(index));
    let items = submenu.items()?;
    // 遅れて届く Windows の通知が別の文書を選ばないように、ハンドルは同じ文書にだけ再利用する。
    let reused: Option<Vec<MenuItem<Wry>>> = positions
        .iter()
        .map(|position| items.get((*position)?)?.as_menuitem().cloned())
        .collect();
    let Some(reused) = reused else {
        // same_layout が新しいファイル ID を作り直しに回すので、ここには来ない。
        return Err(std::io::Error::other("履歴の項目を再利用できない").into());
    };
    if !in_same_order {
        for (index, item) in items.iter().enumerate().rev() {
            submenu.remove_at(index)?;
            actions.remove(item.id());
        }
    }

    for (entry, item) in after.iter().zip(reused) {
        let MenuEntry::Item {
            id,
            label,
            disabled,
            ..
        } = entry
        else {
            continue;
        };
        item.set_text(menu_text(label, None))?;
        item.set_enabled(!disabled)?;
        if !in_same_order {
            submenu.append(&item)?;
        }
        actions.insert(
            item.id().clone(),
            Action {
                id: id.clone(),
                enabled: !disabled,
                check: None,
            },
        );
    }
    Ok(())
}
/// 固定項目の構成が変わらない間は、Win32 の項目ハンドルを再利用する。
/// 頻繁な選択状態の更新で Win32 のコマンド ID を消費しない。
/// 履歴に新しいファイル ID が加わったときは、メニュー全体を作り直す（[`update_recent_items`]）。
fn same_layout(before: &MenuGroup, after: &MenuGroup) -> bool {
    if is_recent_group(before) && is_recent_group(after) {
        return recent_item_positions(&before.items, &after.items)
            .iter()
            .all(Option::is_some);
    }
    before.items.len() == after.items.len()
        && before
            .items
            .iter()
            .zip(&after.items)
            .all(|(before, after)| match (before, after) {
                (MenuEntry::Separator, MenuEntry::Separator) => true,
                (MenuEntry::Submenu { group: before }, MenuEntry::Submenu { group: after }) => {
                    same_layout(before, after)
                }
                (
                    MenuEntry::Item {
                        id: old_id,
                        checked: old_checked,
                        ..
                    },
                    MenuEntry::Item { id, checked, .. },
                ) => old_id == id && old_checked.is_some() == checked.is_some(),
                _ => false,
            })
}

fn update_group(
    submenu: &Submenu<Wry>,
    before: &MenuGroup,
    after: &MenuGroup,
    actions: &mut HashMap<MenuId, Action>,
) -> tauri::Result<()> {
    if before == after {
        return Ok(());
    }
    if before.label != after.label {
        submenu.set_text(menu_text(&after.label, None))?;
    }
    if before.disabled != after.disabled {
        submenu.set_enabled(!after.disabled)?;
    }
    if is_recent_group(after) {
        return update_recent_items(submenu, &before.items, &after.items, actions);
    }
    for ((item, before), after) in submenu
        .items()?
        .into_iter()
        .zip(&before.items)
        .zip(&after.items)
    {
        if before == after {
            continue;
        }
        match (item, after) {
            (MenuItemKind::Submenu(child), MenuEntry::Submenu { group }) => {
                if let MenuEntry::Submenu { group: before } = before {
                    update_group(&child, before, group, actions)?;
                }
            }
            (
                MenuItemKind::MenuItem(item),
                MenuEntry::Item {
                    label,
                    disabled,
                    shortcut,
                    ..
                },
            ) => {
                item.set_text(menu_text(label, shortcut.as_deref()))?;
                item.set_enabled(!disabled)?;
                if let Some(action) = actions.get_mut(item.id()) {
                    action.enabled = !disabled;
                }
            }
            (
                MenuItemKind::Check(item),
                MenuEntry::Item {
                    label,
                    disabled,
                    checked: Some(checked),
                    shortcut,
                    ..
                },
            ) => {
                item.set_text(menu_text(label, shortcut.as_deref()))?;
                item.set_enabled(!disabled)?;
                item.set_checked(*checked)?;
                if let Some(action) = actions.get_mut(item.id()) {
                    action.enabled = !disabled;
                    action.check = Some((item, *checked));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn apply_menu(
    window: &WebviewWindow,
    state: &mut Option<ActiveMenu>,
    session: String,
    groups: Vec<MenuGroup>,
) -> tauri::Result<()> {
    if groups.is_empty() {
        window.remove_menu()?;
        *state = None;
        return Ok(());
    }
    if let Some(active) = state.as_mut()
        && active.groups.len() == groups.len()
        && active
            .groups
            .iter()
            .zip(&groups)
            .all(|(before, after)| same_layout(before, after))
    {
        for ((submenu, before), after) in active.submenus.iter().zip(&active.groups).zip(&groups) {
            update_group(submenu, before, after, &mut active.actions)?;
        }
        active.session = session;
        active.groups = groups;
        return Ok(());
    }
    let menu = Menu::new(window)?;
    let mut actions = HashMap::new();
    let mut submenus = Vec::with_capacity(groups.len());
    for group in &groups {
        let submenu = build_group(window, group, &mut actions)?;
        menu.append(&submenu)?;
        submenus.push(submenu);
    }
    window.set_menu(menu)?;
    *state = Some(ActiveMenu {
        session,
        groups,
        submenus,
        actions,
    });
    Ok(())
}

/// 画面のメニュースナップショットを現在のウィンドウへ反映する。
#[tauri::command]
#[allow(
    clippy::needless_pass_by_value,
    reason = "Tauri command の引数は値で受け取る"
)]
pub fn platform_set_native_menu(
    window: WebviewWindow,
    session: String,
    menus: Vec<MenuGroup>,
) -> Result<(), ErrorPayload> {
    let state = window.state::<NativeMenu>();
    let mut state = state
        .inner()
        .0
        .lock()
        .map_err(|error| internal_error(error.to_string()))?;
    if let Err(error) = apply_menu(&window, &mut state, session, menus) {
        // 途中までの更新を次の差分の基準にしない。
        *state = None;
        let _ = window.remove_menu();
        return Err(internal_error(error.to_string()));
    }
    Ok(())
}

pub fn on_menu_event(window: &Window, event: &MenuEvent) {
    let state = window.state::<NativeMenu>();
    let Ok(state) = state.inner().0.lock() else {
        return;
    };
    let Some(active) = state.as_ref() else { return };
    let Some(action) = active.actions.get(event.id()) else {
        return;
    };
    if let Some((item, checked)) = &action.check {
        // Windows は選択時にチェックを自動反転する。Action が状態を変えるまで元の値を表示する。
        let _ = item.set_checked(*checked);
    }
    if action.enabled {
        let _ = window.emit_to(
            window.label(),
            SELECTION_EVENT,
            Selection {
                session: &active.session,
                id: &action.id,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_text_escapes_filename_and_adds_display_only_shortcut() {
        assert_eq!(
            menu_text("A & B\t.tepst", Some("Ctrl+Shift+P")),
            "A && B .tepst\tCtrl+Shift+P"
        );
    }

    #[test]
    fn recent_item_handles_follow_file_ids_and_are_not_reassigned() {
        let entries = |ids: &[&str]| -> Vec<MenuEntry> {
            ids.iter()
                .map(|id| MenuEntry::Item {
                    id: format!("recent:{id}"),
                    label: (*id).to_owned(),
                    disabled: false,
                    checked: None,
                    shortcut: None,
                })
                .collect()
        };
        let before = entries(&["a", "b", "c"]);
        let after = entries(&["b", "d", "a"]);
        assert_eq!(
            recent_item_positions(&before, &after),
            [Some(1), None, Some(0)]
        );
    }

    #[test]
    fn layout_preserves_fixed_items_when_recent_items_change() {
        let before = serde_json::json!({
            "label": "ファイル",
            "items": [
                {"type": "item", "id": "view.preview", "label": "プレビュー", "checked": false},
                {"type": "separator"},
                {"type": "submenu", "label": "履歴", "items": [
                    {"type": "item", "id": "recent:1", "label": "A.tepst"}
                ]}
            ]
        });
        let old: MenuGroup = serde_json::from_value(before.clone()).unwrap();
        let mut update = before.clone();
        update["label"] = "File".into();
        update["items"][0]["disabled"] = true.into();
        update["items"][0]["checked"] = true.into();
        let translated: MenuGroup = serde_json::from_value(update.clone()).unwrap();
        assert!(same_layout(&old, &translated));

        // 新しいファイル ID は項目を作るので、メニュー全体を作り直す（#479）。
        update["items"][2]["items"][0]["id"] = "recent:2".into();
        let new_recent: MenuGroup = serde_json::from_value(update).unwrap();
        assert!(!same_layout(&old, &new_recent));

        let mut more = before;
        more["items"][2]["items"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "type": "item", "id": "recent:3", "label": "B.tepst"
            }));
        let expanded: MenuGroup = serde_json::from_value(more.clone()).unwrap();
        assert!(!same_layout(&old, &expanded));
        // 削除と並べ替えは既存の項目だけで反映できる。
        assert!(same_layout(&expanded, &old));
        let mut reordered = more.clone();
        reordered["items"][2]["items"]
            .as_array_mut()
            .unwrap()
            .reverse();
        let reordered: MenuGroup = serde_json::from_value(reordered).unwrap();
        assert!(same_layout(&expanded, &reordered));

        more["items"][0]["id"] = "view.other".into();
        let different_action: MenuGroup = serde_json::from_value(more).unwrap();
        assert!(!same_layout(&old, &different_action));
    }

    /// Muda のコマンド ID は 16 ビット（1000〜61,439 の 60,440 個）で、使い切ると先頭へ戻る
    /// （生きている項目の ID も避けない）。メニュー全体を作り直すときだけ項目を作る方針なら、
    /// 割り当ての総数が 65,536 の 2 倍を越え、ID が 2 回以上一巡しても、選択が別の項目に
    /// 配送されないことを Win32 の `WM_COMMAND` で確かめる（#479）。
    ///
    /// `apply_menu`・`same_layout` は通らず、Muda を直接使って、この方針が依って立つ Muda の
    /// 性質を確かめるテストである（差分の更新が項目を作らないことは上のテストで見る）。
    #[cfg(windows)]
    #[test]
    fn rebuilt_menu_dispatches_selection_across_command_id_wraparound() {
        use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetMenu, GetMenuItemCount, GetMenuItemID, GetSubMenu,
            SendMessageW, WM_COMMAND, WS_OVERLAPPEDWINDOW,
        };

        // 固定項目 4 つ・区切り・履歴 8 件。1 回の作り直しで 13 個の ID を使う。
        const FIXED: [&str; 4] = ["file.new", "file.open", "file.save", "file.close"];
        const RECENT: usize = 8;
        // 割り当ての総数が 65,536 の 2 倍を越えるまで作り直す（ID の一巡は 60,440 個）。
        const ALLOCATIONS: usize = 2 * 65_536 + 1_000;

        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: 既定のクラスで、このスレッドが持つ最上位のウィンドウを作る。
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_OVERLAPPEDWINDOW,
                0,
                0,
                100,
                100,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null());
        while MenuEvent::receiver().try_recv().is_ok() {}

        let mut active: Option<Menu> = None;
        let mut allocated = 0;
        let mut previous_first = 0;
        let mut previous_ids: Vec<u32> = Vec::new();
        let mut wrapped = 0;
        let mut file_id = 0_usize;
        while allocated < ALLOCATIONS {
            let menu = Menu::new();
            let file = Submenu::new("ファイル", true);
            let mut expected = Vec::new();
            for id in FIXED {
                let item = MenuItem::with_id(id, id, true, None);
                file.append(&item).unwrap();
                expected.push(id.to_owned());
            }
            file.append(&PredefinedMenuItem::separator()).unwrap();
            for _ in 0..RECENT {
                file_id += 1;
                let id = format!("recent:{file_id}");
                let item = MenuItem::with_id(id.as_str(), &id, true, None);
                file.append(&item).unwrap();
                expected.push(id);
            }
            menu.append(&file).unwrap();
            allocated += FIXED.len() + 1 + RECENT;
            // SAFETY: hwnd はこのスレッドで作った有効なウィンドウ。古いメニューを外してから付ける。
            unsafe {
                if let Some(old) = active.take() {
                    old.remove_for_hwnd(hwnd as isize).unwrap();
                }
                menu.init_for_hwnd(hwnd as isize).unwrap();
            }

            // SAFETY: init_for_hwnd がウィンドウに付けたメニューを読み、同じスレッドで通知を送る。
            let ids: Vec<u32> = unsafe {
                let submenu = GetSubMenu(GetMenu(hwnd), 0);
                // 区切りの位置を飛ばす。
                (0..GetMenuItemCount(submenu))
                    .filter(|position| usize::try_from(*position).ok() != Some(FIXED.len()))
                    .map(|position| GetMenuItemID(submenu, position))
                    .collect()
            };
            assert_eq!(ids.len(), expected.len());
            if ids[0] < previous_first {
                wrapped += 1;
            }
            previous_first = ids[0];
            // 作り直しの後に遅れて届く、前のメニューの ID は、どの項目にも配送されない。
            for command in &previous_ids {
                assert!(
                    !ids.contains(command),
                    "前のメニューの ID {command} が再利用された"
                );
                // SAFETY: 同じスレッドのウィンドウへ送るので、Muda のサブクラスがその場で処理する。
                unsafe { SendMessageW(hwnd, WM_COMMAND, *command as usize, 0) };
                assert!(
                    MenuEvent::receiver().try_recv().is_err(),
                    "前のメニューの ID {command} が配送された"
                );
            }
            for (command, id) in ids.iter().zip(&expected) {
                // Muda 0.20 に戻ったとき（ID が 16 ビットを越える）の回帰を捕まえる。
                assert!(u16::try_from(*command).is_ok());
                // SAFETY: 同じスレッドのウィンドウへ送るので、Muda のサブクラスがその場で処理する。
                unsafe { SendMessageW(hwnd, WM_COMMAND, *command as usize, 0) };
                let event = MenuEvent::receiver()
                    .try_recv()
                    .expect("選択が配送されない");
                assert_eq!(event.id.as_ref(), id.as_str(), "ID {command} の配送先");
            }
            previous_ids = ids;
            active = Some(menu);
        }
        assert!(wrapped >= 2, "ID が一巡していない（{wrapped} 回）");

        drop(active);
        // SAFETY: このスレッドで作ったウィンドウを破棄する。
        unsafe { DestroyWindow(hwnd) };
    }
}
