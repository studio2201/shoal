// SPDX-License-Identifier: GPL-3.0-or-later
// Inline top-bar chevron drawer button collapsing hidden StatusNotifier indicators.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {
    build_icon_inline_style, compute_center_spacer_width, compute_drawer_state,
    compute_effective_icon_size, compute_icon_opacity, drawer_expands_right,
    is_drawer_key_hidden, resolve_panel_box_name,
} from '../../core/ui/icon_style.js';

export { compute_drawer_state };

export function place_panel_container(target, container, idx) {
    if (!target || !container) return;
    const parent = container.get_parent();
    if (parent === target) {
        const bounded = Math.min(idx, Math.max(0, target.get_n_children() - 1));
        target.set_child_at_index(container, bounded);
    } else if (parent) {
        parent.remove_child(container);
        target.insert_child_at_index(container, Math.min(idx, target.get_n_children()));
    }
}

export function relayout_tray_containers(target, start_idx, expand_right, drawer, items, hidden_apps) {
    let idx = start_idx;
    if (!target) return idx;
    const visible_items = [];
    const hidden_items = [];
    for (const entry of items || []) {
        const ic = entry?.icon ?? entry;
        if (is_drawer_key_hidden(ic?.get_drawer_key?.(), hidden_apps)) hidden_items.push(ic);
        else visible_items.push(ic);
    }
    if (expand_right && drawer) idx = drawer.relayout(target, idx);
    for (const ic of hidden_items) {
        place_panel_container(target, ic.container, idx);
        idx += 1;
    }
    if (!expand_right && drawer) idx = drawer.relayout(target, idx);
    for (const ic of visible_items) {
        place_panel_container(target, ic.container, idx);
        idx += 1;
    }
    return idx;
}
const ShoalDrawerButton = GObject.registerClass(
class ShoalDrawerButton extends PanelMenu.Button {
    _init(on_toggle, tooltip, dots_gicon = null) {
        super._init(0.5, 'Shoal Tray Drawer', true);
        this._clickGesture.set_enabled(false);
        this._on_toggle = on_toggle;
        this._tooltip = tooltip;
        this._hidden_count = 0;
        this._expanded = false;
        this._destroyed = false;
        this.add_style_class_name('shoal-indicator');
        this.add_style_class_name('shoal-drawer-button');
        this.visible = false;
        const box = new St.BoxLayout({ style_class: 'panel-status-menu-box shoal-indicator-box' });
        const stack = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._icon = new St.Icon({
            gicon: dots_gicon,
            fallback_icon_name: 'view-more-symbolic',
            style_class: 'system-status-icon shoal-drawer-icon',
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        this._attn_dot = new St.Widget({
            style_class: 'shoal-attention-dot',
            visible: false,
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
        });
        stack.add_child(this._icon);
        stack.add_child(this._attn_dot);
        box.add_child(stack);
        this.add_child(box);
        this._evt_id = this.connect('event', (_a, event) => this._handle_event(event));
    }
    _tooltip_data() {
        return {
            title: this._expanded ? 'Collapse Tray Drawer' : 'Hidden Tray Icons',
            tooltip_body: `${this._hidden_count} hidden`,
        };
    }

    _handle_event(event) {
        const etype = event.type();
        if (etype === Clutter.EventType.ENTER) {
            this._tooltip?.schedule_show(this, () => this._tooltip_data());
            return Clutter.EVENT_PROPAGATE;
        }
        if (etype === Clutter.EventType.LEAVE) {
            this._tooltip?.hide(this);
            return Clutter.EVENT_PROPAGATE;
        }
        if (etype === Clutter.EventType.BUTTON_PRESS || etype === Clutter.EventType.TOUCH_BEGIN) {
            this._tooltip?.hide(this);
            if (etype === Clutter.EventType.BUTTON_PRESS && event.get_button() !== 1) {
                return Clutter.EVENT_PROPAGATE;
            }
            this._on_toggle?.();
            return Clutter.EVENT_STOP;
        }
        if (etype === Clutter.EventType.KEY_RELEASE) {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
                this._tooltip?.hide(this);
                this._on_toggle?.();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
    _onDestroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._tooltip?.hide(this);
        if (this._evt_id) this.disconnect(this._evt_id);
        this._evt_id = 0;
        this._on_toggle = this._tooltip = this._icon = this._attn_dot = null;
        super._onDestroy();
    }
});

export class TrayDrawer {
    constructor(settings, on_toggle, get_items, tooltip = null, extension_path = '') {
        this._settings = settings;
        this._on_toggle = on_toggle;
        this._get_items = get_items;
        this._expanded = this._destroyed = false;
        this._spacer_idle_id = 0;
        this._dots_gicon = extension_path ? new Gio.FileIcon({
            file: Gio.File.new_for_path(`${extension_path}/icons/shoal-drawer-dots.svg`),
        }) : null;
        this._spacer = new St.Widget({ reactive: false, style_class: 'shoal-center-spacer', width: 0, visible: false });
        this.button = new ShoalDrawerButton(() => this.toggle(), tooltip, this._dots_gicon);
        const pos = resolve_panel_box_name(this._settings.tray_pos());
        try {
            Main.panel.addToStatusArea('shoal-tray-drawer', this.button, this._settings.tray_order(), pos);
        } catch (err) {
            console.warn('[shoal] Drawer addToStatusArea failed:', err);
        }
        this.sync();
    }
    get expanded() { return this._expanded; }
    relayout_start_idx(pos_key, tray_order) {
        return resolve_panel_box_name(pos_key) === 'center' && tray_order >= 1 ? tray_order + 1 : tray_order;
    }
    toggle() {
        if (this._destroyed) return;
        this._expanded = !this._expanded;
        this.sync();
        this._on_toggle?.(this._expanded);
    }
    _cancel_spacer_idle() {
        if (this._spacer_idle_id === 0) return;
        GLib.Source.remove(this._spacer_idle_id);
        this._spacer_idle_id = 0;
    }
    queue_spacer_sync(get_actors) {
        this._cancel_spacer_idle();
        if (this._destroyed) return;
        this._spacer_idle_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._spacer_idle_id = 0;
            if (!this._destroyed) this.sync_center_spacer(get_actors(), false);
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._spacer_idle_id, '[shoal] spacer-sync');
    }
    sync_center_spacer(actors, animate = false) {
        if (this._destroyed || !this._spacer || !this._settings) return;
        const cbox = Main.panel._centerBox;
        const use = resolve_panel_box_name(this._settings.tray_pos()) === 'center' && this._settings.tray_order() >= 1;
        if (!use || !cbox) {
            this._spacer.remove_all_transitions();
            this._spacer.get_parent()?.remove_child(this._spacer);
            Object.assign(this._spacer, { visible: false, width: 0 });
            return;
        }
        if (this._spacer.get_parent() !== cbox) {
            this._spacer.get_parent()?.remove_child(this._spacer);
            cbox.insert_child_at_index(this._spacer, 0);
        } else cbox.set_child_at_index(this._spacer, 0);
        let shoal_w = this.button?.visible ? Math.ceil(this.button.get_preferred_width(-1)[1]) : 0;
        for (const a of actors || []) {
            if (!a || a._destroyed || !(a.should_be_visible?.() ?? a._shoal_target_vis ?? a.visible)) continue;
            shoal_w += Math.ceil(a.get_preferred_width(-1)[1]);
        }
        const date_w = Main.panel.statusArea?.dateMenu?.container?.get_preferred_width(-1)?.[1] ?? 0;
        const left_w = Main.panel._leftBox?.get_preferred_width(-1)?.[1] ?? 0;
        const target_w = compute_center_spacer_width(shoal_w, Main.panel.width, date_w, left_w);
        this._spacer.visible = target_w > 0;
        this._spacer.remove_all_transitions();
        if (animate && this._spacer.mapped) {
            this._spacer.ease({ width: target_w, duration: target_w >= this._spacer.width ? 180 : 140,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        } else this._spacer.width = target_w;
    }
    sync() {
        if (this._destroyed || !this.button || this.button._destroyed || !this._settings) return;
        const items = this._get_items ? this._get_items() : [];
        const state = compute_drawer_state(
            items, this._settings.hidden_apps(), this._expanded,
            this._settings.show_attention_badge(), drawer_expands_right(this._settings.tray_pos()),
        );
        this._expanded = state.expanded;
        this.button._expanded = state.expanded;
        this.button._hidden_count = state.hidden_count;
        if (!state.visible) this.button._tooltip?.hide(this.button);
        this.button.visible = state.visible;
        if (state.expanded || !this._dots_gicon) {
            this.button._icon.gicon = null;
            this.button._icon.icon_name = state.icon_name;
        } else {
            this.button._icon.icon_name = null;
            this.button._icon.gicon = this._dots_gicon;
        }
        this.button.accessible_name = state.expanded ? 'Collapse hidden tray icons' : 'Expand hidden tray icons';
        if (this._settings.compact_mode()) this.button.add_style_class_name('shoal-indicator-compact');
        else this.button.remove_style_class_name('shoal-indicator-compact');
        const raw_sz = this._settings.icon_size();
        this.button._icon.icon_size = raw_sz > 0 ? compute_effective_icon_size(raw_sz) : -1;
        this.button._icon.style = build_icon_inline_style(raw_sz);
        this.button._icon.opacity = compute_icon_opacity(this._settings.icon_opacity());
        this.button._attn_dot.visible = state.show_badge;
        this.button._attn_dot.style = state.show_badge ? `background-color: ${this._settings.attention_color_rgba()};` : '';
        if (state.visible) {
            const btn = this.button;
            btn._tooltip?.update_for_actor(btn, () => (btn._destroyed ? {} : btn._tooltip_data()));
        }
    }
    relayout(target, idx) {
        if (this._destroyed || !this.button?.container) return idx;
        place_panel_container(target, this.button.container, idx);
        return idx + 1;
    }
    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._cancel_spacer_idle();
        this._spacer?.remove_all_transitions();
        this._spacer?.get_parent()?.remove_child(this._spacer);
        this._spacer?.destroy();
        this._spacer = null;
        if (this.button && !this.button._destroyed) this.button.destroy();
        this.button = this._dots_gicon = this._settings = this._on_toggle = this._get_items = null;
    }
}
