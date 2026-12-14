// SPDX-License-Identifier: GPL-3.0-or-later
// Optional native Syncthing top-bar indicator with async Soup polling and systemd controls.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import Soup from 'gi://Soup';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as stc from '../../../core/tray/syncthing_client.js';
import { disconnect_signal, launch_uri_async, populate_syncthing_menu } from '../../tray/menu_builder.js';
import { ServiceButton, systemd_unit_action_async } from './service_base.js';
const DECODER = new TextDecoder('utf-8');
function read_text_async(path, cancel) {
    return new Promise((resolve) => Gio.File.new_for_path(path).load_contents_async(cancel, (file, res) => {
        if (cancel.is_cancelled()) return resolve(null);
        try {
            const [ok, bytes] = file.load_contents_finish(res);
            return resolve(ok && bytes ? DECODER.decode(bytes) : null);
        } catch (_err) {
            return resolve(null);
        }
    }));
}
export class SyncthingIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._session = this._config = this._prev_total_bytes = null;
        this._spinning = this._paused = false;
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'syncthing',
            area_id: 'shoal-syncthing',
            title: 'Syncthing',
            icon_file: 'shoal-syncthing-symbolic.svg',
            fallback_icon: 'emblem-synchronizing-symbolic',
            default_summary: stc.summarize_syncthing_state(false, null, null, []),
            is_enabled: (s) => s.show_syncthing_indicator(),
            on_init: () => {
                this._session = new Soup.Session({ timeout: 5 });
                this._load_config_and_poll();
            },
            on_teardown: () => {
                this._stop_spin_now();
                this._session?.abort();
                this._session = this._config = null;
            },
            on_middle_click: () => (this._config?.base_url ? launch_uri_async(this._config.base_url, this._btn.cancel) : null),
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
    _schedule_poll(delay_ms) {
        this._btn.schedule_poll(delay_ms, (cancel) => {
            if (!this._config || this._btn.summary.state === 'offline') this._load_config_and_poll();
            else this._poll_rest(cancel);
        });
    }
    async _load_config_and_poll() {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        let text = null;
        for (const base of [GLib.get_user_state_dir(), GLib.get_user_config_dir()]) {
            text = await read_text_async(GLib.build_filenamev([base, 'syncthing', 'config.xml']), cancel);
            if (text || cancel.is_cancelled() || this._destroyed) break;
        }
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const cfg = stc.parse_syncthing_config(text);
        if (!cfg || !cfg.enabled) {
            this._stop_spin_now();
            this._config = null;
            this._btn.set_summary(stc.summarize_syncthing_state(false, null, null, []));
            this._schedule_poll(30000);
            return;
        }
        this._config = cfg;
        await this._poll_rest(cancel);
    }
    _soup_json(method, path, cancel) {
        return new Promise((resolve) => {
            if (!this._session || !this._config || !cancel || cancel.is_cancelled() || this._destroyed) {
                return resolve(null);
            }
            const msg = Soup.Message.new(method, stc.build_syncthing_url(this._config, path));
            if (!msg) return resolve(null);
            msg.get_request_headers().append('X-API-Key', this._config.api_key);
            const cid = this._config.tls && this._config.is_loopback
                ? msg.connect('accept-certificate', () => true)
                : 0;
            return this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancel, (sess, res) => {
                if (cid) disconnect_signal(msg, cid);
                if (cancel.is_cancelled() || this._destroyed) return resolve(null);
                try {
                    const bytes = sess.send_and_read_finish(res);
                    const st = msg.get_status();
                    if (st < 200 || st >= 300 || !bytes) return resolve(null);
                    return resolve(JSON.parse(DECODER.decode(bytes.get_data()) || '{}'));
                } catch (_err) {
                    return resolve(null);
                }
            });
        });
    }
    _stop_spin_now() {
        this._spinning = false;
        this._prev_total_bytes = null;
        const icon = this._btn?.icon_actor;
        if (!icon) return;
        icon.remove_transition('shoal-sync-spin');
        icon.remove_transition('shoal-sync-settle');
        icon.rotation_angle_z = 0;
    }
    _sync_spin_animation(spinning) {
        const icon = this._btn?.icon_actor;
        if (!icon || this._destroyed || !this._btn.active) return;
        if (spinning) {
            if (this._spinning) return;
            this._spinning = true;
            icon.pivot_point = new Graphene.Point({ x: 0.5, y: 0.5 });
            icon.remove_transition('shoal-sync-settle');
            icon.remove_transition('shoal-sync-spin');
            const tr = new Clutter.PropertyTransition({
                property_name: 'rotation-angle-z', duration: 1600, repeat_count: -1,
                progress_mode: Clutter.AnimationMode.LINEAR,
            });
            tr.set_from(0);
            tr.set_to(360);
            icon.add_transition('shoal-sync-spin', tr);
            return;
        }
        if (!this._spinning) return;
        this._spinning = false;
        const cur = ((icon.rotation_angle_z % 360) + 360) % 360;
        icon.remove_transition('shoal-sync-spin');
        icon.remove_transition('shoal-sync-settle');
        if (!icon.mapped || cur < 1 || cur > 359) {
            icon.rotation_angle_z = 0;
            return;
        }
        const dur = Math.max(200, Math.round(((360 - cur) / 360) * 650));
        const settle = new Clutter.PropertyTransition({
            property_name: 'rotation-angle-z', duration: dur, progress_mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        settle.set_from(cur);
        settle.set_to(360);
        settle.connect('completed', () => {
            if (!this._destroyed && !this._spinning && this._btn?.icon_actor === icon) icon.rotation_angle_z = 0;
        });
        icon.add_transition('shoal-sync-settle', settle);
    }
    async _poll_rest(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active || !this._config) return;
        const [conn, err, comp] = await Promise.all([
            this._soup_json('GET', '/rest/system/connections', cancel),
            this._soup_json('GET', '/rest/system/error', cancel),
            this._soup_json('GET', '/rest/db/completion', cancel),
        ]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const online = conn !== null;
        const devs = Object.values(conn?.connections || {});
        if (online && devs.length > 0) this._paused = devs.every((d) => Boolean(d?.paused));
        const tot = online ? stc.extract_syncthing_total_bytes(conn) : null;
        const xfer = this._prev_total_bytes !== null && tot !== null && (tot - this._prev_total_bytes) >= 2048;
        this._prev_total_bytes = online ? tot : null;
        const sum = stc.summarize_syncthing_state(online, conn, err, this._config?.folders, comp, xfer);
        this._btn.set_summary(sum);
        this._sync_spin_animation(Boolean(sum.syncing));
        this._schedule_poll(sum.syncing ? 3000 : (online ? 10000 : 30000));
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        populate_syncthing_menu(menu, this._btn.summary, this._config, {
            extension: this._extension,
            settings: this._settings,
            drawer_key: 'syncthing',
            on_open_folder: (raw) => {
                const p = stc.expand_home_path(raw, GLib.get_home_dir());
                if (p) launch_uri_async(Gio.File.new_for_path(p).get_uri(), this._btn.cancel);
            },
            on_open_ui: () => launch_uri_async(this._config?.base_url, this._btn.cancel),
            paused: this._paused,
            on_rescan: () => this._soup_json('POST', '/rest/db/scan', this._btn.cancel).then((ok) => {
                if (ok !== null && !this._destroyed && !this._btn.cancel?.is_cancelled()) this._schedule_poll(1200);
            }),
            on_toggle_pause: () => {
                const next = !this._paused;
                this._soup_json('POST', next ? '/rest/system/pause' : '/rest/system/resume', this._btn.cancel)
                    .then((ok) => {
                        if (ok === null || this._destroyed || this._btn.cancel?.is_cancelled()) return;
                        this._paused = next;
                        this._schedule_poll(1000);
                    });
            },
            on_systemd: (op) => systemd_unit_action_async(false, 'syncthing.service', op, this._btn.cancel, () => {
                if (this._btn.cancel && !this._btn.cancel.is_cancelled() && !this._destroyed) {
                    this._schedule_poll(1200);
                }
            }),
        });
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = this._session = this._config = null;
    }
}
export function create_openclaw_popover(actor, on_submit, on_open) {
    const pop = new PopupMenu.PopupMenu(actor, 0.5, St.Side.TOP);
    pop.actor.add_style_class_name('panel-menu');
    Main.uiGroup.add_child(pop.actor);
    pop.actor.hide();
    const mgr = new PopupMenu.PopupMenuManager(actor);
    mgr.addMenu(pop);
    const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'shoal-oc-box' });
    const attn_btn = new St.Button({ style_class: 'shoal-oc-attn', x_expand: true, visible: false });
    attn_btn.connect('clicked', on_open);
    const row = new St.BoxLayout({ style_class: 'shoal-oc-row' });
    const entry = new St.Entry({ hint_text: 'Ask OpenClaw…', style_class: 'shoal-oc-entry', can_focus: true, x_expand: true });
    const entry_id = entry.clutter_text.connect('activate', on_submit);
    const send_btn = new St.Button({ label: '↵', style_class: 'shoal-oc-send' });
    send_btn.connect('clicked', on_submit);
    row.add_child(entry);
    row.add_child(send_btn);
    const foot = new St.BoxLayout({ style_class: 'shoal-oc-foot' });
    const foot_lbl = new St.Label({ text: '● Ready', style_class: 'shoal-oc-ok', x_expand: true });
    const open_btn = new St.Button({ label: 'Open UI ↗', style_class: 'shoal-oc-link' });
    open_btn.connect('clicked', on_open);
    foot.add_child(foot_lbl);
    foot.add_child(open_btn);
    for (const w of [attn_btn, row, foot]) box.add_child(w);
    pop.box.add_child(box);
    return { pop, mgr, attn_btn, entry, entry_id, foot_lbl };
}
export function sync_openclaw_popover(ui, s, dot) {
    if (!ui) return;
    const top = s.attention[0] ?? null;
    const r_top = top ? (top.body ? `${top.title}: ${top.body}` : top.title) : '';
    const reason = top ? r_top : (s.degraded || s.state === 'offline' ? s.body : '');
    ui.attn_btn.visible = Boolean(reason);
    if (reason) ui.attn_btn.set_label(`▲ ${reason.length > 72 ? `${reason.slice(0, 71)}…` : reason}`);
    const cls = s.state === 'offline' ? 'err' : (s.state === 'attention' || s.degraded ? 'warn' : 'ok');
    ui.foot_lbl.style_class = `shoal-oc-${cls}`;
    ui.foot_lbl.set_text(`${dot} ${s.state === 'idle' ? 'Ready' : s.title.replace('OpenClaw · ', '')}`);
}
