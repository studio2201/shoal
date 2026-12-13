// SPDX-License-Identifier: GPL-3.0-or-later
// The Shoal icon sizing, effects and suite colour preferences page.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import { format_rgba, parse_rgba, sync_color_across_suite } from './color.js';
import { BORDER_PRESETS } from './prefs_pages.js';
import { make_combo_row, make_spin_row, make_switch_row } from './rows.js';

const ICON_KEYS = ['icon-size', 'icon-opacity', 'icon-saturation', 'icon-brightness',
    'icon-contrast', 'attention-color-rgba', 'show-attention-badge'];

function preset_index(color) {
    return BORDER_PRESETS.findIndex(([, c]) => format_rgba(parse_rgba(c)) === color);
}

function add_size_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Icon Sizing &amp; Opacity',
        description: 'Control indicator dimensions and alpha blending in the GNOME top bar',
    });
    const [sz_row, sz_spin] = make_spin_row(
        'Icon Size Override (px, 0 = Auto)', 'Set 0 for automatic GNOME panel scaling, or 16–48 px for fixed size',
        settings.icon_size(), 0, 48, 2, (v) => {
            const cur = settings.icon_size();
            let next = v;
            if (v > 0 && v < 16) {
                next = cur >= 16 ? 0 : 16;
            }
            if (sz_spin.get_value_as_int() !== next) sz_spin.set_value(next);
            settings.set_icon_size(next);
        },
    );
    const [op_row, op_spin] = make_spin_row(
        'Icon Opacity (64–255)', 'Alpha opacity for top-bar indicator icons (255 = fully opaque)',
        settings.icon_opacity(), 64, 255, 5, (v) => settings.set_icon_opacity(v),
    );
    group.add(sz_row);
    group.add(op_row);
    page.add(group);
    return { sz_spin, op_spin };
}

function add_effects_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Monochrome Desaturation &amp; Contrast Effects',
        description: 'Apply real-time Clutter GPU shader effects to harmonize third-party app icons with your panel',
    });
    const [sat_row, sat_spin] = make_spin_row(
        'Desaturation Toward Monochrome (%)', '0% keeps original app colors; 100% renders full grayscale monochrome',
        Math.round(settings.icon_saturation() * 100), 0, 100, 5, (v) => settings.set_icon_saturation(v / 100),
    );
    const [bri_row, bri_spin] = make_spin_row(
        'Icon Brightness Shift (%)', 'Adjust indicator brightness (-100% darker to +100% brighter)',
        Math.round(settings.icon_brightness() * 100), -100, 100, 5, (v) => settings.set_icon_brightness(v / 100),
    );
    const [con_row, con_spin] = make_spin_row(
        'Icon Contrast Shift (%)', 'Adjust indicator contrast (-100% lower to +100% higher)',
        Math.round(settings.icon_contrast() * 100), -100, 100, 5, (v) => settings.set_icon_contrast(v / 100),
    );
    for (const r of [sat_row, bri_row, con_row]) group.add(r);
    page.add(group);
    return { sat_spin, bri_spin, con_spin };
}

function add_color_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Attention Accent &amp; Suite Color Sync',
        description: 'Customize the NeedsAttention indicator color and sync across all Studio 2201 extensions',
    });
    const color_row = new Adw.ActionRow({
        title: 'Attention Indicator Accent Color',
        subtitle: 'Custom RGBA color applied to symbolic indicators in NeedsAttention state',
    });
    const init_rgba = new Gdk.RGBA();
    if (!init_rgba.parse(settings.attention_color_rgba())) init_rgba.parse('rgb(255,0,0)');
    const color_btn = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({ with_alpha: true }), rgba: init_rgba, valign: Gtk.Align.CENTER,
    });
    color_row.add_suffix(color_btn);
    color_row.activatable_widget = color_btn;

    const sync_row = new Adw.ActionRow({
        title: 'Sync Color Across Suite',
        subtitle: 'Apply this accent color to all installed Studio 2201 extensions (Coral, Kelp, Reef, Seabed, Shoal)',
    });
    const sync_btn = new Gtk.Button({ label: 'Sync Suite Color', valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    color_btn.connect('notify::rgba', () => {
        const picked = color_btn.get_rgba();
        if (picked) settings.set_attention_color_rgba(picked.to_string());
        sync_btn.set_label('Sync Suite Color');
    });

    const preset_labels = [...BORDER_PRESETS.map(([label]) => label), 'Custom Color'];
    const init_idx = preset_index(settings.attention_color_rgba());
    const [preset_row, preset_combo] = make_combo_row(
        'Quick Color Presets', 'One-click presets matching Kelp, Reef, Coral, and Seabed',
        preset_labels, init_idx >= 0 ? init_idx : BORDER_PRESETS.length,
        (idx) => {
            if (idx >= 0 && idx < BORDER_PRESETS.length) {
                const css_color = BORDER_PRESETS[idx][1];
                const next_rgba = new Gdk.RGBA();
                settings.set_attention_color_rgba(css_color);
                if (next_rgba.parse(css_color)) color_btn.set_rgba(next_rgba);
                sync_btn.set_label('Sync Suite Color');
            }
        },
    );
    sync_btn.connect('clicked', () => {
        const count = sync_color_across_suite(settings.attention_color_rgba());
        sync_btn.set_label(`Synced (${count})`);
    });
    sync_row.add_suffix(sync_btn);
    sync_row.activatable_widget = sync_btn;
    const [badge_row, badge_sw] = make_switch_row(
        'Show Attention Dot Badge',
        'Display a static accent dot on indicators and the collapsed drawer when an app needs attention',
        settings.show_attention_badge(),
        (v) => settings.set_show_attention_badge(v),
    );
    for (const r of [badge_row, color_row, preset_row, sync_row]) group.add(r);
    page.add(group);
    return { badge_sw, color_btn, preset_combo };
}

function sync_icons_state(settings, widgets) {
    if (widgets.sz_spin.get_value_as_int() !== settings.icon_size()) {
        widgets.sz_spin.set_value(settings.icon_size());
    }
    if (widgets.op_spin.get_value_as_int() !== settings.icon_opacity()) {
        widgets.op_spin.set_value(settings.icon_opacity());
    }
    const sat_pct = Math.round(settings.icon_saturation() * 100);
    if (widgets.sat_spin.get_value_as_int() !== sat_pct) widgets.sat_spin.set_value(sat_pct);
    const bri_pct = Math.round(settings.icon_brightness() * 100);
    if (widgets.bri_spin.get_value_as_int() !== bri_pct) widgets.bri_spin.set_value(bri_pct);
    const con_pct = Math.round(settings.icon_contrast() * 100);
    if (widgets.con_spin.get_value_as_int() !== con_pct) widgets.con_spin.set_value(con_pct);
    if (widgets.badge_sw.active !== settings.show_attention_badge()) {
        widgets.badge_sw.active = settings.show_attention_badge();
    }
    const next_color = settings.attention_color_rgba();
    const next_rgba = new Gdk.RGBA();
    if (next_rgba.parse(next_color) && !widgets.color_btn.get_rgba().equal(next_rgba)) {
        widgets.color_btn.set_rgba(next_rgba);
    }
    const next_idx = preset_index(next_color);
    const target_idx = next_idx >= 0 ? next_idx : BORDER_PRESETS.length;
    if (widgets.preset_combo.selected !== target_idx) widgets.preset_combo.selected = target_idx;
}

export function build_icons_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({ title: 'Icons & Effects', icon_name: 'applications-graphics-symbolic' });
    const widgets = {
        ...add_size_group(page, settings),
        ...add_effects_group(page, settings),
        ...add_color_group(page, settings),
    };
    const sync_fx = () => sync_icons_state(settings, widgets);
    for (const k of ICON_KEYS) {
        signals.push([ext_settings, ext_settings.connect(`changed::${k}`, sync_fx)]);
    }
    return page;
}
