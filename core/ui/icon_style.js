// SPDX-License-Identifier: GPL-3.0-or-later
// Pure panel geometry, icon sizing, opacity, and desaturation/brightness/contrast math.

import { format_rgba, parse_rgba } from '../../shell/ui/settings/color.js';

export const DEFAULT_PANEL_ICON_SIZE = 16;

export function resolve_panel_box_name(tray_pos) {
    if (tray_pos === 'left') return 'left';
    if (tray_pos === 'center') return 'center';
    return 'right';
}

export function compute_effective_icon_size(icon_size_setting) {
    const n = Math.round(Number(icon_size_setting) || 0);
    if (n <= 0) return DEFAULT_PANEL_ICON_SIZE;
    return Math.max(16, Math.min(48, n));
}

export function compute_scaled_icon_size(icon_size_setting, scale_factor = 1) {
    const scale = Number(scale_factor) > 0 ? Number(scale_factor) : 1;
    return compute_effective_icon_size(icon_size_setting) * scale;
}

export function compute_icon_opacity(opacity_setting) {
    const n = Math.round(Number(opacity_setting) || 255);
    return Math.max(64, Math.min(255, n));
}

export function compute_effect_params(saturation, brightness, contrast) {
    const sat = Number.isFinite(Number(saturation))
        ? Math.max(0.0, Math.min(1.0, Number(saturation)))
        : 0.0;
    const bri = Number.isFinite(Number(brightness))
        ? Math.max(-1.0, Math.min(1.0, Number(brightness)))
        : 0.0;
    const con = Number.isFinite(Number(contrast))
        ? Math.max(-1.0, Math.min(1.0, Number(contrast)))
        : 0.0;
    return {
        desaturate: sat,
        has_desaturate: sat > 0.005,
        brightness: bri,
        contrast: con,
        has_brightness_contrast: Math.abs(bri) > 0.005 || Math.abs(con) > 0.005,
    };
}

export function build_icon_inline_style(icon_size_setting, is_attention = false, attention_color_rgba = '') {
    const parts = [];
    const n = Math.round(Number(icon_size_setting) || 0);
    if (n > 0) parts.push(`icon-size: ${Math.max(16, Math.min(48, n))}px;`);
    if (is_attention && attention_color_rgba) {
        const color = attention_color_rgba.startsWith('rgba(')
            ? attention_color_rgba
            : format_rgba(parse_rgba(attention_color_rgba));
        parts.push(`color: ${color};`);
    }
    return parts.join(' ');
}

export function strip_html_tags(raw) {
    if (typeof raw !== 'string' || !raw) return '';
    const bounded = raw.slice(0, 4096);
    const with_breaks = bounded.replace(/<\s*br\s*\/?\s*>|<\/?\s*(?:p|div|li)\b[^>]*>/gi, '\n');
    const no_tags = with_breaks.replace(/<\/?[a-zA-Z!][^>]*>/g, '');
    const decoded = no_tags
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&amp;/gi, '&');
    return decoded
        .split('\n')
        .map((line) => line.replace(/[ \t\r]+/g, ' ').trim())
        .filter((line) => line.length > 0)
        .join('\n')
        .trim();
}

export function format_tooltip_content(info = {}) {
    const src = info && typeof info === 'object' ? info : {};
    const tt_title = strip_html_tags(src.tooltip_title || '');
    const tt_body = strip_html_tags(src.tooltip_body || '');
    const fallback = strip_html_tags(src.title || '') || String(src.id || '').trim();
    const title = tt_title || fallback;
    const body = tt_body && tt_body !== title ? tt_body : '';
    return { title, body, has_content: Boolean(title || body) };
}

export function clamp_tooltip_coords(anchor, tip_size, monitor, offset = 8, margin = 8) {
    const ax = Number(anchor?.x) || 0;
    const ay = Number(anchor?.y) || 0;
    const aw = Math.max(0, Number(anchor?.width) || 0);
    const ah = Math.max(0, Number(anchor?.height) || 0);
    const tw = Math.max(0, Number(tip_size?.width) || 0);
    const th = Math.max(0, Number(tip_size?.height) || 0);
    const mx = Number(monitor?.x) || 0;
    const my = Number(monitor?.y) || 0;
    const mw = Math.max(tw + margin * 2, Number(monitor?.width) || 1920);
    const mh = Math.max(th + margin * 2, Number(monitor?.height) || 1080);

    const min_x = mx + margin;
    const max_x = Math.max(min_x, mx + mw - tw - margin);
    const raw_x = Math.round(ax + (aw - tw) / 2);
    const x = Math.max(min_x, Math.min(max_x, raw_x));

    const min_y = my + margin;
    const max_y = Math.max(min_y, my + mh - th - margin);
    const below_y = Math.round(ay + ah + offset);
    const above_y = Math.round(ay - th - offset);
    const raw_y = below_y + th + margin > my + mh && above_y >= min_y ? above_y : below_y;
    const y = Math.max(min_y, Math.min(max_y, raw_y));
    return { x, y };
}

export function normalize_drawer_key(id, title = '', bus_name = '') {
    for (const candidate of [id, title, bus_name]) {
        const clean = String(candidate || '').trim().toLowerCase();
        if (clean) return clean;
    }
    return '';
}

export function is_drawer_key_hidden(drawer_key, hidden_apps) {
    const key = normalize_drawer_key(drawer_key);
    if (!key || !Array.isArray(hidden_apps) || hidden_apps.length === 0) return false;
    return hidden_apps.some((entry) => normalize_drawer_key(entry) === key);
}

export function compute_icon_visibility(status, drawer_key, hidden_apps, drawer_expanded) {
    if ((status || 'Active') === 'Passive') return false;
    if (!is_drawer_key_hidden(drawer_key, hidden_apps)) return true;
    return Boolean(drawer_expanded);
}

export function drawer_expands_right(tray_pos) {
    return resolve_panel_box_name(tray_pos) !== 'right';
}

export function compute_center_spacer_width(shoal_width, panel_width, clock_width, left_width) {
    const sw = Math.round(Number(shoal_width) || 0);
    const pw = Number(panel_width) || 0;
    const cw = Number(clock_width) || 0;
    const lw = Number(left_width) || 0;
    if (sw <= 0 || pw <= 0) return 0;
    const max_avail = Math.max(0, Math.floor((pw - cw) / 2 - lw - 8));
    return Math.max(0, Math.min(max_avail, sw));
}

export function compute_drawer_state(items, hidden_apps, expanded, show_badge = true, expand_right = false) {
    const hidden_set = new Set(
        (Array.isArray(hidden_apps) ? hidden_apps : []).map((k) => normalize_drawer_key(k)).filter(Boolean),
    );
    let hidden_count = 0;
    let has_attention = false;
    for (const item of items || []) {
        const status = item?.status || 'Active';
        if (status === 'Passive') continue;
        const key = normalize_drawer_key(item?.drawer_key ?? item?.id, item?.title, item?.bus_name);
        if (!key || !hidden_set.has(key)) continue;
        hidden_count += 1;
        if (status === 'NeedsAttention') has_attention = true;
    }
    const visible = hidden_count > 0;
    const is_expanded = Boolean(expanded) && visible;
    const collapsed_icon = expand_right ? 'pan-end-symbolic' : 'pan-start-symbolic';
    const expanded_icon = expand_right ? 'pan-start-symbolic' : 'pan-end-symbolic';
    return {
        visible,
        expanded: is_expanded,
        hidden_count,
        has_attention,
        expand_right: Boolean(expand_right),
        show_badge: Boolean(show_badge) && visible && !is_expanded && has_attention,
        icon_name: is_expanded ? expanded_icon : collapsed_icon,
    };
}
