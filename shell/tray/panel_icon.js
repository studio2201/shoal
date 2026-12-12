// SPDX-License-Identifier: GPL-3.0-or-later
// Top-bar StatusNotifier indicator button (ShoalPanelIcon) with effects and actions.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { is_valid_dbus_menu_path } from '../../core/tray/dbus_specs.js';
import {
    build_icon_inline_style, compute_effect_params, compute_effective_icon_size, compute_icon_opacity,
} from '../../core/ui/icon_style.js';
import { DBusMenuClient } from './dbus_menu.js';
import { resolve_proxy_icon } from './icon_resolver.js';
import {
    append_prefs_menu_item, close_submenu_descendants, disconnect_signal, track_open_submenu,
} from './menu_builder.js';

const SCROLL_DELTAS = new Map([
    [Clutter.ScrollDirection.UP, [120, 'vertical']],
    [Clutter.ScrollDirection.DOWN, [-120, 'vertical']],
    [Clutter.ScrollDirection.LEFT, [-120, 'horizontal']],
    [Clutter.ScrollDirection.RIGHT, [120, 'horizontal']],
]);

export const ShoalPanelIcon = GObject.registerClass(
class ShoalPanelIcon extends PanelMenu.Button {
    _init(proxy, settings, extension) {
        super._init(0.5, proxy.title || proxy.id || 'Shoal Indicator', false);
        this._clickGesture.set_enabled(false);
        this.proxy = proxy;
        this.settings = settings;
        this.extension = extension;
        this.dbus_menu = this._desat_fx = this._bc_fx = this._last_show_prefs = null;
        this._icon_key = '';
        this._destroyed = false;
        this._open_submenus = new Map();
        this._tracked_submenus = new WeakSet();
        this._install_submenu_tracker(this.menu);

        this.add_style_class_name('shoal-indicator');
        this._box = new St.BoxLayout({ style_class: 'panel-status-menu-box shoal-indicator-box' });
        this._icon = new St.Icon({
            style_class: 'system-status-icon shoal-indicator-icon', fallback_icon_name: 'application-x-executable-symbolic',
        });
        this._label = new St.Label({
            style_class: 'shoal-indicator-label', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._box.add_child(this._icon);
        this._box.add_child(this._label);
        this.add_child(this._box);

        this._evt_id = this.connect('event', (_actor, event) => this._on_event(event));
        this._menu_id = this.menu.connect('open-state-changed', (_menu, is_open) => {
            if (!is_open) {
                for (const sub of Array.from(this._open_submenus.values())) {
                    if (sub.isOpen) sub.close({ animate: false });
                }
                this._open_submenus.clear();
                return;
            }
            if (this.dbus_menu) this.dbus_menu.about_to_show(0);
        });
        this.sync_from_proxy();
    }

    _install_submenu_tracker(menu) {
        if (!menu) return;
        menu._setOpenedSubMenu = (submenu) => {
            if (!submenu) return;
            const parent = submenu._parent;
            if (!parent) return;
            const prev = this._open_submenus.get(parent);
            if (prev && prev !== submenu) {
                close_submenu_descendants(this._open_submenus, prev);
                if (prev.isOpen) prev.close({ animate: true });
            }
            this._open_submenus.set(parent, submenu);
            track_open_submenu(this._open_submenus, this._tracked_submenus, submenu);
        };
    }

    sync_from_proxy() {
        if (!this.proxy || !this.settings) return;
        const status = this.proxy.status || 'Active';
        this.visible = status !== 'Passive';
        const is_attn = status === 'NeedsAttention';

        if (is_attn) this.add_style_class_name('shoal-indicator-attention');
        else this.remove_style_class_name('shoal-indicator-attention');

        this.accessible_name = this.proxy.tooltip_title || this.proxy.title || this.proxy.id || 'Shoal Indicator';
        const lbl = this.proxy.label || '';
        this._label.text = lbl;
        this._label.visible = lbl.length > 0;

        this._update_icon_gicon(is_attn);
        this.apply_visual_style(is_attn);
        this._sync_dbus_menu();
    }

    sync_icon_size() {
        if (!this.proxy || !this.settings) return;
        const is_attn = (this.proxy.status || 'Active') === 'NeedsAttention';
        this._update_icon_gicon(is_attn);
        this.apply_visual_style(is_attn);
    }

    _update_icon_gicon(is_attn) {
        const size = compute_effective_icon_size(this.settings.icon_size());
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const resolved = resolve_proxy_icon(this.proxy, size, scale, is_attn, this._icon_key);
        if (!resolved) return;
        this._icon_key = resolved.key;
        if (resolved.gicon) {
            if (resolved.gicon instanceof Gio.FileIcon) this._icon.gicon = null;
            this._icon.gicon = resolved.gicon;
        } else {
            this._icon.icon_name = resolved.icon_name;
        }
    }

    _sync_effect(field, name, active, make_fx, apply_fx) {
        if (active) {
            if (!this[field]) {
                this[field] = make_fx();
                this._icon.add_effect_with_name(name, this[field]);
            }
            apply_fx(this[field]);
        } else if (this[field]) {
            this._icon.remove_effect_by_name(name);
            this[field] = null;
        }
    }

    apply_visual_style(is_attn = (this.proxy?.status === 'NeedsAttention')) {
        if (!this.settings || !this._icon) return;
        if (this.settings.compact_mode()) this.add_style_class_name('shoal-indicator-compact');
        else this.remove_style_class_name('shoal-indicator-compact');
        const raw_sz = this.settings.icon_size();
        this._icon.icon_size = raw_sz > 0 ? compute_effective_icon_size(raw_sz) : -1;
        const attn_color = is_attn ? this.settings.attention_color_rgba() : '';
        this._icon.style = build_icon_inline_style(raw_sz, is_attn, attn_color);
        this._icon.opacity = compute_icon_opacity(this.settings.icon_opacity());
        const fx = compute_effect_params(
            this.settings.icon_saturation(), this.settings.icon_brightness(), this.settings.icon_contrast(),
        );
        this._sync_effect('_desat_fx', 'shoal-desaturate', fx.has_desaturate,
            () => new Clutter.DesaturateEffect({ factor: fx.desaturate }), (e) => e.set_factor(fx.desaturate));
        this._sync_effect('_bc_fx', 'shoal-bc', fx.has_brightness_contrast,
            () => new Clutter.BrightnessContrastEffect(),
            (e) => {
                e.set_brightness(fx.brightness);
                e.set_contrast(fx.contrast);
            });
    }

    _sync_dbus_menu() {
        const path = this.proxy.menu_path;
        const show_prefs = this.settings.show_settings_in_menu();
        const prefs_changed = this._last_show_prefs !== show_prefs;
        this._last_show_prefs = show_prefs;
        if (is_valid_dbus_menu_path(path)) {
            if (!this.dbus_menu || this.dbus_menu.menu_path !== path) {
                if (this.dbus_menu) this.dbus_menu.destroy();
                this.dbus_menu = new DBusMenuClient(this.proxy.bus_name, path, this.menu, this.extension, this.settings);
            } else if (prefs_changed) {
                this.dbus_menu.rebuild_popup_menu();
            }
            return;
        }
        const had_dbus_menu = Boolean(this.dbus_menu);
        this.dbus_menu?.destroy();
        this.dbus_menu = null;
        if (!had_dbus_menu && !prefs_changed) return;
        this.menu.removeAll();
        if (show_prefs) append_prefs_menu_item(this.menu, this.extension, false);
    }

    _on_scroll(event) {
        if (!this.settings.scroll_enabled()) return Clutter.EVENT_PROPAGATE;
        const dir = event.get_scroll_direction();
        const fixed = SCROLL_DELTAS.get(dir);
        if (fixed) {
            this.proxy.scroll(fixed[0], fixed[1]);
        } else if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) > 0.05) this.proxy.scroll(-dy * 120, 'vertical');
            else if (Math.abs(dx) > 0.05) this.proxy.scroll(dx * 120, 'horizontal');
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _open_context_menu(x, y) {
        if (this.dbus_menu) this.menu.toggle();
        else this.proxy.context_menu(x, y);
    }

    _on_event(event) {
        const etype = event.type();
        if (etype === Clutter.EventType.SCROLL) return this._on_scroll(event);
        if (etype !== Clutter.EventType.BUTTON_PRESS && etype !== Clutter.EventType.TOUCH_BEGIN) {
            return Clutter.EVENT_PROPAGATE;
        }
        const [x, y] = event.get_coords();
        const button = etype === Clutter.EventType.BUTTON_PRESS ? event.get_button() : 1;

        if (button === 1) {
            if (this.proxy.item_is_menu) this._open_context_menu(x, y);
            else {
                this.menu.close();
                this.proxy.activate(x, y, () => (this.dbus_menu ? this.menu.open() : this.proxy?.context_menu(x, y)));
            }
            return Clutter.EVENT_STOP;
        }
        if (button === 2) {
            const mid = this.settings.middle_click_action();
            if (mid === 'secondary-activate') this.proxy.secondary_activate(x, y);
            else if (mid === 'open-menu') this._open_context_menu(x, y);
            return Clutter.EVENT_STOP;
        }
        if (button === 3) {
            const shift = Boolean(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            if (shift && !this.dbus_menu && this.settings.show_settings_in_menu()) this.menu.toggle();
            else this._open_context_menu(x, y);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onDestroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        disconnect_signal(this, this._evt_id);
        disconnect_signal(this.menu, this._menu_id);
        this._evt_id = this._menu_id = 0;
        this._open_submenus.clear();
        this.dbus_menu?.destroy();
        this.dbus_menu = this._desat_fx = this._bc_fx = null;
        this.proxy = this.settings = this.extension = null;
        super._onDestroy();
    }
});
