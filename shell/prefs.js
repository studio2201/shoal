// SPDX-License-Identifier: GPL-3.0-or-later
// Multi-tab GTK4 / Libadwaita preferences UI for Shoal tray placement and icon effects.

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ExtensionSettings } from '../core/ui/settings/gsettings.js';
import { build_icons_page } from './ui/settings/icons_page.js';
import { build_about_page } from './ui/settings/prefs_pages.js';
import { build_services_page } from './ui/settings/services_page.js';
import { build_tray_page } from './ui/settings/tray_page.js';

export default class ShoalPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const ext_settings = this.getSettings();
        const settings = new ExtensionSettings(ext_settings);
        const signals = [];
        window.set_default_size(760, 680);
        window.add(build_tray_page(ext_settings, settings, signals));
        window.add(build_icons_page(ext_settings, settings, signals));
        window.add(build_services_page(ext_settings, settings, signals));
        window.add(build_about_page(this.metadata?.['version-name']));
        const cleanup = () => {
            for (const [obj, sig] of signals) obj.disconnect(sig);
            signals.length = 0;
            settings.destroy();
        };
        window.connect('close-request', () => {
            cleanup();
            return false;
        });
        window.connect('destroy', cleanup);
    }
}
