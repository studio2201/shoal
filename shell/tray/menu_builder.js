// SPDX-License-Identifier: GPL-3.0-or-later
// Bounded GNOME Shell PopupMenu tree builder and shared Shoal menu item helpers.

import Gio from 'gi://Gio';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { strip_mnemonic_underscores, unpack_variant } from '../../core/tray/dbus_specs.js';

const MAX_MENU_ITEMS = 96;
const MAX_MENU_DEPTH = 3;

export function disconnect_signal(obj, sig_id) {
    if (!obj || !sig_id) return;
    try {
        obj.disconnect(sig_id);
    } catch (err) {
        console.debug('[shoal] Signal disconnect failed:', err);
    }
}

export function append_loading_menu_item(popup_menu) {
    popup_menu.addMenuItem(new PopupMenu.PopupMenuItem('Loading…', { reactive: false }));
}

export function append_prefs_menu_item(popup_menu, extension, add_separator = false) {
    if (add_separator) {
        popup_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }
    const prefs_item = new PopupMenu.PopupMenuItem('Shoal Settings & About…');
    prefs_item.connect('activate', () => {
        try {
            extension?.openPreferences();
        } catch (err) {
            console.warn('[shoal] Failed to open preferences:', err);
        }
    });
    popup_menu.addMenuItem(prefs_item);
}

export function append_drawer_menu_item(popup_menu, settings, drawer_key, add_separator = false) {
    if (!popup_menu || !settings || !drawer_key) return false;
    if (add_separator) {
        popup_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }
    const is_hidden = settings.is_app_hidden(drawer_key);
    const label = is_hidden ? 'Show on Top Bar' : 'Hide in Tray Drawer';
    const item = new PopupMenu.PopupMenuItem(label);
    item.connect('activate', () => {
        settings.set_app_hidden(drawer_key, !settings.is_app_hidden(drawer_key));
    });
    popup_menu.addMenuItem(item);
    return true;
}

export function append_shoal_menu_items(popup_menu, extension, settings, drawer_key, has_items = false) {
    let sep = Boolean(has_items);
    if (drawer_key && append_drawer_menu_item(popup_menu, settings, drawer_key, sep)) {
        sep = false;
    }
    if (settings?.show_settings_in_menu()) {
        append_prefs_menu_item(popup_menu, extension, sep);
    }
}

export function populate_syncthing_menu(menu, summary, config, handlers) {
    if (!menu) return;
    menu.removeAll();
    const add = (target, label, cb, reactive = true) => {
        const item = new PopupMenu.PopupMenuItem(label, { reactive });
        if (cb) item.connect('activate', cb);
        target.addMenuItem(item);
        return item;
    };
    add(menu, summary.title, null, false);
    const sub = new PopupMenu.PopupSubMenuMenuItem('Synced Folders');
    const folders = config?.folders ?? [];
    if (folders.length === 0) add(sub.menu, 'No folders configured', null, false);
    for (const f of folders) {
        add(sub.menu, f.label || f.id || f.path, () => handlers.on_open_folder?.(f.path));
    }
    menu.addMenuItem(sub);
    const ui = add(menu, 'Open Syncthing Web UI', config?.base_url ? () => handlers.on_open_ui?.() : null);
    if (!config?.base_url) ui.setSensitive(false);
    if (summary.state !== 'offline') {
        add(menu, 'Rescan All Folders', () => handlers.on_rescan?.());
        add(menu, handlers.paused ? 'Resume Syncing' : 'Pause Syncing', () => handlers.on_toggle_pause?.());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add(menu, 'Restart Syncthing', () => handlers.on_systemd?.('RestartUnit'));
        add(menu, 'Stop Syncthing', () => handlers.on_systemd?.('StopUnit'));
    } else {
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add(menu, 'Start Syncthing', () => handlers.on_systemd?.('StartUnit'));
    }
    append_shoal_menu_items(menu, handlers.extension, handlers.settings, handlers.drawer_key, true);
}

export function launch_uri_async(uri, cancel) {
    const clean = typeof uri === 'string' ? uri.trim() : '';
    if (!/^(https?|file):\/\/[^\s]+$/i.test(clean) || !cancel || cancel.is_cancelled()) return;
    Gio.AppInfo.launch_default_for_uri_async(clean, null, cancel, (_s, res) => {
        if (cancel.is_cancelled()) return;
        try {
            Gio.AppInfo.launch_default_for_uri_finish(res);
        } catch (err) {
            console.debug('[shoal] Failed to launch URI:', err);
        }
    });
}

function append_submenu_node(target_menu, info, sub_nodes, count, depth, handlers) {
    const sub_item = new PopupMenu.PopupSubMenuMenuItem(info.label || 'Submenu');
    sub_item.setSensitive(info.enabled);
    sub_item.menu._shoal_alive = true;
    sub_item.menu.connect('destroy', () => {
        sub_item.menu._shoal_alive = false;
    });
    sub_item.menu.connect('open-state-changed', (_m, is_open) => {
        handlers?.on_submenu_state?.(info.item_id, sub_item.menu, is_open, depth);
    });
    let next_count = count + 1;
    if (sub_nodes.length === 0) {
        sub_item.menu.addMenuItem(new PopupMenu.PopupMenuItem('Loading…', { reactive: false }));
    } else {
        next_count = populate_menu_children(sub_item.menu, sub_nodes, next_count, depth + 1, handlers);
    }
    target_menu.addMenuItem(sub_item);
    return next_count;
}

function append_leaf_node(target_menu, item_id, label, props, count, on_activate) {
    const icon_name = unpack_variant(props['icon-name'], '');
    if (!label && !icon_name) return count;

    const enabled = unpack_variant(props.enabled, true) !== false;
    const toggle_type = unpack_variant(props['toggle-type'], '');
    const toggle_state = unpack_variant(props['toggle-state'], 0);

    const menu_item = new PopupMenu.PopupMenuItem(label);
    menu_item.setSensitive(enabled);
    if (toggle_type === 'checkmark') {
        menu_item.setOrnament(toggle_state === 1 ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
    } else if (toggle_type === 'radio') {
        menu_item.setOrnament(toggle_state === 1 ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
    }
    if (icon_name) {
        const icon = new St.Icon({ icon_name, style_class: 'popup-menu-icon' });
        menu_item.insert_child_at_index(icon, 1);
    }
    menu_item.connect('activate', () => on_activate?.(item_id));
    target_menu.addMenuItem(menu_item);
    return count + 1;
}

function append_menu_node(target_menu, node_variant, count, depth, handlers) {
    if (count >= MAX_MENU_ITEMS || depth > MAX_MENU_DEPTH) return count;
    const [id_v, props_v, children_v] = node_variant.unpack();
    const item_id = id_v.deep_unpack();
    const props = props_v.unpack();

    if (unpack_variant(props.visible, true) === false) return count;
    if (unpack_variant(props.type, 'standard') === 'separator') {
        target_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        return count + 1;
    }

    const label = strip_mnemonic_underscores(unpack_variant(props.label, ''));
    const enabled = unpack_variant(props.enabled, true) !== false;
    const children_display = unpack_variant(props['children-display'], '');
    const sub_nodes = children_v.unpack();

    if ((children_display === 'submenu' || sub_nodes.length > 0) && depth < MAX_MENU_DEPTH) {
        return append_submenu_node(
            target_menu, { item_id, label, enabled }, sub_nodes, count, depth, handlers,
        );
    }
    return append_leaf_node(target_menu, item_id, label, props, count, handlers?.on_activate);
}

export function populate_menu_children(target_menu, children_variants, start_count, depth, handlers) {
    let count = start_count;
    for (const child_v of children_variants) {
        if (count >= MAX_MENU_ITEMS) break;
        count = append_menu_node(target_menu, child_v.unpack(), count, depth, handlers);
    }
    return count;
}

export function close_submenu_descendants(open_submenus, menu, detach_self = false) {
    if (detach_self && menu._parent && open_submenus.get(menu._parent) === menu) {
        open_submenus.delete(menu._parent);
    }
    let owner = menu;
    let cur = open_submenus.get(owner);
    while (cur && cur !== owner) {
        open_submenus.delete(owner);
        const next = open_submenus.get(cur);
        if (cur.isOpen) cur.close({ animate: false });
        owner = cur;
        cur = next;
    }
}

export function close_all_submenus(open_submenus) {
    for (const sub of Array.from(open_submenus.values())) {
        if (sub.isOpen) sub.close({ animate: false });
    }
    open_submenus.clear();
}

export function track_open_submenu(open_submenus, tracked, submenu) {
    if (tracked.has(submenu)) return;
    tracked.add(submenu);
    const sid = submenu.connect('open-state-changed', (_m, open) => {
        if (!open) close_submenu_descendants(open_submenus, submenu, true);
    });
    const did = submenu.connect('destroy', () => {
        close_submenu_descendants(open_submenus, submenu, true);
        submenu.disconnect(sid);
        submenu.disconnect(did);
    });
}
