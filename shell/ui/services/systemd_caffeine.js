// SPDX-License-Identifier: GPL-3.0-or-later
// Optional Systemd Unit Monitor and Caffeine keep-awake top-bar indicators.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { summarize_systemd_units } from '../../../core/tray/service_parsers.js';
import { append_shoal_menu_items } from '../../tray/menu_builder.js';
import {
    ServiceButton, add_menu_item, dbus_call_async, systemd_unit_action_async,
} from './service_base.js';

async function query_bus_unit_state(is_system, unit, cancel) {
    const bus = is_system ? Gio.BusType.SYSTEM : Gio.BusType.SESSION;
    const scope = is_system ? 'system' : 'user';
    const [load_res] = await dbus_call_async(
        bus, 'org.freedesktop.systemd1', '/org/freedesktop/systemd1',
        'org.freedesktop.systemd1.Manager', 'LoadUnit', new GLib.Variant('(s)', [unit]), cancel,
    );
    const obj_path = load_res?.get_child_value(0)?.deep_unpack();
    if (!obj_path || cancel?.is_cancelled()) return null;
    const [prop_res] = await dbus_call_async(
        bus, 'org.freedesktop.systemd1', obj_path, 'org.freedesktop.DBus.Properties',
        'GetAll', new GLib.Variant('(s)', ['org.freedesktop.systemd1.Unit']), cancel,
    );
    const props = prop_res?.get_child_value(0)?.deep_unpack();
    if (!props) return null;
    return {
        unit, scope,
        load_state: String(props.LoadState || 'not-found'),
        active_state: String(props.ActiveState || 'inactive'),
        sub_state: String(props.SubState || ''),
    };
}

async function systemd_unit_state_async(unit, cancel) {
    const [usr, sys] = await Promise.all([
        query_bus_unit_state(false, unit, cancel),
        query_bus_unit_state(true, unit, cancel),
    ]);
    if (cancel?.is_cancelled()) return null;
    const ok = (st) => st && st.load_state === 'loaded';
    if (ok(usr) && (!ok(sys) || usr.active_state === 'active' || usr.active_state === 'failed')) return usr;
    if (ok(sys)) return sys;
    return usr ?? sys ?? { unit, scope: 'system', load_state: 'not-found', active_state: 'not-found', sub_state: '' };
}

const SESSION_MGR = 'org.gnome.SessionManager';
const SESSION_PATH = '/org/gnome/SessionManager';
const INHIBIT_FLAGS = 12;

export class SystemdMonitorIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'systemd',
            area_id: 'shoal-systemd',
            title: 'Systemd Units',
            icon_file: 'shoal-systemd-symbolic.svg',
            fallback_icon: 'system-run-symbolic',
            default_summary: summarize_systemd_units([]),
            is_enabled: (s) => s.show_systemd_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_middle_click: () => this.refresh(),
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }

    get active() { return this._btn.active; }
    get container() { return this._btn.container; }
    get button_actor() { return this._btn.button_actor; }
    get_drawer_key() { return this._btn.get_drawer_key(); }
    sync_icon_size() { this._btn.sync_icon_size(); }
    get_drawer_item() { return this._btn.get_drawer_item(); }
    sync_enabled() { this._btn.sync_enabled(); }
    sync_visibility(animate = false) { this._btn.sync_visibility(animate); }
    apply_visual_style() { this._btn.apply_visual_style(); }
    refresh() { if (this._btn.active && this._btn.cancel) this._poll(this._btn.cancel); }

    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const units = this._settings.watched_systemd_units();
        const entries = await Promise.all(units.map((u) => systemd_unit_state_async(u, cancel)));
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        this._btn.set_summary(summarize_systemd_units(entries.filter(Boolean)));
        this._btn.schedule_poll(15000, (c) => this._poll(c));
    }

    _unit_action(entry, verb) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        systemd_unit_action_async(entry.scope === 'system', entry.unit, verb, cancel, () => {
            if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) {
                this._btn.schedule_poll(1000, (c) => this._poll(c));
            }
        });
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, s.title, null, false);
        for (const e of s.entries) {
            const mark = e.active_state === 'active' ? '●' : '○';
            const sub = new PopupMenu.PopupSubMenuMenuItem(`${mark} ${e.unit} · ${e.active_state} (${e.scope})`);
            add_menu_item(sub.menu, 'Start', () => this._unit_action(e, 'StartUnit'));
            add_menu_item(sub.menu, 'Restart', () => this._unit_action(e, 'RestartUnit'));
            add_menu_item(sub.menu, 'Stop', () => this._unit_action(e, 'StopUnit'));
            menu.addMenuItem(sub);
        }
        add_menu_item(menu, 'Refresh Units', () => this.refresh());
        append_shoal_menu_items(menu, this._extension, this._settings, 'systemd', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}

export class CaffeineIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._awake = false;
        this._cookie = 0;
        this._inhibit_gen = 0;
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'caffeine',
            area_id: 'shoal-caffeine',
            title: 'Caffeine',
            icon_file: 'shoal-caffeine-symbolic.svg',
            fallback_icon: 'preferences-desktop-screensaver-symbolic',
            default_summary: this._make_summary(false),
            is_enabled: (s) => s.show_caffeine_indicator(),
            on_teardown: () => this._release_inhibit(),
            on_primary_click: () => this._toggle_awake(),
            on_middle_click: () => this._awake_for_hour(),
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }

    get active() { return this._btn.active; }
    get container() { return this._btn.container; }
    get button_actor() { return this._btn.button_actor; }
    get_drawer_key() { return this._btn.get_drawer_key(); }
    sync_icon_size() { this._btn.sync_icon_size(); }
    get_drawer_item() { return this._btn.get_drawer_item(); }
    sync_enabled() { this._btn.sync_enabled(); }
    sync_visibility(animate = false) { this._btn.sync_visibility(animate); }
    apply_visual_style() { this._btn.apply_visual_style(); }

    _make_summary(awake, timed = false) {
        if (!awake) return { needs_attention: false, title: 'Caffeine · Inactive', body: 'Click to keep system awake' };
        return timed ? { needs_attention: true, title: 'Caffeine · Awake (1h)', body: 'Keeping awake for 1 hour' }
            : { needs_attention: true, title: 'Caffeine · Awake', body: 'Keeping display & system awake' };
    }

    _uninhibit_cookie(cookie) {
        if (!cookie) return;
        dbus_call_async(
            Gio.BusType.SESSION, SESSION_MGR, SESSION_PATH, SESSION_MGR,
            'Uninhibit', new GLib.Variant('(u)', [cookie]), null,
        );
    }

    _release_inhibit() {
        this._inhibit_gen += 1;
        this._awake = false;
        const cookie = this._cookie;
        this._cookie = 0;
        this._uninhibit_cookie(cookie);
    }

    async _toggle_awake() {
        if (this._destroyed || !this._btn.active) return;
        const gen = (this._inhibit_gen += 1);
        const next = !this._awake;
        this._btn.cancel_poll();
        this._awake = next;
        this._btn.set_summary(this._make_summary(next));
        if (!next) {
            const cookie = this._cookie;
            this._cookie = 0;
            this._uninhibit_cookie(cookie);
            return;
        }
        const params = new GLib.Variant('(susu)', ['shoal@studio2201.github.io', 0, 'Keep Awake via Shoal', INHIBIT_FLAGS]);
        const [res, err] = await dbus_call_async(
            Gio.BusType.SESSION, SESSION_MGR, SESSION_PATH, SESSION_MGR, 'Inhibit', params, null,
        );
        const cookie = res?.get_child_value(0)?.deep_unpack() ?? 0;
        if (gen !== this._inhibit_gen || !this._awake || this._destroyed || !this._btn.active) {
            this._uninhibit_cookie(cookie);
            return;
        }
        if (err || !cookie) {
            console.warn('[shoal] Caffeine Inhibit failed:', err);
            this._awake = false;
            this._btn.set_summary(this._make_summary(false));
            return;
        }
        this._cookie = cookie;
    }

    async _awake_for_hour() {
        if (this._destroyed || !this._btn.active) return;
        if (!this._awake) await this._toggle_awake();
        if (!this._awake || this._destroyed || !this._btn.active) return;
        this._btn.set_summary(this._make_summary(true, true));
        this._btn.schedule_poll(3600000, () => (this._awake ? this._toggle_awake() : null));
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, s.title, null, false);
        add_menu_item(menu, this._awake ? 'Disable Caffeine' : 'Enable Caffeine', () => this._toggle_awake());
        add_menu_item(menu, 'Keep Awake (1 Hour)', () => this._awake_for_hour());
        append_shoal_menu_items(menu, this._extension, this._settings, 'caffeine', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
export class WrappedIndicator {
    constructor(settings, extension) {
        [this._settings, this._extension, this._destroyed] = [settings, extension, false];
    }
    get active() { return this._btn.active; }
    get container() { return this._btn.container; }
    get button_actor() { return this._btn.button_actor; }
    get_drawer_key() { return this._btn.get_drawer_key(); }
    sync_icon_size() { this._btn.sync_icon_size(); }
    get_drawer_item() { return this._btn.get_drawer_item(); }
    sync_enabled() { this._btn.sync_enabled(); }
    sync_visibility(animate = false) { this._btn.sync_visibility(animate); }
    apply_visual_style() { this._btn.apply_visual_style(); }
    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
