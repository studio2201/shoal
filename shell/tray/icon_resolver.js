// SPDX-License-Identifier: GPL-3.0-or-later
// Icon theme lookup cache, FNV-1a pixmap hashing, and St.ImageContent icon resolver.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import { argb32_to_rgba, select_best_pixmap } from '../../core/tray/dbus_specs.js';
import { has_pixmaps, resolve_pixmaps } from '../../core/tray/sni_properties.js';
import {
    build_icon_inline_style, compute_effect_params, compute_effective_icon_size, compute_icon_opacity,
} from '../../core/ui/icon_style.js';

const ICON_EXTS = Object.freeze(['', '.svg', '.png', '.xpm']);
const ICON_SUBDIRS = Object.freeze(['', 'hicolor/scalable/apps', 'hicolor/symbolic/apps',
    'hicolor/scalable/status', 'hicolor/symbolic/status', 'hicolor/48x48/apps', 'hicolor/32x32/apps',
    'hicolor/24x24/apps', 'hicolor/16x16/apps', 'hicolor/48x48/status', 'hicolor/32x32/status',
    'hicolor/24x24/status', 'hicolor/16x16/status']);
const MAX_PATH_CACHE = 128;
const MAX_ICON_FILE_BYTES = 8 * 1024 * 1024; // cap for untrusted SNI absolute icon paths
const PATH_CACHE = new Map();
const PROXY_ICON_REV = new WeakMap();
let ICON_THEME = null; let ICON_THEME_GEN = 0;

export function clear_icon_path_cache() {
    PATH_CACHE.clear();
    ICON_THEME = null;
    ICON_THEME_GEN += 1;
}

function has_themed_icon(name, force_rescan = false) {
    if (!ICON_THEME) ICON_THEME = new St.IconTheme();
    if (force_rescan) ICON_THEME.rescan_if_needed(); // only rescan on icon-revision change
    return ICON_THEME.has_icon(name);
}

function load_capped_file_icon(path) {
    const file = GLib.file_test(path, GLib.FileTest.IS_REGULAR) ? Gio.File.new_for_path(path) : null;
    try {
        const info = file?.query_info('standard::size', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (info && Number(info.get_size()) <= MAX_ICON_FILE_BYTES) return file;
    } catch (_e) { /* unreadable */ }
    return null;
}

function find_theme_file(theme_path, icon_name, icon_rev = 0) {
    if (!icon_name) return null;
    if (icon_name.startsWith('/')) return load_capped_file_icon(icon_name);
    if (!theme_path) return null;
    const cache_key = `${theme_path}\0${icon_name}`;
    if (PATH_CACHE.has(cache_key)) {
        const cached = PATH_CACHE.get(cache_key);
        if (typeof cached === 'number') {
            if (cached === icon_rev) return null;
            PATH_CACHE.delete(cache_key);
        } else {
            const cached_path = cached?.get_path();
            if (cached_path && GLib.file_test(cached_path, GLib.FileTest.IS_REGULAR)) return cached;
            PATH_CACHE.delete(cache_key);
        }
    }

    let found = null;
    outer: for (const sub of ICON_SUBDIRS) {
        for (const ext of ICON_EXTS) {
            const parts = sub ? [theme_path, sub, `${icon_name}${ext}`] : [theme_path, `${icon_name}${ext}`];
            const full = GLib.build_filenamev(parts);
            if (GLib.file_test(full, GLib.FileTest.IS_REGULAR)) {
                found = Gio.File.new_for_path(full);
                break outer;
            }
        }
    }
    if (PATH_CACHE.size >= MAX_PATH_CACHE) PATH_CACHE.clear();
    PATH_CACHE.set(cache_key, found ?? icon_rev);
    return found;
}

function hash_pixmap_bytes(b) {
    let hash = 2166136261;
    const blen = b.length ?? b.byteLength ?? 0;
    const step = Math.max(1, blen >> 8);
    for (let i = 0; i < blen; i += step) hash = Math.imul(hash ^ b[i], 16777619) >>> 0;
    return hash;
}
function build_pixmap_content(best) {
    const rgba = argb32_to_rgba(best.bytes, best.width * best.height);
    const content = St.ImageContent.new_with_preferred_size(best.width, best.height);
    const cogl_ctx = global.stage.context.get_backend().get_cogl_context();
    content.set_bytes(cogl_ctx, GLib.Bytes.new(rgba), Cogl.PixelFormat.RGBA_8888_PRE, best.width, best.height, best.width * 4);
    return content;
}
export function resolve_proxy_icon(proxy, size, scale, is_attn, prev_key) {
    const wanted = is_attn && proxy.attention_icon_name ? proxy.attention_icon_name : proxy.icon_name;
    const icon_rev = proxy._icon_rev ?? 0;
    const prev_state = PROXY_ICON_REV.get(proxy);
    const rev_changed = prev_state?.rev !== icon_rev || prev_state?.gen !== ICON_THEME_GEN;
    if (rev_changed) PROXY_ICON_REV.set(proxy, { rev: icon_rev, gen: ICON_THEME_GEN });

    if (wanted) {
        const has_path = Boolean(proxy.icon_theme_path) || wanted.startsWith('/');
        const dir_rev = has_path ? icon_rev : 0;
        const base = `named:${ICON_THEME_GEN}:${proxy.icon_theme_path}:${wanted}`;
        if (prev_key === `${base}:1:${icon_rev}` || prev_key === `${base}:0:${dir_rev}`) {
            return null;
        }
        const theme_file = find_theme_file(proxy.icon_theme_path, wanted, icon_rev);
        if (theme_file || !has_pixmaps(proxy, is_attn) || has_themed_icon(wanted, rev_changed)) {
            const rev = theme_file || has_path ? icon_rev : 0;
            const key = `${base}:${theme_file ? 1 : 0}:${rev}`;
            if (prev_key === key) return null;
            const gicon = theme_file ? new Gio.FileIcon({ file: theme_file }) : new Gio.ThemedIcon({ name: wanted });
            return { key, gicon };
        }
    }
    const pixmaps = resolve_pixmaps(proxy, is_attn);
    const best = select_best_pixmap(pixmaps, size * scale);
    if (best) {
        try {
            const hash = hash_pixmap_bytes(best.bytes);
            const px_key = `px:${is_attn ? 1 : 0}:${best.width}x${best.height}:${hash}`;
            if (prev_key === px_key) return null;
            return { key: px_key, gicon: build_pixmap_content(best) };
        } catch (err) {
            console.warn('[tray] Pixmap icon render failed:', err);
        }
    }

    if (prev_key === 'fallback') return null;
    return { key: 'fallback', icon_name: 'application-x-executable-symbolic' };
}
function sync_icon_effect(actor, current_fx, name, active, make_fx, apply_fx) {
    if (active) {
        const fx = current_fx || make_fx();
        if (!current_fx) actor.add_effect_with_name(name, fx);
        apply_fx(fx);
        return fx;
    }
    if (current_fx) actor.remove_effect_by_name(name);
    return null;
}

export function apply_icon_effects(actor, fx_state, settings) {
    const fx = compute_effect_params(settings.icon_saturation(), settings.icon_brightness(), settings.icon_contrast());
    fx_state.desat = sync_icon_effect(actor, fx_state.desat, 'tray-desaturate', fx.has_desaturate,
        () => new Clutter.DesaturateEffect({ factor: fx.desaturate }), (e) => e.set_factor(fx.desaturate));
    fx_state.bc = sync_icon_effect(actor, fx_state.bc, 'tray-bc', fx.has_brightness_contrast,
        () => new Clutter.BrightnessContrastEffect(),
        (e) => [e.set_brightness(fx.brightness), e.set_contrast(fx.contrast)]);
}
export function create_indicator_stack(fallback_icon_name = 'application-x-executable-symbolic', gicon = null) {
    const box = new St.BoxLayout({ style_class: 'panel-status-menu-box tray-indicator-box' });
    const stack = new St.Widget({ layout_manager: new Clutter.BinLayout() });
    const icon = new St.Icon({
        gicon, fallback_icon_name, style_class: 'system-status-icon tray-indicator-icon',
        x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
    });
    const attn_dot = new St.Widget({
        style_class: 'tray-attention-dot', visible: false, x_expand: true, y_expand: true,
        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
    });
    stack.add_child(icon);
    stack.add_child(attn_dot);
    box.add_child(stack);
    return { box, icon, attn_dot };
}
export function apply_indicator_visuals(btn, icon, attn_dot, fx_state, settings, is_attn) {
    if (!btn || !icon || !settings) return;
    if (settings.compact_mode()) btn.add_style_class_name('tray-indicator-compact');
    else btn.remove_style_class_name('tray-indicator-compact');
    if (is_attn) btn.add_style_class_name('tray-indicator-attention');
    else btn.remove_style_class_name('tray-indicator-attention');
    const raw_sz = settings.icon_size();
    icon.icon_size = raw_sz > 0 ? compute_effective_icon_size(raw_sz) : -1;
    const attn_color = is_attn ? settings.attention_color_rgba() : '';
    icon.style = build_icon_inline_style(raw_sz, is_attn, attn_color);
    icon.opacity = compute_icon_opacity(settings.icon_opacity());
    const show_badge = Boolean(is_attn && settings.show_attention_badge());
    attn_dot.visible = show_badge;
    attn_dot.style = show_badge ? `background-color: ${attn_color};` : '';
    apply_icon_effects(icon, fx_state, settings);
}
export function set_drawer_actor_visible(actor, should_show) {
    if (!actor || actor._destroyed) return;
    const bin = actor.container ?? actor;
    bin.remove_all_transitions();
    actor.remove_all_transitions();
    Object.assign(bin, { clip_to_allocation: false, width: -1 });
    Object.assign(actor, { visible: Boolean(should_show), opacity: 255, translation_x: 0 });
}
function collect_drawer_entries(items) {
    const entries = [];
    for (const [actor, show] of items || []) {
        if (!actor || actor._destroyed) continue;
        const bin = actor.container ?? actor;
        const resting = bin.width < 0 && !bin.clip_to_allocation && actor.opacity === 255 && actor.translation_x === 0;
        if (resting && Boolean(actor.visible) === Boolean(show)) continue;
        const cur_w = bin.width >= 0 ? bin.width : (actor.visible ? null : 0);
        bin.remove_all_transitions();
        actor.remove_all_transitions();
        Object.assign(bin, { width: -1 });
        actor.visible = true;
        const nat_w = Math.max(16, Math.round(bin.get_preferred_width(-1)[1]));
        const [start_w, end_w] = [cur_w ?? nat_w, show ? nat_w : 0];
        if (start_w === end_w) set_drawer_actor_visible(actor, show);
        else {
            Object.assign(bin, { clip_to_allocation: true, width: start_w });
            actor.visible = start_w >= 8;
            entries.push({ actor, bin, start_w, end_w, nat_w, show });
        }
    }
    return entries;
}
export function run_drawer_timeline(host_actor, items, expand_right, expanding, on_frame, on_done) {
    if (!host_actor?.mapped) {
        for (const [actor, show] of items || []) set_drawer_actor_visible(actor, show);
        on_done?.();
        return null;
    }
    const entries = collect_drawer_entries(items);
    if (entries.length === 0) return (on_done?.(), null);
    const tl = new Clutter.Timeline({
        actor: host_actor, duration: expanding ? 180 : 150,
        progress_mode: expanding ? Clutter.AnimationMode.EASE_OUT_CUBIC : Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
    });
    let [stopped, fid, did] = [false, 0, 0];
    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (fid) tl.disconnect(fid);
        if (did) tl.disconnect(did);
        fid = did = 0;
        tl.stop();
    };
    fid = tl.connect('new-frame', () => {
        const p = tl.get_progress();
        for (const e of entries) {
            if (e.actor._destroyed) continue;
            const w = Math.round(e.start_w + (e.end_w - e.start_w) * p);
            e.bin.width = w;
            Object.assign(e.actor, { visible: w >= 8, opacity: Math.round(255 * Math.min(1, w / e.nat_w)),
                translation_x: (expand_right ? -1 : 1) * (e.nat_w - w) });
        }
        on_frame?.();
    });
    did = tl.connect('completed', () => {
        if (stopped) return;
        stop();
        for (const e of entries) set_drawer_actor_visible(e.actor, e.show);
        on_done?.();
    });
    on_frame?.();
    tl.start();
    return { stop };
}
