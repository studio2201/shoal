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

function variant_has_items(v, arr) {
    if (Array.isArray(arr) && arr.length > 0) return true;
    if (!v) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v.get_type_string === 'function') {
        const inner = v.get_type_string() === 'v' ? v.get_variant() : v;
        return typeof inner.n_children === 'function' && inner.n_children() > 0;
    }
    return false;
}

export function has_pixmaps(state, is_attn = false) {
    if (is_attn && variant_has_items(state._attention_icon_pixmap_v, state.attention_icon_pixmap)) return true;
    return variant_has_items(state._icon_pixmap_v, state.icon_pixmap);
}

export function resolve_pixmaps(state, is_attn = false) {
    if (is_attn) {
        if (state.attention_icon_pixmap.length === 0 && state._attention_icon_pixmap_v) {
            state.attention_icon_pixmap = unpack_pixmaps({ p: state._attention_icon_pixmap_v }, 'p');
            state._attention_icon_pixmap_v = null;
        }
        if (state.attention_icon_pixmap.length > 0) return state.attention_icon_pixmap;
    }
    if (state.icon_pixmap.length === 0 && state._icon_pixmap_v) {
        state.icon_pixmap = unpack_pixmaps({ p: state._icon_pixmap_v }, 'p');
        state._icon_pixmap_v = null;
    }
    return state.icon_pixmap;
}

export function create_initial_item_state() {
    return {
        id: '',
        title: '',
        status: 'Active',
        icon_name: '',
        attention_icon_name: '',
        icon_theme_path: '',
        label: '',
        menu_path: '',
        item_is_menu: false,
        icon_pixmap: [],
        attention_icon_pixmap: [],
        _icon_pixmap_v: null,
        _attention_icon_pixmap_v: null,
        tooltip_title: '',
        tooltip_body: '',
    };
}

export function apply_sni_properties(target, props, bus_name = '', partial = false) {
    const dict = props && typeof props === 'object' ? props : {};
    if (!partial || 'Id' in dict) target.id = unpack_str(dict, 'Id', '') || target.id || bus_name;
    if ('Title' in dict) target.title = unpack_str(dict, 'Title', '') || target.id;
    else if (!partial) target.title = target.title || target.id;
    if (!partial || 'Status' in dict) target.status = unpack_str(dict, 'Status', '') || 'Active';
    if (!partial || 'IconName' in dict) target.icon_name = unpack_str(dict, 'IconName', '');
    if (!partial || 'AttentionIconName' in dict) {
        target.attention_icon_name = unpack_str(dict, 'AttentionIconName', '');
    }
    if (!partial || 'IconThemePath' in dict) target.icon_theme_path = unpack_str(dict, 'IconThemePath', '');
    if ('XAyatanaLabel' in dict) target.label = unpack_str(dict, 'XAyatanaLabel', '');
    if (!partial || 'Menu' in dict) target.menu_path = unpack_str(dict, 'Menu', '');
    if (!partial || 'ItemIsMenu' in dict) target.item_is_menu = unpack_bool(dict, 'ItemIsMenu', false);
    if (!partial || 'IconPixmap' in dict) {
        target._icon_pixmap_v = dict.IconPixmap ?? null;
        target.icon_pixmap = [];
    }
    if (!partial || 'AttentionIconPixmap' in dict) {
        target._attention_icon_pixmap_v = dict.AttentionIconPixmap ?? null;
        target.attention_icon_pixmap = [];
    }
    if ('ToolTip' in dict) {
        const tt = unpack_variant(dict.ToolTip);
        target.tooltip_title = Array.isArray(tt) && tt.length >= 3 && typeof tt[2] === 'string'
            ? tt[2]
            : '';
        target.tooltip_body = Array.isArray(tt) && tt.length >= 4 && typeof tt[3] === 'string'
            ? tt[3]
            : '';
    }
    return target;
}
