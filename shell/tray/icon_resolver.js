// SPDX-License-Identifier: GPL-3.0-or-later
// Icon theme lookup cache, FNV-1a pixmap hashing, and St.ImageContent icon resolver.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import { argb32_to_rgba, select_best_pixmap } from '../../core/tray/dbus_specs.js';
import { has_pixmaps, resolve_pixmaps } from '../../core/tray/sni_properties.js';
import { compute_effect_params } from '../../core/ui/icon_style.js';

const ICON_EXTS = Object.freeze(['', '.svg', '.png', '.xpm']);
const ICON_SUBDIRS = Object.freeze([
    '', 'hicolor/scalable/apps', 'hicolor/symbolic/apps', 'hicolor/scalable/status',
    'hicolor/symbolic/status', 'hicolor/48x48/apps', 'hicolor/32x32/apps',
    'hicolor/24x24/apps', 'hicolor/16x16/apps', 'hicolor/48x48/status',
    'hicolor/32x32/status', 'hicolor/24x24/status', 'hicolor/16x16/status',
]);
const MAX_PATH_CACHE = 128;
const PATH_CACHE = new Map();
const PROXY_ICON_REV = new WeakMap();
let ICON_THEME = null;
let ICON_THEME_GEN = 0;

export function clear_icon_path_cache() {
    PATH_CACHE.clear();
    ICON_THEME = null;
    ICON_THEME_GEN += 1;
}

function has_themed_icon(name, force_rescan = false) {
    if (!ICON_THEME) ICON_THEME = new St.IconTheme();
    if (force_rescan) ICON_THEME.rescan_if_needed();
    if (ICON_THEME.has_icon(name)) return true;
    if (!force_rescan && ICON_THEME.rescan_if_needed()) return ICON_THEME.has_icon(name);
    return false;
}

function find_theme_file(theme_path, icon_name, icon_rev = 0) {
    if (!icon_name) return null;
    if (icon_name.startsWith('/')) {
        return GLib.file_test(icon_name, GLib.FileTest.IS_REGULAR)
            ? Gio.File.new_for_path(icon_name)
            : null;
    }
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
    for (let i = 0; i < blen; i += step) {
        hash = Math.imul(hash ^ b[i], 16777619) >>> 0;
    }
    return hash;
}

function build_pixmap_content(best) {
    const rgba = argb32_to_rgba(best.bytes, best.width * best.height);
    const content = St.ImageContent.new_with_preferred_size(best.width, best.height);
    const gbytes = GLib.Bytes.new(rgba);
    const cogl_ctx = global.stage.context.get_backend().get_cogl_context();
    content.set_bytes(
        cogl_ctx, gbytes, Cogl.PixelFormat.RGBA_8888_PRE, best.width, best.height, best.width * 4,
    );
    return content;
}

export function resolve_proxy_icon(proxy, size, scale, is_attn, prev_key) {
    const wanted = is_attn && proxy.attention_icon_name
        ? proxy.attention_icon_name
        : proxy.icon_name;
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
            const gicon = theme_file
                ? new Gio.FileIcon({ file: theme_file })
                : new Gio.ThemedIcon({ name: wanted });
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
            console.warn('[shoal] Pixmap icon render failed:', err);
        }
    }

    if (prev_key === 'fallback') return null;
    return { key: 'fallback', icon_name: 'application-x-executable-symbolic' };
}

export function sync_icon_effect(actor, current_fx, name, active, make_fx, apply_fx) {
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
    const fx = compute_effect_params(
        settings.icon_saturation(), settings.icon_brightness(), settings.icon_contrast(),
    );
    fx_state.desat = sync_icon_effect(
        actor, fx_state.desat, 'shoal-desaturate', fx.has_desaturate,
        () => new Clutter.DesaturateEffect({ factor: fx.desaturate }), (e) => e.set_factor(fx.desaturate),
    );
    fx_state.bc = sync_icon_effect(
        actor, fx_state.bc, 'shoal-bc', fx.has_brightness_contrast,
        () => new Clutter.BrightnessContrastEffect(),
        (e) => {
            e.set_brightness(fx.brightness);
            e.set_contrast(fx.contrast);
        },
    );
}
