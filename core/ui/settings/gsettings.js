// SPDX-License-Identifier: GPL-3.0-or-later
// Typed wrapper (ExtensionSettings) around Tray GSettings schema keys and defaults.

import { normalize_unit_name } from '../../tray/service_parsers.js';
import { normalize_openclaw_url } from '../../tray/syncthing_client.js';
import { format_rgba, parse_rgba } from '../../../shell/ui/settings/color.js';

export const TRAY_POSITIONS = Object.freeze(['right', 'center', 'left']);
export const MIDDLE_CLICK_ACTIONS = Object.freeze(['secondary-activate', 'open-menu', 'none']);
export const DEFAULT_WATCHED_UNITS = Object.freeze([
    'sshd.service', 'syncthing.service', 'tailscaled.service',
]);
export const DEFAULT_OPENCLAW_GATEWAY = 'http://127.0.0.1:18789/';
export const DEFAULT_OPENCLAW_UNIT = 'openclaw-gateway.service';
const DEFAULT_ATTENTION_COLOR = 'rgb(255,0,0)';

const BOOL_KEYS = Object.freeze([
    'compact-mode',
    'legacy-tray-enabled',
    'scroll-enabled',
    'show-settings-in-menu',
    'show-tooltips',
    'show-attention-badge',
    'show-syncthing-indicator',
    'show-sysupdate-indicator',
    'show-tailscale-indicator',
    'show-podman-indicator',
    'show-systemd-indicator',
    'show-caffeine-indicator',
    'show-openclaw-indicator',
    'show-tile-in-tray',
]);

const UINT_BOUNDS = Object.freeze({
    'tray-order': [0, 10, 1],
    'icon-size': [0, 48, 0],
    'icon-opacity': [64, 255, 255],
});

const DOUBLE_BOUNDS = Object.freeze({
    'icon-saturation': [0.0, 1.0, 0.0],
    'icon-brightness': [-1.0, 1.0, 0.0],
    'icon-contrast': [-1.0, 1.0, 0.0],
});

const ENUM_SPEC = Object.freeze({
    'tray-pos': [TRAY_POSITIONS, 'right'],
    'middle-click-action': [MIDDLE_CLICK_ACTIONS, 'secondary-activate'],
});
const STR_SPEC = Object.freeze({
    'openclaw-gateway-url': (v) => normalize_openclaw_url(v, DEFAULT_OPENCLAW_GATEWAY, true),
    'openclaw-dashboard-url': (v) => normalize_openclaw_url(v, '', true),
    'openclaw-service-unit': (v) => normalize_unit_name(v) || DEFAULT_OPENCLAW_UNIT,
});

export class ExtensionSettings {
    constructor(ext_settings) {
        this.ext = ext_settings;
        this._cache = new Map();
        this._changed_id = this.ext.connect('changed', (_gs, key) => {
            if (key) this._cache.delete(key);
            else this._cache.clear();
        });
        this._bind_bools(); this._bind_uints(); this._bind_doubles(); this._bind_enums(); this._bind_strings();
    }

    _bind_bools() {
        for (const key of BOOL_KEYS) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => {
                if (!this._cache.has(key)) this._cache.set(key, this.ext.get_boolean(key));
                return this._cache.get(key);
            };
            this[`set_${prop}`] = (v) => {
                const next = Boolean(v);
                if (this[prop]() !== next) this.ext.set_boolean(key, next);
            };
        }
    }

    _bind_uints() {
        for (const [key, [min, max, def]] of Object.entries(UINT_BOUNDS)) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => {
                if (!this._cache.has(key)) {
                    const raw = this.ext.get_uint(key);
                    const val = key === 'icon-size' && raw > 0 && raw < 16
                        ? 16
                        : Math.max(min, Math.min(max, raw));
                    this._cache.set(key, val);
                }
                return this._cache.get(key);
            };
            this[`set_${prop}`] = (v) => {
                const num = Number(v);
                let n = Math.round(Number.isFinite(num) ? num : def);
                if (key === 'icon-size' && n > 0 && n < 16) n = 16;
                const clamped = Math.max(min, Math.min(max, n));
                if (this.ext.get_uint(key) !== clamped) this.ext.set_uint(key, clamped);
            };
        }
    }

    _bind_doubles() {
        for (const [key, [min, max, def]] of Object.entries(DOUBLE_BOUNDS)) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => {
                if (!this._cache.has(key)) {
                    const raw = this.ext.get_double(key);
                    this._cache.set(key, Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : def)));
                }
                return this._cache.get(key);
            };
            this[`set_${prop}`] = (v) => {
                const num = Number(v);
                const clamped = Math.max(min, Math.min(max, Number.isFinite(num) ? num : def));
                const rounded = Math.round(clamped * 100) / 100;
                if (this.ext.get_double(key) !== rounded) this.ext.set_double(key, rounded);
            };
        }
    }

    _bind_enums() {
        for (const [key, [allowed, def]] of Object.entries(ENUM_SPEC)) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => {
                if (!this._cache.has(key)) {
                    const raw = this.ext.get_string(key);
                    this._cache.set(key, allowed.includes(raw) ? raw : def);
                }
                return this._cache.get(key);
            };
            this[`set_${prop}`] = (v) => {
                const valid = allowed.includes(v) ? v : def;
                if (this.ext.get_string(key) !== valid) this.ext.set_string(key, valid);
            };
        }
    }

    attention_color_rgba() {
        if (!this._cache.has('attention-color-rgba')) {
            const raw = this.ext.get_string('attention-color-rgba');
            this._cache.set('attention-color-rgba', format_rgba(parse_rgba(raw || DEFAULT_ATTENTION_COLOR)));
        }
        return this._cache.get('attention-color-rgba');
    }

    set_attention_color_rgba(v) {
        const next = format_rgba(parse_rgba(v || DEFAULT_ATTENTION_COLOR));
        if (this.ext.get_string('attention-color-rgba') !== next) {
            this.ext.set_string('attention-color-rgba', next);
        }
    }

    _normalize_strv(list, norm_fn) {
        const seen = new Set();
        const out = [];
        for (const raw of Array.isArray(list) ? list : []) {
            const key = norm_fn(raw);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(key);
        }
        return out;
    }

    _read_strv(key, norm_fn) {
        if (!this._cache.has(key)) {
            this._cache.set(key, this._normalize_strv(this.ext.get_strv(key), norm_fn));
        }
        return this._cache.get(key).slice();
    }

    _write_strv(key, list, norm_fn) {
        const next = this._normalize_strv(list, norm_fn);
        const cur = this._read_strv(key, norm_fn);
        if (next.length === cur.length && next.every((v, i) => v === cur[i])) return;
        this.ext.set_strv(key, next);
    }

    _bind_strings() {
        for (const [key, norm_fn] of Object.entries(STR_SPEC)) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => {
                if (!this._cache.has(key)) this._cache.set(key, norm_fn(this.ext.get_string(key)));
                return this._cache.get(key);
            };
            this[`set_${prop}`] = (v) => {
                const next = norm_fn(v);
                if (this.ext.get_string(key) !== next) this.ext.set_string(key, next);
            };
        }
    }
    hidden_apps() { return this._read_strv('hidden-apps', (r) => String(r || '').trim().toLowerCase()); }
    set_hidden_apps(list) { this._write_strv('hidden-apps', list, (r) => String(r || '').trim().toLowerCase()); }
    watched_systemd_units() { return this._read_strv('watched-systemd-units', normalize_unit_name); }
    set_watched_systemd_units(list) { this._write_strv('watched-systemd-units', list, normalize_unit_name); }

    is_app_hidden(key) {
        const norm = String(key || '').trim().toLowerCase();
        return Boolean(norm) && this.hidden_apps().includes(norm);
    }

    set_app_hidden(key, hidden) {
        const norm = String(key || '').trim().toLowerCase();
        if (!norm) return;
        const cur = this.hidden_apps();
        const next = hidden
            ? (cur.includes(norm) ? cur : [...cur, norm])
            : cur.filter((item) => item !== norm);
        this.set_hidden_apps(next);
    }

    reset_defaults() {
        this.ext.delay();
        try {
            this.set_tray_pos('right');
            this.set_tray_order(1);
            this.set_compact_mode(true);
            this.set_icon_size(0);
            this.set_icon_opacity(255);
            this.set_icon_saturation(0.0);
            this.set_icon_brightness(0.0);
            this.set_icon_contrast(0.0);
            this.set_legacy_tray_enabled(true);
            this.set_middle_click_action('secondary-activate');
            this.set_scroll_enabled(true);
            this.set_show_settings_in_menu(true);
            this.set_show_tooltips(true);
            this.set_show_attention_badge(true);
            this.set_show_syncthing_indicator(false);
            this.set_show_sysupdate_indicator(false);
            this.set_show_tailscale_indicator(false);
            this.set_show_podman_indicator(false);
            this.set_show_systemd_indicator(false);
            this.set_show_caffeine_indicator(false);
            this.set_show_openclaw_indicator(false);
            this.set_show_tile_in_tray(false);
            this.set_openclaw_gateway_url(DEFAULT_OPENCLAW_GATEWAY); this.set_openclaw_dashboard_url('');
            this.set_openclaw_service_unit(DEFAULT_OPENCLAW_UNIT);
            this.set_watched_systemd_units(DEFAULT_WATCHED_UNITS); this.set_hidden_apps([]);
            this.set_attention_color_rgba(DEFAULT_ATTENTION_COLOR);
        } finally {
            this.ext.apply();
        }
    }

    destroy() {
        if (this._changed_id && this.ext) {
            this.ext.disconnect(this._changed_id);
            this._changed_id = 0;
        }
        this._cache.clear();
    }
}
