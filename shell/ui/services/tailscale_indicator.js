// SPDX-License-Identifier: GPL-3.0-or-later
// Optional Tailscale VPN top-bar indicator polling tailscaled LocalAPI over UNIX socket.

import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { format_tailscale_tooltip, parse_tailscale_status } from '../../../core/tray/service_parsers.js';
import { append_shoal_menu_items } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, http_unix_async } from './service_base.js';

const TS_SOCKET = '/run/tailscale/tailscaled.sock';
const TS_HOST = 'local-tailscaled.sock';

function copy_clipboard(text) {
    if (!text) return;
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text));
}

export class TailscaleIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._status = parse_tailscale_status(null);
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'tailscale',
            area_id: 'shoal-tailscale',
            title: 'Tailscale',
            icon_file: 'shoal-tailscale-symbolic.svg',
            fallback_icon: 'network-vpn-symbolic',
            default_summary: { ...format_tailscale_tooltip(null), needs_attention: false },
            is_enabled: (s) => s.show_tailscale_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => {
                this._status = parse_tailscale_status(null);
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
        const resp = await http_unix_async(TS_SOCKET, 'GET', '/localapi/v0/status', TS_HOST, null, cancel);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        let json = null;
        if (resp && resp.status >= 200 && resp.status < 300 && resp.body) {
            try {
                json = JSON.parse(resp.body);
            } catch (_err) {
                json = null;
            }
        }
        this._status = parse_tailscale_status(json);
        const tip = format_tailscale_tooltip(this._status);
        const needs_attention = this._status.state === 'NeedsLogin';
        this._btn.set_summary({ ...tip, needs_attention });
        this._btn.schedule_poll(this._status.connected ? 10000 : 30000, (c) => this._poll(c));
    }

    async _toggle_running(want_running) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        await http_unix_async(
            TS_SOCKET, 'PATCH', '/localapi/v0/prefs', TS_HOST,
            { WantRunning: Boolean(want_running), WantRunningSet: true }, cancel,
        );
        if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) {
            this._btn.schedule_poll(1000, (c) => this._poll(c));
        }
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const st = this._status;
        const tip = format_tailscale_tooltip(st);
        add_menu_item(menu, tip.title, null, false);
        if (st.self_ip) {
            const label = st.dns_name ? `${st.self_ip} · ${st.dns_name} (Copy IP)` : `${st.self_ip} (Copy IP)`;
            add_menu_item(menu, label, () => copy_clipboard(st.self_ip));
        }
        if (st.tailnet) add_menu_item(menu, `Tailnet: ${st.tailnet}`, null, false);
        if (st.exit_node) add_menu_item(menu, `Exit Node: ${st.exit_node}`, null, false);
        const peers_sub = new PopupMenu.PopupSubMenuMenuItem(`Peers (${st.peers.length})`);
        if (st.peers.length === 0) add_menu_item(peers_sub.menu, 'No peers discovered', null, false);
        for (const p of st.peers) {
            const dot = p.online ? '●' : '○';
            const lbl = p.ip ? `${dot} ${p.name} · ${p.ip}` : `${dot} ${p.name}`;
            add_menu_item(peers_sub.menu, lbl, () => copy_clipboard(p.ip || p.dns_name));
        }
        menu.addMenuItem(peers_sub);
        if (st.state !== 'offline') {
            add_menu_item(menu, st.connected ? 'Disconnect' : 'Connect', () => this._toggle_running(!st.connected));
        }
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        append_shoal_menu_items(menu, this._extension, this._settings, 'tailscale', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
