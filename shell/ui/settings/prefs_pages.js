// SPDX-License-Identifier: GPL-3.0-or-later
// Libadwaita Preferences About & Support page and color preset definitions for Tray.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

export const BORDER_PRESETS = Object.freeze([
    Object.freeze(['Gruvbox Amber', 'rgb(251,184,108)']),
    Object.freeze(['Tile Emerald', 'rgb(46,194,126)']),
    Object.freeze(['Ocean Cyan', 'rgb(106,215,225)']),
    Object.freeze(['Grid Red', 'rgb(255,0,0)']),
]);

function add_link_row(group, title, subtitle, button_label, url, fallback_url = null) {
    const row = new Adw.ActionRow({ title, subtitle });
    const btn = new Gtk.Button({ label: button_label, valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    btn.connect('clicked', () => {
        const win = btn.get_root();
        const launcher = new Gtk.UriLauncher({ uri: url });
        launcher.launch(win, null, (_l, res) => {
            try {
                launcher.launch_finish(res);
            } catch (err) {
                console.warn('[tray] URI launch failed:', err);
                if (fallback_url) new Gtk.UriLauncher({ uri: fallback_url }).launch(win, null, null);
            }
        });
    });
    row.add_suffix(btn);
    row.activatable_widget = btn;
    group.add(row);
}

function add_header_group(page, version_name) {
    const header_group = new Adw.PreferencesGroup({
        title: 'Tray — Wayland-Native AppIndicator &amp; System Tray for GNOME 51',
        description: 'Zero-subprocess KStatusNotifierItem, Ayatana AppIndicator, DBusMenu, and XWayland legacy ' +
            'system tray integration designed to pair with Tile and Dock.',
    });
    const ver_row = new Adw.ActionRow({
        title: 'Tray Release Version',
        subtitle: 'Zero-subprocess, zero-telemetry StatusNotifierWatcher extension for GNOME Shell',
    });
    const clean_ver = String(version_name || '1.13.0').replace(/^v/, '');
    ver_row.add_suffix(new Gtk.Label({
        label: `v${clean_ver}`, valign: Gtk.Align.CENTER, css_classes: ['monospace'],
    }));
    header_group.add(ver_row);
    const lic_row = new Adw.ActionRow({
        title: 'Open-Source License',
        subtitle: 'Derived from Ubuntu AppIndicator Support (rgcjonas, Canonical Ltd., &amp; contributors)',
    });
    lic_row.add_suffix(new Gtk.Label({
        label: 'GPL-3.0-or-later', valign: Gtk.Align.CENTER, css_classes: ['monospace'],
    }));
    header_group.add(lic_row);
    page.add(header_group);
}

function add_support_group(page) {
    const support_group = new Adw.PreferencesGroup({
        title: 'Support &amp; Community',
        description: 'If Tray improves your daily workflow alongside Tile and Dock, starring the repository or ' +
            'sponsoring development helps keep GNOME 51 support fast and rock-solid.',
    });
    add_link_row(
        support_group,
        'Star Tray on GitHub',
        'Star studio2201/tray to help other GNOME &amp; Linux users discover Tray',
        'Star on GitHub',
        'https://github.com/studio2201/tray',
    );
    add_link_row(
        support_group,
        'Tuition, Not Coffee — Help send my daughter to college',
        "Skip the coffee — 100% of sponsorships go toward my daughter's college &amp; future fund",
        'Tuition, Not Coffee',
        'https://ubermetroid.github.io/tuition-not-coffee',
        'https://github.com/studio2201/tray',
    );
    add_link_row(
        support_group,
        'Project Website &amp; Documentation',
        'Explore the Tray feature guide, Tile + Dock integration overview, and configuration reference',
        'Open Website',
        'https://studio2201.github.io/tray/',
    );
    add_link_row(
        support_group,
        'Report an Issue or Request a Feature',
        'Found a bug or have a feature request? Open an issue on GitHub',
        'Report Issue',
        'https://github.com/studio2201/tray/issues',
    );
    page.add(support_group);
}

export function build_about_page(version_name = 'v1.13.0') {
    const page = new Adw.PreferencesPage({
        title: 'About & Support',
        icon_name: 'help-about-symbolic',
    });
    add_header_group(page, version_name);
    add_support_group(page);
    return page;
}
