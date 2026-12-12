// SPDX-License-Identifier: GPL-3.0-or-later
// Legacy X11/XWayland system tray wrapper (LegacyTray) around Shell.TrayManager.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {
    compute_effect_params,
    compute_icon_opacity,
    compute_scaled_icon_size,
    resolve_panel_box_name,
} from '../../core/ui/icon_style.js';
import { append_prefs_menu_item, disconnect_signal } from './menu_builder.js';

export class LegacyTray {
    constructor(settings, extension) {
        this.settings = settings;
        this.extension = extension;
        this.tray_manager = null;
        this._signals = [];
        this._buttons = new Map();
        this._seq = 0;
    }

    sync_enabled() {
        if (this.settings.legacy_tray_enabled()) {
            this.enable();
        } else {
            this.disable();
        }
    }

    enable() {
        if (this.tray_manager !== null) return;
        let mgr = null;
        try {
            mgr = new Shell.TrayManager();
            this._signals.push(
                mgr.connect('tray-icon-added', (_mgr, icon) => this._on_icon_added(icon)),
                mgr.connect('tray-icon-removed', (_mgr, icon) => this._on_icon_removed(icon)),
            );
            mgr.manage_screen(Main.panel);
            this.tray_manager = mgr;
        } catch (err) {
            console.warn('[shoal] Legacy tray init failed:', err);
            if (mgr) {
                for (const id of this._signals) disconnect_signal(mgr, id);
            }
            this._signals.length = 0;
            this.tray_manager = null;
        }
    }

    _scaled_icon_size() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        return compute_scaled_icon_size(this.settings.icon_size(), scale);
    }

    _handle_icon_event(tray_icon, btn, state, event) {
        const t = event.type();
        if (t === Clutter.EventType.BUTTON_PRESS) {
            const shift = Boolean(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            if (event.get_button() === Clutter.BUTTON_SECONDARY && shift && this.settings.show_settings_in_menu()) {
                state.shift_menu = true;
                btn.menu.toggle();
            } else {
                state.shift_menu = false;
            }
            return Clutter.EVENT_STOP;
        }
        if (t === Clutter.EventType.BUTTON_RELEASE) {
            if (state.shift_menu && event.get_button() === Clutter.BUTTON_SECONDARY) {
                state.shift_menu = false;
                return Clutter.EVENT_STOP;
            }
            state.shift_menu = false;
            tray_icon.click(event);
            return Clutter.EVENT_STOP;
        }
        if (t === Clutter.EventType.KEY_PRESS || t === Clutter.EventType.KEY_RELEASE) {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
                if (t === Clutter.EventType.KEY_RELEASE) tray_icon.click(event);
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _on_icon_added(tray_icon) {
        if (!tray_icon || this._buttons.has(tray_icon)) return;
        const size = this._scaled_icon_size();
        tray_icon.set_size(size, size);
        tray_icon.reactive = true;
        tray_icon.opacity = compute_icon_opacity(this.settings.icon_opacity());
        tray_icon.set_x_align(Clutter.ActorAlign.CENTER);
        tray_icon.set_y_align(Clutter.ActorAlign.CENTER);

        const btn = new PanelMenu.Button(0.5, 'Shoal Legacy Tray Icon', false);
        btn._clickGesture.set_enabled(false);
        btn.add_style_class_name('shoal-indicator');
        btn.add_style_class_name('shoal-legacy-tray-icon');
        if (this.settings.compact_mode()) btn.add_style_class_name('shoal-indicator-compact');

        const box = new St.BoxLayout({ style_class: 'panel-status-menu-box shoal-indicator-box' });
        box.add_child(tray_icon);
        btn.add_child(box);

        const state = { shift_menu: false };
        const evt_id = btn.connect('event', (_a, event) => this._handle_icon_event(tray_icon, btn, state, event));
        const entry = {
            btn, box, destroy_id: 0, evt_id, desat_fx: null, bc_fx: null, show_prefs: null,
        };
        this._sync_btn_menu(entry);
        this._apply_icon_fx(tray_icon, entry);

        this._seq += 1;
        const role = `shoal-legacy-${this._seq}`;
        const pos = resolve_panel_box_name(this.settings.tray_pos());
        const order = this.settings.tray_order() + this._buttons.size;
        try {
            Main.panel.addToStatusArea(role, btn, order, pos);
            entry.destroy_id = tray_icon.connect('destroy', () => this._on_icon_removed(tray_icon));
            this._buttons.set(tray_icon, entry);
        } catch (err) {
            console.warn('[shoal] Legacy tray addToStatusArea failed:', role, err);
            disconnect_signal(btn, evt_id);
            if (tray_icon.get_parent() === box) box.remove_child(tray_icon);
            entry.desat_fx = entry.bc_fx = null;
            btn.destroy();
        }
    }

    _sync_btn_menu(entry) {
        const show_prefs = this.settings.show_settings_in_menu();
        if (entry.show_prefs === show_prefs) return;
        entry.show_prefs = show_prefs;
        entry.btn.menu.removeAll();
        if (show_prefs) append_prefs_menu_item(entry.btn.menu, this.extension, false);
    }

    _sync_effect(icon, entry, field, name, active, make_fx, apply_fx) {
        if (active) {
            if (!entry[field]) {
                entry[field] = make_fx();
                icon.add_effect_with_name(name, entry[field]);
            }
            apply_fx(entry[field]);
        } else if (entry[field]) {
            icon.remove_effect_by_name(name);
            entry[field] = null;
        }
    }

    _apply_icon_fx(icon, entry) {
        const fx = compute_effect_params(
            this.settings.icon_saturation(),
            this.settings.icon_brightness(),
            this.settings.icon_contrast(),
        );
        this._sync_effect(icon, entry, 'desat_fx', 'shoal-desaturate', fx.has_desaturate,
            () => new Clutter.DesaturateEffect({ factor: fx.desaturate }), (e) => e.set_factor(fx.desaturate));
        this._sync_effect(icon, entry, 'bc_fx', 'shoal-bc', fx.has_brightness_contrast,
            () => new Clutter.BrightnessContrastEffect(),
            (e) => {
                e.set_brightness(fx.brightness);
                e.set_contrast(fx.contrast);
            });
        if (this.settings.compact_mode()) entry.btn.add_style_class_name('shoal-indicator-compact');
        else entry.btn.remove_style_class_name('shoal-indicator-compact');
    }

    _on_icon_removed(tray_icon) {
        const entry = this._buttons.get(tray_icon);
        if (!entry) return;
        this._buttons.delete(tray_icon);
        disconnect_signal(tray_icon, entry.destroy_id);
        disconnect_signal(entry.btn, entry.evt_id);
        if (tray_icon.get_parent() === entry.box) entry.box.remove_child(tray_icon);
        entry.desat_fx = entry.bc_fx = null;
        try {
            entry.btn.destroy();
        } catch (err) {
            console.debug('[shoal] Legacy tray button destroy failed:', err);
        }
    }

    refresh_style() {
        const size = this._scaled_icon_size();
        const opacity = compute_icon_opacity(this.settings.icon_opacity());
        for (const [icon, entry] of this._buttons.entries()) {
            try {
                icon.set_size(size, size);
                icon.opacity = opacity;
                this._apply_icon_fx(icon, entry);
            } catch (err) {
                console.warn('[shoal] Legacy tray refresh_style failed:', err);
            }
        }
    }

    refresh_menus() {
        for (const entry of this._buttons.values()) {
            try {
                this._sync_btn_menu(entry);
            } catch (err) {
                console.warn('[shoal] Legacy tray refresh_menus failed:', err);
            }
        }
    }

    relayout_icons(start_order = null) {
        const pos = resolve_panel_box_name(this.settings.tray_pos());
        const target = Main.panel[`_${pos}Box`];
        if (!target) return;
        let idx = start_order ?? this.settings.tray_order();
        for (const { btn } of this._buttons.values()) {
            const container = btn.container;
            const parent = container.get_parent();
            if (parent === target) {
                target.set_child_at_index(container, Math.min(idx, Math.max(0, target.get_n_children() - 1)));
            } else if (parent) {
                parent.remove_child(container);
                target.insert_child_at_index(container, Math.min(idx, target.get_n_children()));
            }
            idx += 1;
        }
    }

    disable() {
        for (const icon of Array.from(this._buttons.keys())) this._on_icon_removed(icon);
        if (this.tray_manager !== null) {
            for (const id of this._signals) disconnect_signal(this.tray_manager, id);
            this._signals.length = 0;
            try {
                this.tray_manager.unmanage_screen();
            } catch (err) {
                console.debug('[shoal] Legacy tray unmanage_screen failed:', err);
            }
            this.tray_manager = null;
        }
    }

    destroy() {
        this.disable();
        this.settings = null;
        this.extension = null;
    }
}
