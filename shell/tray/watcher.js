// SPDX-License-Identifier: GPL-3.0-or-later
// GNOME Shell tray coordinator managing StatusNotifier indicators, theme CSS, and LegacyTray.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { drawer_expands_right, resolve_panel_box_name } from '../../core/ui/icon_style.js';
import { ExtensionSettings } from '../../core/ui/settings/gsettings.js';
import { TrayDrawer, relayout_tray_containers } from '../ui/tray_drawer.js';
import { TrayTooltip } from '../ui/tray_tooltip.js';
import { clear_icon_path_cache } from './icon_resolver.js';
import { ItemProxy } from './item_proxy.js';
import { LegacyTray } from './legacy_tray.js';
import { disconnect_signal } from './menu_builder.js';
import { ShoalPanelIcon } from './panel_icon.js';
import { WatcherBus } from './watcher_bus.js';

export class TrayWatcher {
    constructor(extension) {
        this.extension = extension;
        this.ext_settings = extension.getSettings();
        this.settings = new ExtensionSettings(this.ext_settings);
        this._signals = [];
        this._items = new Map();
        this._owner_keys = new Map();
        this._current_style = this._current_theme = null;
        this._loading_theme = false;

        this.load_theme();
        const ctx = St.ThemeContext.get_for_stage(global.stage);
        this._scale_factor = ctx.scale_factor || 1;
        this._signals.push([ctx, ctx.connect('changed', () => {
            if (this._loading_theme) return;
            const theme = ctx.get_theme();
            const loaded = this._current_style && theme?.get_custom_stylesheets().some(
                (f) => f.equal(this._current_style),
            );
            if (loaded) this._current_theme = theme;
            else this.load_theme();
            clear_icon_path_cache();
            const next_scale = ctx.scale_factor || 1;
            if (next_scale !== this._scale_factor) this._scale_factor = next_scale;
            this._refresh_all_icons();
        })]);

        this.tooltip = new TrayTooltip(this.settings);
        this.drawer = new TrayDrawer(
            this.settings, () => this._sync_drawer_icons(), () => this._drawer_items(), this.tooltip,
        );
        this.legacy_tray = new LegacyTray(this.settings, this.extension);
        this.bus = new WatcherBus(
            (bus_name, obj_path, owner) => this._register_item(bus_name, obj_path, owner),
            () => Array.from(this._items.keys()),
        );
        this.bus.export_service();
        this._bind_settings();
        this.legacy_tray.sync_enabled();
        this.bus.scan_existing_items();
    }

    load_theme() {
        if (this._loading_theme) return;
        this._loading_theme = true;
        try {
            this.unload_theme();
            const file = Gio.File.new_for_path(`${this.extension.path}/ui/stylesheet.css`);
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            if (theme) {
                theme.load_stylesheet(file);
                this._current_style = file;
                this._current_theme = theme;
            }
        } catch (err) {
            console.error('[shoal] Failed to load stylesheet:', err);
        } finally {
            this._loading_theme = false;
        }
    }

    unload_theme() {
        if (!this._current_style) return;
        const was_loading = this._loading_theme;
        this._loading_theme = true;
        const theme = this._current_theme ?? St.ThemeContext.get_for_stage(global.stage).get_theme();
        try {
            theme?.unload_stylesheet(this._current_style);
        } catch (err) {
            console.debug('[shoal] Failed to unload stylesheet:', err);
        } finally {
            this._loading_theme = was_loading;
        }
        this._current_style = this._current_theme = null;
    }

    _drawer_items() {
        return Array.from(this._items.values(), ({ proxy, icon }) => ({
            status: proxy.status, drawer_key: icon.get_drawer_key(),
            id: proxy.id, title: proxy.title, bus_name: proxy.bus_name,
        }));
    }

    _on_item_updated(key) {
        const entry = this._items.get(key);
        if (!entry) return;
        entry.icon.sync_from_proxy();
        this.drawer?.sync();
    }

    _sync_drawer_icons(refresh_menus = false) {
        for (const entry of this._items.values()) {
            entry.icon.sync_visibility();
            if (refresh_menus) entry.icon._sync_dbus_menu();
        }
        if (refresh_menus) this._relayout_icons();
        else this.drawer?.sync();
    }

    _register_item(bus_name, obj_path, owner = null) {
        const key = `${bus_name}${obj_path}`;
        const owner_key = owner ? `${owner}${obj_path}` : null;
        if (this._items.has(key)) {
            this._items.get(key).proxy._schedule_refresh();
            return;
        }
        if (owner_key && this._owner_keys.has(owner_key)) {
            const target_key = this._owner_keys.get(owner_key);
            if (this._items.has(target_key)) {
                this._items.get(target_key).proxy?._schedule_refresh();
                return;
            }
            this._owner_keys.delete(owner_key);
        }
        const proxy = new ItemProxy(
            bus_name, obj_path, () => this._on_item_updated(key), () => this._unregister_item(key),
        );
        const icon = new ShoalPanelIcon(
            proxy, this.settings, this.extension, { tooltip: this.tooltip, drawer: this.drawer },
        );
        const role = `shoal-sni-${key}`;
        const pos = resolve_panel_box_name(this.settings.tray_pos());
        try {
            Main.panel.addToStatusArea(role, icon, this.settings.tray_order() + this._items.size + 1, pos);
        } catch (err) {
            console.warn('[shoal] Panel addToStatusArea failed:', role, err);
            icon.destroy();
            proxy.destroy();
            return;
        }
        const watch_id = Gio.bus_watch_name_on_connection(
            Gio.DBus.session, bus_name, Gio.BusNameWatcherFlags.NONE,
            (_c, _n, name_owner) => {
                const entry = this._items.get(key);
                if (!entry || !name_owner) return;
                const ok = `${name_owner}${obj_path}`;
                if (entry.owner_key && entry.owner_key !== ok && this._owner_keys.get(entry.owner_key) === key) {
                    this._owner_keys.delete(entry.owner_key);
                }
                const existing = this._owner_keys.get(ok);
                if (existing && existing !== key && this._items.has(existing)) {
                    this._unregister_item(existing);
                }
                entry.owner_key = ok;
                this._owner_keys.set(ok, key);
            },
            () => this._unregister_item(key),
        );
        this._items.set(key, { proxy, icon, watch_id, owner_key });
        if (owner_key) this._owner_keys.set(owner_key, key);
        this._relayout_icons();
        this.bus?.emit_signal('StatusNotifierItemRegistered', new GLib.Variant('(s)', [key]));
        this.bus?.emit_items_changed();
    }

    _unregister_item(key) {
        const entry = this._items.get(key);
        if (!entry) return;
        this._items.delete(key);
        if (entry.owner_key && this._owner_keys.get(entry.owner_key) === key) {
            this._owner_keys.delete(entry.owner_key);
        }
        if (entry.watch_id) {
            try {
                Gio.bus_unwatch_name(entry.watch_id);
            } catch (_e) { /* bus watch already removed */ }
        }
        try {
            entry.icon.destroy();
            entry.proxy.destroy();
        } catch (err) {
            console.warn('[shoal] Item teardown failed:', key, err);
        }
        this.drawer?.sync();
        this.bus?.emit_signal('StatusNotifierItemUnregistered', new GLib.Variant('(s)', [key]));
        this.bus?.emit_items_changed();
    }

    _each_icon(icon_fn, legacy_fn, sync_drawer = false) {
        for (const entry of this._items.values()) entry.icon[icon_fn]();
        if (legacy_fn) this.legacy_tray?.[legacy_fn]();
        if (sync_drawer) this.drawer?.sync();
    }

    _bind_settings() {
        const st = this.ext_settings;
        const bind_keys = (keys, fn) => {
            for (const k of keys) this._signals.push([st, st.connect(`changed::${k}`, fn)]);
        };
        bind_keys(['tray-pos', 'tray-order'], () => this._relayout_icons());
        bind_keys(['icon-size'], () => this._each_icon('sync_icon_size', 'refresh_style', true));
        bind_keys([
            'compact-mode', 'icon-opacity', 'icon-saturation', 'icon-brightness',
            'icon-contrast', 'attention-color-rgba', 'show-attention-badge',
        ], () => this._each_icon('apply_visual_style', 'refresh_style', true));
        bind_keys(['show-settings-in-menu'], () => this._each_icon('_sync_dbus_menu', 'refresh_menus'));
        bind_keys(['legacy-tray-enabled'], () => this.legacy_tray?.sync_enabled());
        bind_keys(['show-tooltips'], () => this.tooltip?.sync_setting());
        bind_keys(['hidden-apps'], () => this._sync_drawer_icons(true));
    }

    _relayout_icons() {
        this.tooltip?.hide();
        const pos_key = this.settings.tray_pos();
        const target = Main.panel[`_${resolve_panel_box_name(pos_key)}Box`];
        const idx = relayout_tray_containers(
            target, this.settings.tray_order(), drawer_expands_right(pos_key),
            this.drawer, this._items.values(), this.settings.hidden_apps(),
        );
        this.drawer?.sync();
        this.legacy_tray?.relayout_icons(idx);
    }

    _refresh_all_icons() {
        this._each_icon('sync_from_proxy', 'refresh_style', true);
    }

    destroy() {
        for (const [obj, sig] of this._signals) disconnect_signal(obj, sig);
        this._signals.length = 0;
        this.bus?.destroy();
        this.bus = null;
        for (const key of Array.from(this._items.keys())) this._unregister_item(key);
        this._owner_keys.clear();
        this.drawer?.destroy();
        this.tooltip?.destroy();
        this.legacy_tray?.destroy();
        this.drawer = this.tooltip = this.legacy_tray = null;
        clear_icon_path_cache();
        this.unload_theme();
        this.settings?.destroy();
        this.settings = this.ext_settings = null;
    }
}
