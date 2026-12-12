// SPDX-License-Identifier: GPL-3.0-or-later
// The Shoal tray placement and mouse action preferences page.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { MIDDLE_CLICK_ACTIONS, TRAY_POSITIONS } from '../../../core/ui/settings/gsettings.js';
import { make_combo_row, make_spin_row, make_switch_row } from './rows.js';

const TRAY_KEYS = [
    'tray-pos', 'tray-order', 'compact-mode', 'legacy-tray-enabled',
    'middle-click-action', 'scroll-enabled', 'show-settings-in-menu',
];

function add_panel_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Top Bar Placement &amp; Spacing',
        description: 'Choose where Shoal anchors application indicators in the GNOME Shell top bar',
    });
    const pos_labels = ['Right Box — Near Quick Settings (Default)', 'Center Box — Near Clock',
        'Left Box — Near Activities'];
    const [pos_row, pos_combo] = make_combo_row(
        'Top Bar Position', 'Panel area where StatusNotifier and AppIndicator icons are placed',
        pos_labels, TRAY_POSITIONS.indexOf(settings.tray_pos()),
        (idx) => {
            if (idx >= 0 && idx < TRAY_POSITIONS.length) {
                settings.set_tray_pos(TRAY_POSITIONS[idx]);
            }
        },
    );
    const [ord_row, ord_spin] = make_spin_row(
        'Top Bar Order Index', 'Relative placement order within the chosen top-bar box (0–10)',
        settings.tray_order(), 0, 10, 1, (v) => settings.set_tray_order(v),
    );
    const [cmp_row, cmp_sw] = make_switch_row(
        'Compact Indicator Spacing', 'Tighten horizontal padding between top-bar tray icons',
        settings.compact_mode(), (v) => settings.set_compact_mode(v),
    );
    const [leg_row, leg_sw] = make_switch_row(
        'Enable Legacy XWayland System Tray', 'Embed legacy X11/XWayland system tray icons via Shell.TrayManager',
        settings.legacy_tray_enabled(), (v) => settings.set_legacy_tray_enabled(v),
    );
    for (const r of [pos_row, ord_row, cmp_row, leg_row]) group.add(r);
    page.add(group);
    return { pos_combo, ord_spin, cmp_sw, leg_sw };
}

function add_actions_group(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Mouse Actions &amp; Menu Shortcuts',
        description: 'Configure middle-click activation, scroll wheel forwarding, and menu shortcuts',
    });
    const mid_labels = [
        'Secondary Activate App Action (Default)',
        'Open Context Menu',
        'Disabled (Do Nothing)',
    ];
    const [mid_row, mid_combo] = make_combo_row(
        'Middle-Click Action', 'Behavior when middle-clicking a tray indicator in the top bar',
        mid_labels, MIDDLE_CLICK_ACTIONS.indexOf(settings.middle_click_action()),
        (idx) => {
            if (idx >= 0 && idx < MIDDLE_CLICK_ACTIONS.length) {
                settings.set_middle_click_action(MIDDLE_CLICK_ACTIONS[idx]);
            }
        },
    );
    const [scr_row, scr_sw] = make_switch_row(
        'Forward Scroll Wheel Events', 'Send mouse-wheel scroll deltas (e.g. volume or zoom) to the tray application',
        settings.scroll_enabled(), (v) => settings.set_scroll_enabled(v),
    );
    const [men_row, men_sw] = make_switch_row(
        'Show "Shoal Settings &amp; About…" in Tray Menus',
        'Append a quick shortcut to open Shoal Preferences from any indicator menu',
        settings.show_settings_in_menu(), (v) => settings.set_show_settings_in_menu(v),
    );
    for (const r of [mid_row, scr_row, men_row]) group.add(r);
    const reset_row = new Adw.ActionRow({
        title: 'Reset to Shoal Defaults',
        subtitle: 'Restore Right Box placement, compact spacing, full-color icons, and default mouse actions',
    });
    const reset_btn = new Gtk.Button({
        label: 'Reset Defaults', valign: Gtk.Align.CENTER, css_classes: ['destructive-action', 'pill'],
    });
    reset_btn.connect('clicked', () => settings.reset_defaults());
    reset_row.add_suffix(reset_btn);
    reset_row.activatable_widget = reset_btn;
    group.add(reset_row);
    page.add(group);
    return { mid_combo, scr_sw, men_sw };
}

function sync_tray_state(settings, widgets) {
    const p_idx = Math.max(0, TRAY_POSITIONS.indexOf(settings.tray_pos()));
    if (widgets.pos_combo.selected !== p_idx) widgets.pos_combo.selected = p_idx;
    if (widgets.ord_spin.get_value_as_int() !== settings.tray_order()) {
        widgets.ord_spin.set_value(settings.tray_order());
    }
    if (widgets.cmp_sw.active !== settings.compact_mode()) widgets.cmp_sw.active = settings.compact_mode();
    if (widgets.leg_sw.active !== settings.legacy_tray_enabled()) {
        widgets.leg_sw.active = settings.legacy_tray_enabled();
    }
    const m_idx = Math.max(0, MIDDLE_CLICK_ACTIONS.indexOf(settings.middle_click_action()));
    if (widgets.mid_combo.selected !== m_idx) widgets.mid_combo.selected = m_idx;
    if (widgets.scr_sw.active !== settings.scroll_enabled()) widgets.scr_sw.active = settings.scroll_enabled();
    if (widgets.men_sw.active !== settings.show_settings_in_menu()) {
        widgets.men_sw.active = settings.show_settings_in_menu();
    }
}

export function build_tray_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({ title: 'Tray & Panel', icon_name: 'preferences-system-symbolic' });
    const widgets = { ...add_panel_group(page, settings), ...add_actions_group(page, settings) };
    const sync_tray = () => sync_tray_state(settings, widgets);
    for (const k of TRAY_KEYS) {
        if (ext_settings.settings_schema?.has_key(k)) {
            signals.push([ext_settings, ext_settings.connect(`changed::${k}`, sync_tray)]);
        }
    }
    return page;
}
