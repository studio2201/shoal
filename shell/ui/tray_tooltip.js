// SPDX-License-Identifier: GPL-3.0-or-later
// Shared floating hover tooltip for StatusNotifier top-bar indicators.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    clamp_tooltip_coords, format_tooltip_content, strip_html_tags,
} from '../../core/ui/icon_style.js';

export { clamp_tooltip_coords, format_tooltip_content, strip_html_tags };

const DWELL_DELAY_MS = 350;

export class TrayTooltip {
    constructor(settings) {
        this._settings = settings;
        this._timer_id = 0;
        this._target = null;
        this._destroyed = false;

        this._box = new St.BoxLayout({
            style_class: 'shoal-tooltip',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            visible: false,
        });
        this._title_label = new St.Label({ style_class: 'shoal-tooltip-title' });
        this._body_label = new St.Label({ style_class: 'shoal-tooltip-body', visible: false });
        this._body_label.clutter_text.line_wrap = true;
        this._box.add_child(this._title_label);
        this._box.add_child(this._body_label);

        const ui_group = Main.layoutManager?.uiGroup ?? Main.uiGroup;
        ui_group.add_child(this._box);
    }

    _cancel_timer() {
        if (this._timer_id !== 0) {
            GLib.Source.remove(this._timer_id);
            this._timer_id = 0;
        }
    }

    _clear_target() {
        const prev = this._target;
        this._target = null;
        if (prev?.actor && prev.destroy_sig) {
            try {
                prev.actor.disconnect(prev.destroy_sig);
            } catch (_e) { /* already disconnected */ }
        }
    }

    schedule_show(actor, content_provider) {
        this._cancel_timer();
        if (this._destroyed || !this._settings?.show_tooltips() || !actor || actor._destroyed || actor.menu?.isOpen) {
            this.hide();
            return;
        }
        if (this._target?.actor && this._target.actor !== actor) {
            this._clear_target();
            if (this._box) this._box.visible = false;
        }
        if (this._target?.actor !== actor) {
            const destroy_sig = actor.connect('destroy', () => {
                if (this._target?.actor === actor) this._target = null;
                this._cancel_timer();
                if (this._box) this._box.visible = false;
            });
            this._target = { actor, content_provider, destroy_sig };
        } else {
            this._target.content_provider = content_provider;
        }
        this._timer_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DWELL_DELAY_MS, () => {
            this._timer_id = 0;
            this._show_now();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._timer_id, '[shoal] tooltip-dwell');
    }

    _apply_and_position(actor, content_provider) {
        if (this._destroyed || !this._box || !actor || actor._destroyed) return false;
        if (!actor.visible || !actor.mapped || actor.menu?.isOpen) return false;
        const data = typeof content_provider === 'function' ? content_provider() : content_provider;
        const formatted = format_tooltip_content(data);
        if (!formatted.has_content) return false;

        this._title_label.text = formatted.title;
        this._title_label.visible = Boolean(formatted.title);
        this._body_label.text = formatted.body;
        this._body_label.visible = Boolean(formatted.body);

        const [ax, ay] = actor.get_transformed_position();
        const [aw, ah] = actor.get_transformed_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const max_w = 320 * scale;
        const [, nat_w] = this._box.get_preferred_width(-1);
        const width = Math.min(max_w, Math.ceil(nat_w));
        const [, nat_h] = this._box.get_preferred_height(width);
        const monitor = Main.layoutManager?.findMonitorForActor(actor) ?? Main.layoutManager?.primaryMonitor;
        const workarea = monitor && Number.isInteger(monitor.index)
            ? (Main.layoutManager?.getWorkAreaForMonitor?.(monitor.index) ?? monitor)
            : monitor;
        const coords = clamp_tooltip_coords(
            { x: ax, y: ay, width: aw, height: ah },
            { width, height: Math.ceil(nat_h) },
            workarea,
        );
        this._box.set_position(coords.x, coords.y);
        return true;
    }

    _show_now() {
        if (this._destroyed || !this._target || !this._settings?.show_tooltips()) {
            this.hide();
            return;
        }
        const { actor, content_provider } = this._target;
        if (!this._apply_and_position(actor, content_provider)) {
            this.hide(actor);
            return;
        }
        this._box.visible = true;
        const parent = this._box.get_parent();
        parent?.set_child_above_sibling(this._box, null);
    }

    update_for_actor(actor, content_provider) {
        if (this._destroyed || !this._box?.visible || this._target?.actor !== actor) return;
        this._target.content_provider = content_provider;
        if (!this._settings?.show_tooltips() || !this._apply_and_position(actor, content_provider)) {
            this.hide(actor);
        }
    }

    hide(actor = null) {
        if (actor && this._target?.actor && this._target.actor !== actor) return;
        this._cancel_timer();
        this._clear_target();
        if (this._box) this._box.visible = false;
    }

    sync_setting() {
        if (!this._settings?.show_tooltips()) this.hide();
    }

    destroy() {
        this._destroyed = true;
        this.hide();
        if (this._box) {
            this._box.get_parent()?.remove_child(this._box);
            this._box.destroy();
            this._box = null;
        }
        this._title_label = null;
        this._body_label = null;
        this._settings = null;
    }
}
