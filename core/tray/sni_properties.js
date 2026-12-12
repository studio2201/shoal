// SPDX-License-Identifier: GPL-3.0-or-later
// Pure StatusNotifierItem interface descriptors, signal names, and property unpackers.

import { unpack_variant } from './dbus_specs.js';

export const SNI_IFACES = Object.freeze([
    'org.kde.StatusNotifierItem',
    'org.ayatana.StatusNotifierItem',
    'org.freedesktop.StatusNotifierItem',
]);

export const SNI_SIGNAL_NAMES = Object.freeze([
    'NewIcon',
    'NewAttentionIcon',
    'NewOverlayIcon',
    'NewTitle',
    'NewToolTip',
    'NewStatus',
    'NewMenu',
    'NewIconThemePath',
    'XAyatanaNewLabel',
]);

export function unpack_str(dict, key, fallback = '') {
    const s = unpack_variant(dict[key]);
    return typeof s === 'string' ? s : fallback;
}

export function unpack_bool(dict, key, fallback = false) {
    const b = unpack_variant(dict[key]);
    return b === null ? fallback : Boolean(b);
}

export function unpack_pixmaps(dict, key) {
    const arr = unpack_variant(dict[key]);
    return Array.isArray(arr) ? arr : [];
}

export function create_initial_item_state() {
    return {
        id: '',
        title: '',
        status: 'Active',
        category: 'ApplicationStatus',
        icon_name: '',
        attention_icon_name: '',
        overlay_icon_name: '',
        icon_theme_path: '',
        label: '',
        menu_path: '',
        item_is_menu: false,
        icon_pixmap: [],
        attention_icon_pixmap: [],
        tooltip_title: '',
    };
}

export function apply_sni_properties(target, props, bus_name = '') {
    const dict = props && typeof props === 'object' ? props : {};
    target.id = unpack_str(dict, 'Id', '') || target.id || bus_name;
    target.title = 'Title' in dict
        ? (unpack_str(dict, 'Title', '') || target.id)
        : (target.title || target.id);
    target.status = unpack_str(dict, 'Status', '') || 'Active';
    target.category = unpack_str(dict, 'Category', '') || 'ApplicationStatus';
    target.icon_name = unpack_str(dict, 'IconName', '');
    target.attention_icon_name = unpack_str(dict, 'AttentionIconName', '');
    target.overlay_icon_name = unpack_str(dict, 'OverlayIconName', '');
    target.icon_theme_path = unpack_str(dict, 'IconThemePath', '');
    if ('XAyatanaLabel' in dict) {
        target.label = unpack_str(dict, 'XAyatanaLabel', '');
    }
    target.menu_path = unpack_str(dict, 'Menu', '');
    target.item_is_menu = unpack_bool(dict, 'ItemIsMenu', false);
    target.icon_pixmap = unpack_pixmaps(dict, 'IconPixmap');
    target.attention_icon_pixmap = unpack_pixmaps(dict, 'AttentionIconPixmap');
    if ('ToolTip' in dict) {
        const tt = unpack_variant(dict.ToolTip);
        target.tooltip_title = Array.isArray(tt) && tt.length >= 3 && typeof tt[2] === 'string'
            ? tt[2]
            : '';
    }
    return target;
}
