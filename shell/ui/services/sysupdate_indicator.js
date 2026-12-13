// SPDX-License-Identifier: GPL-3.0-or-later
// Optional systemd-sysupdated OS updates indicator with D-Bus feature and reboot actions.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { summarize_sysupdate_state } from '../../../core/tray/service_parsers.js';
import { append_shoal_menu_items } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, dbus_call_async } from './service_base.js';

const SYSUPD_DEST = 'org.freedesktop.sysupdate1';
const SYSUPD_PATH = '/org/freedesktop/sysupdate1/target/host';
const SYSUPD_IFACE = 'org.freedesktop.sysupdate1.Target';
const POLL_MS = 30 * 60 * 1000;

export class SysupdateIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._staged = false;
        this._busy = false;
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'sysupdate',
            area_id: 'shoal-sysupdate',
            title: 'OS Updates',
            icon_file: 'shoal-sysupdate-symbolic.svg',
            fallback_icon: 'software-update-available-symbolic',
            default_summary: summarize_sysupdate_state('', '', []),
            is_enabled: (s) => s.show_sysupdate_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => {
                this._staged = false;
                this._busy = false;
            },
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

    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const call = (m, p) => dbus_call_async(
            Gio.BusType.SYSTEM, SYSUPD_DEST, SYSUPD_PATH, SYSUPD_IFACE, m, p, cancel,
        );
        const [[ver_r], [new_r], [feat_r]] = await Promise.all([
            call('GetVersion', null),
            call('CheckNew', null),
            call('ListFeatures', new GLib.Variant('(t)', [0])),
        ]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const host_ver = ver_r?.get_child_value(0)?.deep_unpack() ?? '';
        const new_ver = new_r?.get_child_value(0)?.deep_unpack() ?? '';
        const features = feat_r?.get_child_value(0)?.deep_unpack() ?? [];
        this._btn.set_summary(summarize_sysupdate_state(host_ver, new_ver, features));
        this._btn.schedule_poll(POLL_MS, (c) => this._poll(c));
    }

    async _run_action(method, ver) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed || this._busy || !ver) return;
        this._busy = true;
        const [, err] = await dbus_call_async(
            Gio.BusType.SYSTEM, SYSUPD_DEST, SYSUPD_PATH, SYSUPD_IFACE,
            method, new GLib.Variant('(st)', [ver, 0]), cancel,
        );
        this._busy = false;
        if (cancel.is_cancelled() || this._destroyed) return;
        if (err) console.warn(`[shoal] sysupdate ${method} failed:`, err);
        else if (method === 'Install') this._staged = true;
        this._poll(cancel);
    }

    _reboot_now() {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        dbus_call_async(
            Gio.BusType.SYSTEM, 'org.freedesktop.login1', '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager', 'Reboot', new GLib.Variant('(b)', [true]), cancel,
            (_r, err) => {
                if (err && !cancel.is_cancelled()) console.warn('[shoal] Reboot failed:', err);
            },
        );
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, s.title, null, false);
        if (s.host_ver) add_menu_item(menu, `Current Version: ${s.host_ver}`, null, false);
        const feat_sub = new PopupMenu.PopupSubMenuMenuItem('Features / Extensions');
        if (s.features.length === 0) add_menu_item(feat_sub.menu, 'No optional features', null, false);
        for (const f of s.features) add_menu_item(feat_sub.menu, f, null, false);
        menu.addMenuItem(feat_sub);
        add_menu_item(menu, 'Check for OS Updates', () => this._poll(this._btn.cancel));
        const has_new = Boolean(s.new_ver) && !this._busy;
        const dl = add_menu_item(
            menu, s.new_ver ? `Download Update (${s.new_ver})` : 'Download Update',
            () => this._run_action('Acquire', s.new_ver),
        );
        dl.setSensitive(has_new);
        const inst = add_menu_item(
            menu, s.new_ver ? `Install Update (${s.new_ver})` : 'Install Update',
            () => this._run_action('Install', s.new_ver),
        );
        inst.setSensitive(has_new);
        add_menu_item(menu, this._staged ? 'Reboot Now (Update Staged)' : 'Reboot Now', () => this._reboot_now());
        append_shoal_menu_items(menu, this._extension, this._settings, 'sysupdate', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
