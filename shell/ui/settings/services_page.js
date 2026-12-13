// SPDX-License-Identifier: GPL-3.0-or-later
// Optional native service indicators and watched systemd units preferences page.

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { normalize_unit_name } from '../../../core/tray/service_parsers.js';
import { make_switch_row } from './rows.js';

const SERVICE_TOGGLES = Object.freeze([
    ['show-syncthing-indicator', 'show_syncthing_indicator', 'Show Syncthing Indicator',
        'Display native Syncthing status, synced folders, and service control actions'],
    ['show-sysupdate-indicator', 'show_sysupdate_indicator', 'Show OS Updates Indicator (sysupdate)',
        'Check systemd-sysupdated for OS updates, optional features, and staged reboots'],
    ['show-tailscale-indicator', 'show_tailscale_indicator', 'Show Tailscale VPN Indicator',
        'Monitor tailscaled status, copy IPs, browse peers, and toggle VPN connection'],
    ['show-podman-indicator', 'show_podman_indicator', 'Show Podman Containers Indicator',
        'Monitor and start, stop, or restart rootless and system Podman containers'],
    ['show-systemd-indicator', 'show_systemd_indicator', 'Show Systemd Units Monitor',
        'Watch selected user and system systemd units and control their state'],
    ['show-caffeine-indicator', 'show_caffeine_indicator', 'Show Caffeine Keep-Awake Indicator',
        'One-click top-bar inhibitor to keep display and system awake'],
    ['show-openclaw-indicator', 'show_openclaw_indicator', 'Show OpenClaw System Health Indicator',
        'Monitor local OpenClaw gateway status, 30-minute health checks, and service controls'],
    ['show-kelp-in-tray', 'show_kelp_in_tray', 'Integrate Kelp into Shoal Tray',
        'Adopt the Kelp auto-tiler top-bar icon into Shoal layout, compact spacing, and drawer'],
]);

function add_services_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Optional Native Service Indicators',
        description: 'Zero-subprocess top-bar indicators for local Linux services (all disabled by default)',
    });
    const switches = new Map();
    for (const [key, prop, title, subtitle] of SERVICE_TOGGLES) {
        const [row, sw] = make_switch_row(title, subtitle, settings[prop](), (v) => settings[`set_${prop}`](v));
        group.add(row);
        switches.set(key, [prop, sw]);
    }
    page.add(group);
    return switches;
}

function make_unit_row(unit, settings) {
    const row = new Adw.ActionRow({
        title: GLib.markup_escape_text(unit, -1),
        subtitle: 'Monitored on user &amp; system systemd buses',
    });
    const rm_btn = new Gtk.Button({ label: 'Remove', valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    rm_btn.connect('clicked', () => {
        settings.set_watched_systemd_units(settings.watched_systemd_units().filter((u) => u !== unit));
    });
    row.add_suffix(rm_btn);
    row.activatable_widget = rm_btn;
    return row;
}

function add_units_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Watched Systemd Units',
        description: 'Units monitored by the Systemd Monitor indicator across user and system buses',
    });
    const add_row = new Adw.ActionRow({
        title: 'Add Systemd Unit',
        subtitle: 'Enter a unit name (defaults to .service if omitted)',
    });
    const entry = new Gtk.Entry({
        placeholder_text: 'e.g. nginx.service', valign: Gtk.Align.CENTER, width_chars: 20,
    });
    const add_btn = new Gtk.Button({
        label: 'Add', valign: Gtk.Align.CENTER, css_classes: ['suggested-action', 'pill'],
    });
    const on_add = () => {
        const norm = normalize_unit_name(entry.get_text());
        if (!norm) return;
        const cur = settings.watched_systemd_units();
        if (!cur.includes(norm)) settings.set_watched_systemd_units([...cur, norm]);
        entry.set_text('');
    };
    add_btn.connect('clicked', on_add);
    entry.connect('activate', on_add);
    add_row.add_suffix(entry);
    add_row.add_suffix(add_btn);
    group.add(add_row);
    let rows = [];
    const rebuild_unit_rows = () => {
        for (const r of rows) group.remove(r);
        rows = [];
        const units = settings.watched_systemd_units();
        if (units.length === 0) {
            const empty_row = new Adw.ActionRow({
                title: 'No Watched Units',
                subtitle: 'Add a systemd unit above to monitor its state',
            });
            group.add(empty_row);
            rows.push(empty_row);
            return;
        }
        for (const unit of units) {
            const row = make_unit_row(unit, settings);
            group.add(row);
            rows.push(row);
        }
    };
    rebuild_unit_rows();
    page.add(group);
    return rebuild_unit_rows;
}

export function build_services_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({
        title: 'Services',
        icon_name: 'system-run-symbolic',
    });
    const switches = add_services_group(page, settings);
    const rebuild_units = add_units_group(page, settings);
    const sync_services = () => {
        for (const [prop, sw] of switches.values()) {
            const val = settings[prop]();
            if (sw.active !== val) sw.active = val;
        }
        rebuild_units();
    };
    for (const [key] of SERVICE_TOGGLES) {
        signals.push([ext_settings, ext_settings.connect(`changed::${key}`, sync_services)]);
    }
    signals.push([ext_settings, ext_settings.connect('changed::watched-systemd-units', sync_services)]);
    return page;
}
