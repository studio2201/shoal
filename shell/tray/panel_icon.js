// SPDX-License-Identifier: GPL-3.0-or-later
// Top-bar StatusNotifier indicator button (ShoalPanelIcon) with effects and actions.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { is_valid_dbus_menu_path } from '../../core/tray/dbus_specs.js';
import {
    build_icon_inline_style, compute_effective_icon_size, compute_icon_opacity,
    compute_icon_visibility, normalize_drawer_key,
} from '../../core/ui/icon_style.js';
import { DBusMenuClient } from './dbus_menu.js';
import { apply_icon_effects, resolve_proxy_icon } from './icon_resolver.js';
import {
    append_shoal_menu_items, close_all_submenus, close_submenu_descendants,
    disconnect_signal, track_open_submenu,
} from './menu_builder.js';

const SCROLL_DELTAS = new Map([
    [Clutter.ScrollDirection.UP, [120, 'vertical']], [Clutter.ScrollDirection.DOWN, [-120, 'vertical']],
    [Clutter.ScrollDirection.LEFT, [-120, 'horizontal']], [Clutter.ScrollDirection.RIGHT, [120, 'horizontal']],
]);

export const ShoalPanelIcon = GObject.registerClass(
class ShoalPanelIcon extends PanelMenu.Button {
    _init(proxy, settings, extension, extras = {}) {
        super._init(0.5, proxy.title || proxy.id || 'Shoal Indicator', false);
        this._clickGesture.set_enabled(false);
        this.proxy = proxy;
        this.settings = settings;
        this.extension = extension;
        this.tooltip = extras.tooltip ?? null;
        this.drawer = extras.drawer ?? null;
        this.dbus_menu = this._last_menu_sig = null;
        this._fx_state = { desat: null, bc: null };
        this._icon_key = '';
        this._destroyed = false;
        this._open_submenus = new Map();
        this._tracked_submenus = new WeakSet();
        this._install_submenu_tracker(this.menu);

        this.add_style_class_name('shoal-indicator');
        this._box = new St.BoxLayout({ style_class: 'panel-status-menu-box shoal-indicator-box' });
        const stack = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._icon = new St.Icon({
            style_class: 'system-status-icon shoal-indicator-icon', fallback_icon_name: 'application-x-executable-symbolic',
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        this._attn_dot = new St.Widget({
            style_class: 'shoal-attention-dot', visible: false, x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
        });
        stack.add_child(this._icon);
        stack.add_child(this._attn_dot);
        this._label = new St.Label({
            style_class: 'shoal-indicator-label', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._box.add_child(stack);
        this._box.add_child(this._label);
        this.add_child(this._box);

        this._evt_id = this.connect('event', (_actor, event) => this._on_event(event));
        this._menu_id = this.menu.connect('open-state-changed', (_menu, is_open) => {
            if (!is_open) {
                close_all_submenus(this._open_submenus);
                return;
            }
            this.tooltip?.hide(this);
            this.dbus_menu?.about_to_show(0);
        });
        this.sync_from_proxy();
    }

    get_drawer_key() {
        const p = this.proxy;
        return p ? normalize_drawer_key(p.id?.startsWith(':') ? '' : p.id, p.title, p.bus_name) : '';
    }

    _tooltip_data() {
        return {
            tooltip_title: this.proxy?.tooltip_title || '', tooltip_body: this.proxy?.tooltip_body || '',
            title: this.proxy?.title || '', id: this.proxy?.id || '',
        };
    }

    _install_submenu_tracker(menu) {
        if (!menu) return;
        menu._setOpenedSubMenu = (submenu) => {
            const parent = submenu?._parent;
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

    sync_visibility() {
        if (!this.proxy || !this.settings) return;
        this.visible = compute_icon_visibility(
            this.proxy.status || 'Active', this.get_drawer_key(),
            this.settings.hidden_apps(), Boolean(this.drawer?.expanded),
        );
        if (!this.visible) this.tooltip?.hide(this);
    }

    sync_from_proxy() {
        if (!this.proxy || !this.settings) return;
        const status = this.proxy.status || 'Active';
        this.sync_visibility();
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
        this.tooltip?.update_for_actor(this, () => this._tooltip_data());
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
        } else this._icon.icon_name = resolved.icon_name;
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
        const show_badge = Boolean(is_attn && this.settings.show_attention_badge());
        this._attn_dot.visible = show_badge;
        this._attn_dot.style = show_badge ? `background-color: ${attn_color};` : '';
        apply_icon_effects(this._icon, this._fx_state, this.settings);
    }

    _sync_dbus_menu() {
        const path = this.proxy.menu_path;
        const key = this.get_drawer_key();
        const sig = `${this.settings.show_settings_in_menu()}:${this.settings.is_app_hidden(key)}:${key}`;
        const sig_changed = this._last_menu_sig !== sig;
        this._last_menu_sig = sig;
        if (is_valid_dbus_menu_path(path)) {
            if (!this.dbus_menu || this.dbus_menu.menu_path !== path) {
                this.dbus_menu?.destroy();
                this.dbus_menu = new DBusMenuClient(
                    this.proxy.bus_name, path, this.menu, this.extension, this.settings, key,
                );
            } else if (sig_changed) {
                this.dbus_menu.drawer_key = key;
                this.dbus_menu.rebuild_popup_menu();
            }
            return;
        }
        const had_dbus = Boolean(this.dbus_menu);
        this.dbus_menu?.destroy();
        this.dbus_menu = null;
        if (!had_dbus && !sig_changed) return;
        this.menu.removeAll();
        append_shoal_menu_items(this.menu, this.extension, this.settings, key, false);
    }

    _on_scroll(event) {
        if (!this.settings.scroll_enabled()) return Clutter.EVENT_PROPAGATE;
        const dir = event.get_scroll_direction();
        const fixed = SCROLL_DELTAS.get(dir);
        if (fixed) this.proxy.scroll(fixed[0], fixed[1]);
        else if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) > 0.05) this.proxy.scroll(-dy * 120, 'vertical');
            else if (Math.abs(dx) > 0.05) this.proxy.scroll(dx * 120, 'horizontal');
        } else return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    _open_context_menu(x, y) {
        if (this.dbus_menu) this.menu.toggle();
        else this.proxy.context_menu(x, y);
    }

    _on_event(event) {
        const etype = event.type();
        if (etype === Clutter.EventType.ENTER || etype === Clutter.EventType.LEAVE) {
            if (etype === Clutter.EventType.ENTER) this.tooltip?.schedule_show(this, () => this._tooltip_data());
            else this.tooltip?.hide(this);
            return Clutter.EVENT_PROPAGATE;
        }
        if (etype === Clutter.EventType.SCROLL) return this._on_scroll(event);
        if (etype !== Clutter.EventType.BUTTON_PRESS && etype !== Clutter.EventType.TOUCH_BEGIN) {
            return Clutter.EVENT_PROPAGATE;
        }
        this.tooltip?.hide(this);
        const [x, y] = event.get_coords();
        const btn = etype === Clutter.EventType.BUTTON_PRESS ? event.get_button() : 1;
        if (btn === 1) {
            if (this.proxy.item_is_menu) this._open_context_menu(x, y);
            else {
                this.menu.close();
                this.proxy.activate(x, y, () => (this.dbus_menu ? this.menu.open() : this.proxy?.context_menu(x, y)));
            }
            return Clutter.EVENT_STOP;
        }
        if (btn === 2) {
            const mid = this.settings.middle_click_action();
            if (mid === 'secondary-activate') this.proxy.secondary_activate(x, y);
            else if (mid === 'open-menu') this._open_context_menu(x, y);
            return Clutter.EVENT_STOP;
        }
        if (btn !== 3) return Clutter.EVENT_PROPAGATE;
        const shift = Boolean(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
        if (shift && !this.dbus_menu) this.menu.toggle();
        else this._open_context_menu(x, y);
        return Clutter.EVENT_STOP;
    }

    _onDestroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this.tooltip?.hide(this);
        disconnect_signal(this, this._evt_id);
        disconnect_signal(this.menu, this._menu_id);
        this._evt_id = this._menu_id = 0;
        this._open_submenus.clear();
        this.dbus_menu?.destroy();
        this.dbus_menu = this.proxy = this.settings = this.extension = this.tooltip = this.drawer = null;
        this._fx_state = { desat: null, bc: null };
        super._onDestroy();
    }
});
