// SPDX-License-Identifier: GPL-3.0-or-later
// Optional systemd-sysupdated OS updates indicator with D-Bus Acquire+Install flow and reboot actions.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { summarize_sysupdate_state } from '../../../core/tray/service_parsers.js';
import { append_shoal_menu_items } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, dbus_call_async } from './service_base.js';

const SYSUPD_DEST = 'org.freedesktop.sysupdate1';
const SYSUPD_MGR_PATH = '/org/freedesktop/sysupdate1';
const SYSUPD_MGR_IFACE = 'org.freedesktop.sysupdate1.Manager';
const SYSUPD_PATH = '/org/freedesktop/sysupdate1/target/host';
const SYSUPD_IFACE = 'org.freedesktop.sysupdate1.Target';
const SYSUPD_JOB_IFACE = 'org.freedesktop.sysupdate1.Job';
const DBUS_PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const POLL_MS = 30 * 60 * 1000;

export class SysupdateIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._staged = this._busy = this._destroyed = false;
        this._status_text = this._active_job_path = '';
        this._status_item = null;
        this._job_subs = [];
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'sysupdate',
            area_id: 'shoal-sysupdate',
            title: 'OS Updates',
            icon_file: 'shoal-sysupdate-symbolic.svg',
            fallback_icon: 'software-update-available-symbolic',
            default_summary: summarize_sysupdate_state('', '', []),
            is_enabled: (s) => s.show_sysupdate_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => this._reset_job_state(),
            on_middle_click: () => (!this._busy ? this._poll(this._btn.cancel, true) : null),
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

    _clear_job_subs() {
        for (const id of this._job_subs) Gio.DBus.system.signal_unsubscribe(id);
        this._job_subs.length = 0;
    }

    _reset_job_state() {
        this._clear_job_subs();
        this._staged = this._busy = false;
        this._status_text = this._active_job_path = '';
        this._status_item = null;
    }

    _set_live_status(text) {
        this._status_text = text;
        if (this._status_item) this._status_item.label.text = text || this._btn.summary.title;
    }

    async _poll(cancel, notify = false) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return null;
        const call = (m, p) => dbus_call_async(Gio.BusType.SYSTEM, SYSUPD_DEST, SYSUPD_PATH, SYSUPD_IFACE, m, p, cancel);
        const [[ver_r], [new_r], [feat_r]] = await Promise.all([
            call('GetVersion', null), call('CheckNew', null), call('ListFeatures', new GLib.Variant('(t)', [0])),
        ]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return null;
        const host_ver = ver_r?.get_child_value(0)?.deep_unpack() ?? '';
        const new_ver = new_r?.get_child_value(0)?.deep_unpack() ?? '';
        const features = feat_r?.get_child_value(0)?.deep_unpack() ?? [];
        this._btn.set_summary(summarize_sysupdate_state(host_ver, new_ver, features));
        if (notify) {
            if (new_ver && new_ver !== host_ver) {
                Main.notify('OS Updates', `Update available: ${new_ver} (current ${host_ver})`);
            } else if (host_ver) Main.notify('OS Updates', `GNOME OS ${host_ver} is up to date.`);
            else Main.notify('OS Updates', 'Could not reach systemd-sysupdated.');
        }
        this._btn.schedule_poll(POLL_MS, (c) => this._poll(c));
        return { host_ver, new_ver, features };
    }

    async _run_sysupdate_job(method, target_ver, phase_label, cancel) {
        const early = new Map();
        let target_id = '';
        let resolved_ver = target_ver;
        let finish_fn = null;
        const bus = Gio.DBus.system;
        const rm_sub = bus.signal_subscribe(
            SYSUPD_DEST, SYSUPD_MGR_IFACE, 'JobRemoved', SYSUPD_MGR_PATH, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                const jid = String(params.get_child_value(0).get_uint64());
                const status = params.get_child_value(2).get_int32();
                if (target_id && jid === target_id) finish_fn?.({ ok: status === 0, status, version: resolved_ver });
                else early.set(jid, status);
            },
        );
        this._job_subs.push(rm_sub);
        const [res, err] = await dbus_call_async(
            Gio.BusType.SYSTEM, SYSUPD_DEST, SYSUPD_PATH, SYSUPD_IFACE, method, new GLib.Variant('(st)', ['', 0]), cancel,
        );
        if (err || cancel.is_cancelled() || this._destroyed || !res) {
            this._clear_job_subs();
            return { ok: false, status: -1, version: target_ver, err };
        }
        resolved_ver = res.get_child_value(0).get_string()[0] || target_ver;
        target_id = String(res.get_child_value(1).get_uint64());
        const job_path = res.get_child_value(2).get_string()[0];
        if (early.has(target_id)) {
            const st = early.get(target_id);
            this._clear_job_subs();
            return { ok: st === 0, status: st, version: resolved_ver };
        }
        this._active_job_path = job_path;
        this._set_live_status(`${phase_label} ${resolved_ver || 'OS'}… 0%`);
        const pr_sub = bus.signal_subscribe(
            SYSUPD_DEST, DBUS_PROPS_IFACE, 'PropertiesChanged', job_path, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                const raw = params.get_child_value(1).lookup_value('Progress', null)?.deep_unpack();
                const num = raw === undefined || raw === null ? NaN : Number(raw);
                if (Number.isFinite(num)) {
                    const pct = Math.max(0, Math.min(100, Math.round(num)));
                    this._set_live_status(`${phase_label} ${resolved_ver || 'OS'}… ${pct}%`);
                }
            },
        );
        this._job_subs.push(pr_sub);
        return await new Promise((resolve) => {
            let cid = 0;
            finish_fn = (out, from_cancel = false) => {
                if (cid && !from_cancel) cancel.disconnect(cid);
                cid = 0;
                this._active_job_path = '';
                this._clear_job_subs();
                finish_fn = null;
                resolve(out);
            };
            cid = cancel.connect(() => finish_fn?.({ ok: false, status: -1, version: resolved_ver }, true));
        });
    }

    async _update_os_now() {
        const cancel = this._btn.cancel;
        if (this._busy || this._destroyed || !cancel || cancel.is_cancelled()) return;
        this._busy = true;
        this._set_live_status('Checking for OS updates…');
        try {
            const res = await this._poll(cancel, false);
            if (!res || cancel.is_cancelled() || this._destroyed) return;
            if (!res.new_ver || res.new_ver === res.host_ver) {
                Main.notify('OS Updates', res.host_ver
                    ? `GNOME OS ${res.host_ver} is already up to date.` : 'No OS updates available.');
                return;
            }
            Main.notify('OS Updates', `Downloading GNOME OS ${res.new_ver}…`);
            const acq = await this._run_sysupdate_job('Acquire', res.new_ver, 'Downloading', cancel);
            if (!acq.ok) {
                if (!cancel.is_cancelled() && !this._destroyed) {
                    Main.notify('OS Updates', `OS update download failed (code ${acq.status}).`);
                }
                return;
            }
            const inst = await this._run_sysupdate_job('Install', acq.version, 'Installing', cancel);
            if (inst.ok) {
                this._staged = true;
                Main.notify('OS Updates', `GNOME OS ${inst.version} installed — reboot to apply.`);
            } else if (!cancel.is_cancelled() && !this._destroyed) {
                Main.notify('OS Updates', `OS update install failed (code ${inst.status}).`);
            }
        } finally {
            this._clear_job_subs();
            this._active_job_path = '';
            this._busy = false;
            this._set_live_status('');
            if (!this._destroyed && cancel && !cancel.is_cancelled()) this._poll(cancel, false);
        }
    }

    _cancel_active_job() {
        const cancel = this._btn.cancel;
        if (!this._active_job_path || !cancel || cancel.is_cancelled() || this._destroyed) return;
        dbus_call_async(Gio.BusType.SYSTEM, SYSUPD_DEST, this._active_job_path, SYSUPD_JOB_IFACE, 'Cancel', null, cancel);
    }

    _reboot_now() {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        dbus_call_async(
            Gio.BusType.SYSTEM, 'org.freedesktop.login1', '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager', 'Reboot', new GLib.Variant('(b)', [true]), cancel,
            (_r, err) => { if (err && !cancel.is_cancelled()) console.warn('[shoal] Reboot failed:', err); },
        );
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        this._status_item = add_menu_item(menu, this._status_text || s.title, null, false);
        if (s.host_ver) add_menu_item(menu, `Current Version: ${s.host_ver}`, null, false);
        const feat_sub = new PopupMenu.PopupSubMenuMenuItem(`Optional OS Features (${s.features.length})`);
        if (s.features.length === 0) add_menu_item(feat_sub.menu, 'No optional features', null, false);
        for (const f of s.features) add_menu_item(feat_sub.menu, f, null, false);
        menu.addMenuItem(feat_sub);
        const chk = add_menu_item(menu, 'Check for OS Updates', () => this._poll(this._btn.cancel, true));
        chk.setSensitive(!this._busy);
        const has_upd = Boolean(s.new_ver && s.new_ver !== s.host_ver);
        const lbl = has_upd ? `Update OS Now (${s.new_ver})` : 'OS Up to Date';
        const upd = add_menu_item(menu, lbl, () => this._update_os_now());
        upd.setSensitive(has_upd && !this._busy);
        if (this._active_job_path) add_menu_item(menu, 'Cancel Update', () => this._cancel_active_job());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add_menu_item(menu, this._staged ? 'Reboot Now (Update Staged)' : 'Reboot Now', () => this._reboot_now());
        append_shoal_menu_items(menu, this._extension, this._settings, 'sysupdate', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._reset_job_state();
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
