// SPDX-License-Identifier: GPL-3.0-or-later
// Optional Tailscale VPN top-bar indicator polling tailscaled LocalAPI over UNIX socket.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { format_tailscale_tooltip, parse_tailscale_status } from '../../../core/tray/service_parsers.js';
import * as stc from '../../../core/tray/syncthing_client.js';
import { append_shoal_menu_items, disconnect_signal, launch_uri_async } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, http_unix_async, systemd_unit_action_async } from './service_base.js';
const OPENCLAW_URL = 'http://127.0.0.1:18789';
const OPENCLAW_HEALTH = `${OPENCLAW_URL}/health`;
const OPENCLAW_DECODER = new TextDecoder('utf-8');
const OPENCLAW_ENCODER = new TextEncoder();
const TS_SOCKET = '/run/tailscale/tailscaled.sock';
const TS_HOST = 'local-tailscaled.sock';
const oc_path = (...parts) => GLib.build_filenamev([GLib.get_home_dir(), '.openclaw', ...parts]);
function copy_clipboard(text) { if (text) St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text)); }
function safe_json(raw) {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_err) {
        return null;
    }
}
class WrappedIndicator {
    constructor(settings, extension) { [this._settings, this._extension, this._destroyed] = [settings, extension, false]; }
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

export class TailscaleIndicator extends WrappedIndicator {
    constructor(settings, extension, extras = {}) {
        super(settings, extension);
        this._status = parse_tailscale_status(null);
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'tailscale', area_id: 'shoal-tailscale', title: 'Tailscale',
            icon_file: 'shoal-tailscale-symbolic.svg', fallback_icon: 'network-vpn-symbolic',
            default_summary: { ...format_tailscale_tooltip(null), needs_attention: false },
            is_enabled: (s) => s.show_tailscale_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => (this._status = parse_tailscale_status(null)),
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }
    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const resp = await http_unix_async(TS_SOCKET, 'GET', '/localapi/v0/status', TS_HOST, null, cancel);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const ok = resp && resp.status >= 200 && resp.status < 300;
        this._status = parse_tailscale_status(ok ? safe_json(resp.body) : null);
        const tip = format_tailscale_tooltip(this._status);
        this._btn.set_summary({ ...tip, needs_attention: this._status.state === 'NeedsLogin' });
        this._btn.schedule_poll(this._status.connected ? 10000 : 30000, (c) => this._poll(c));
    }
    async _toggle_running(want_running) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        await http_unix_async(TS_SOCKET, 'PATCH', '/localapi/v0/prefs', TS_HOST,
            { WantRunning: Boolean(want_running), WantRunningSet: true }, cancel);
        if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) this._btn.schedule_poll(1000, (c) => this._poll(c));
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const st = this._status;
        add_menu_item(menu, format_tailscale_tooltip(st).title, null, false);
        if (st.self_ip) {
            const label = st.dns_name ? `${st.self_ip} · ${st.dns_name} (Copy IP)` : `${st.self_ip} (Copy IP)`;
            add_menu_item(menu, label, () => copy_clipboard(st.self_ip));
        }
        if (st.tailnet) add_menu_item(menu, `Tailnet: ${st.tailnet}`, null, false);
        if (st.exit_node) add_menu_item(menu, `Exit Node: ${st.exit_node}`, null, false);
        const peers_sub = new PopupMenu.PopupSubMenuMenuItem(`Peers (${st.peers.length})`);
        if (st.peers.length === 0) add_menu_item(peers_sub.menu, 'No peers discovered', null, false);
        for (const p of st.peers) {
            const lbl = `${p.online ? '●' : '○'} ${p.name}${p.ip ? ` · ${p.ip}` : ''}`;
            add_menu_item(peers_sub.menu, lbl, () => copy_clipboard(p.ip || p.dns_name));
        }
        menu.addMenuItem(peers_sub);
        if (st.state !== 'offline') {
            add_menu_item(menu, st.connected ? 'Disconnect' : 'Connect', () => this._toggle_running(!st.connected));
        }
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        append_shoal_menu_items(menu, this._extension, this._settings, 'tailscale', true);
    }
}

export class OpenClawIndicator extends WrappedIndicator {
    constructor(settings, extension, extras = {}) {
        super(settings, extension);
        this._session = this._ws_mon = this._health = this._notif = this._seen_notif_id = this._dashboard_url = null;
        this._ws_mon_id = 0;
        this._gateway_up = this._seeded_notifs = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'openclaw', area_id: 'shoal-openclaw', title: 'OpenClaw',
            icon_file: 'shoal-openclaw-symbolic.svg', fallback_icon: 'utilities-system-monitor-symbolic',
            default_summary: stc.summarize_openclaw_state(false, null, null),
            is_enabled: (s) => s.show_openclaw_indicator(),
            on_init: () => this._start(),
            on_teardown: () => this._stop(),
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }
    _start() {
        this._session = new Soup.Session({ timeout: 5 });
        try {
            this._ws_mon = Gio.File.new_for_path(oc_path('workspace')).monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._ws_mon_id = this._ws_mon.connect('changed', (_m, file) => {
                const n = file?.get_basename();
                if ((n === 'notifications.json' || n === 'health-status.json') && !this._destroyed && this._btn.active) {
                    this._btn.schedule_poll(250, (c) => this._poll(c));
                }
            });
        } catch (_err) {
            this._ws_mon = null;
        }
        this._poll(this._btn.cancel);
    }
    _stop() {
        disconnect_signal(this._ws_mon, this._ws_mon_id);
        this._ws_mon_id = 0;
        this._ws_mon?.cancel();
        this._session?.abort();
        this._ws_mon = this._session = this._health = this._notif = this._seen_notif_id = this._dashboard_url = null;
        this._gateway_up = this._seeded_notifs = false;
    }
    _probe_gateway(cancel) {
        return new Promise((resolve) => {
            const msg = !cancel?.is_cancelled() && !this._destroyed ? Soup.Message.new('GET', OPENCLAW_HEALTH) : null;
            if (!this._session || !msg) return resolve(false);
            return this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancel, (sess, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(false);
                try {
                    const bytes = sess.send_and_read_finish(res);
                    const ok = msg.get_status() >= 200 && msg.get_status() < 300 && bytes;
                    return resolve(Boolean(ok && safe_json(OPENCLAW_DECODER.decode(bytes.get_data()))?.ok === true));
                } catch (_err) {
                    return resolve(false);
                }
            });
        });
    }
    _read_oc_json(parts, parser, cancel) {
        return new Promise((resolve) => {
            if (!cancel || cancel.is_cancelled() || this._destroyed) return resolve(null);
            Gio.File.new_for_path(oc_path(...parts)).load_contents_async(cancel, (file, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(null);
                try {
                    const [ok, bytes] = file.load_contents_finish(res);
                    return resolve(ok && bytes ? parser(OPENCLAW_DECODER.decode(bytes)) : null);
                } catch (_err) {
                    return resolve(null);
                }
            });
        });
    }
    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const [up, health, notif, dash_url] = await Promise.all([
            this._probe_gateway(cancel),
            this._read_oc_json(['workspace', 'health-status.json'], stc.parse_openclaw_health, cancel),
            this._read_oc_json(['workspace', 'notifications.json'], stc.parse_openclaw_notifications, cancel),
            this._read_oc_json(['openclaw.json'], stc.resolve_openclaw_dashboard_url, cancel),
        ]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        [this._gateway_up, this._health, this._notif, this._dashboard_url] = [up, health, notif, dash_url];
        const top = notif?.items?.[0] ?? null;
        if (this._seeded_notifs && notif?.unread > 0 && top?.id && top.id !== this._seen_notif_id) {
            Main.notify(top.title || 'OpenClaw', top.body || 'New notification');
        }
        if (top?.id) this._seen_notif_id = top.id;
        this._seeded_notifs = true;
        this._btn.set_summary(stc.summarize_openclaw_state(up, health, notif));
        this._btn.schedule_poll(up ? 30000 : 60000, (c) => this._poll(c));
    }
    _mark_read() {
        if (!this._notif || this._notif.unread <= 0 || this._destroyed) return;
        const payload = { version: 1, unread: 0, updated_at: this._notif.updated_at, items: this._notif.items };
        this._notif = { ...this._notif, unread: 0 };
        this._btn.set_summary(stc.summarize_openclaw_state(this._gateway_up, this._health, this._notif));
        const raw = OPENCLAW_ENCODER.encode(`${JSON.stringify(payload, null, 2)}\n`);
        Gio.File.new_for_path(oc_path('workspace', 'notifications.json')).replace_contents_async(
            raw, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, this._btn.cancel, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (_err) {
                    return;
                }
            });
    }
    _service_action(verb) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        systemd_unit_action_async(false, 'openclaw-gateway.service', verb, cancel, () => {
            if (!cancel.is_cancelled() && this._btn.active) this._btn.schedule_poll(1500, (c) => this._poll(c));
        });
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, s.title, null, false);
        if (s.body) add_menu_item(menu, s.body, null, false);
        if (s.model) add_menu_item(menu, `Model: ${s.model}`, null, false);
        if (s.updated_at) add_menu_item(menu, `Updated: ${s.updated_at}`, null, false);
        if (s.notifications.length > 0) {
            const hdr = s.unread > 0 ? `Notifications (${s.unread} unread)` : `Notifications (${s.notifications.length})`;
            const nsub = new PopupMenu.PopupSubMenuMenuItem(hdr);
            for (const n of s.notifications) {
                add_menu_item(nsub.menu, n.body ? `${n.title}: ${n.body}` : n.title, () => this._open_dashboard());
            }
            menu.addMenuItem(nsub);
        }
        if (s.unread > 0) add_menu_item(menu, 'Mark Notifications Read', () => this._mark_read());
        if (s.checks.length > 0) {
            const sub = new PopupMenu.PopupSubMenuMenuItem(`Health Checks (${s.checks.length})`);
            for (const c of s.checks) {
                const glyph = c.status === 'critical' ? '✕' : (c.status === 'warn' ? '▲' : '●');
                add_menu_item(sub.menu, c.detail ? `${glyph} ${c.name} · ${c.detail}` : `${glyph} ${c.name}`, null, false);
            }
            menu.addMenuItem(sub);
        }
        add_menu_item(menu, 'Open OpenClaw Dashboard', () => this._open_dashboard());
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        if (s.state !== 'offline') {
            add_menu_item(menu, 'Restart OpenClaw', () => this._service_action('RestartUnit'));
            add_menu_item(menu, 'Stop OpenClaw', () => this._service_action('StopUnit'));
        } else add_menu_item(menu, 'Start OpenClaw', () => this._service_action('StartUnit'));
        append_shoal_menu_items(menu, this._extension, this._settings, 'openclaw', true);
    }
    _open_dashboard() {
        this._mark_read();
        launch_uri_async(this._dashboard_url || `${OPENCLAW_URL}/`, this._btn.cancel);
    }
}
