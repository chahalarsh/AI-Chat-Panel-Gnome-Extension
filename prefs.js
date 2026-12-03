import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PROVIDERS} from './providers.js';

export default class AiChatPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings; // keep alive for the window's lifetime
        const cleanups = [];

        const page = new Adw.PreferencesPage({
            title: 'AI Chat',
            icon_name: 'chat-message-new-symbolic',
        });
        window.add(page);

        // ---- Provider -------------------------------------------------------
        const providerGroup = new Adw.PreferencesGroup({
            title: 'Provider',
            description: 'Picking a provider fills in its default base URL and model. You can edit both afterwards.',
        });
        page.add(providerGroup);

        const ids = Object.keys(PROVIDERS);
        const providerRow = new Adw.ComboRow({
            title: 'Provider',
            model: Gtk.StringList.new(ids.map(id => PROVIDERS[id].label)),
        });
        providerRow.selected = Math.max(0, ids.indexOf(settings.get_string('provider')));
        providerRow.connect('notify::selected', () => {
            const id = ids[providerRow.selected];
            if (settings.get_string('provider') === id)
                return;
            settings.set_string('provider', id);
            const preset = PROVIDERS[id];
            if (preset.baseUrl)
                settings.set_string('base-url', preset.baseUrl);
            if (preset.model)
                settings.set_string('model', preset.model);
        });
        providerGroup.add(providerRow);

        const baseUrlRow = new Adw.EntryRow({title: 'API base URL'});
        settings.bind('base-url', baseUrlRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        providerGroup.add(baseUrlRow);

        const modelRow = new Adw.EntryRow({title: 'Model name'});
        settings.bind('model', modelRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        providerGroup.add(modelRow);

        const keyRow = new Adw.PasswordEntryRow({title: 'API key (not needed for Ollama)'});
        settings.bind('api-key', keyRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        providerGroup.add(keyRow);

        const tokensRow = new Adw.SpinRow({
            title: 'Max reply tokens',
            subtitle: 'Only sent to Anthropic, where it is mandatory.',
            adjustment: new Gtk.Adjustment({
                lower: 64,
                upper: 32768,
                step_increment: 64,
                page_increment: 512,
                value: 2048,
            }),
        });
        settings.bind('max-tokens', tokensRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        providerGroup.add(tokensRow);

        // ---- System prompt ------------------------------------------------
        const promptGroup = new Adw.PreferencesGroup({title: 'System prompt'});
        page.add(promptGroup);

        const textView = new Gtk.TextView({
            wrap_mode: Gtk.WrapMode.WORD_CHAR,
            top_margin: 8,
            bottom_margin: 8,
            left_margin: 10,
            right_margin: 10,
        });
        const buffer = textView.get_buffer();
        buffer.set_text(settings.get_string('system-prompt'), -1);
        buffer.connect('changed', () => {
            settings.set_string(
                'system-prompt',
                buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false));
        });
        promptGroup.add(new Gtk.ScrolledWindow({
            child: textView,
            min_content_height: 110,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            css_classes: ['card'],
        }));

        // ---- Shortcut -----------------------------------------------------
        const shortcutGroup = new Adw.PreferencesGroup({title: 'Keyboard shortcut'});
        page.add(shortcutGroup);

        const shortcutRow = new Adw.ActionRow({
            title: 'Open chat',
            subtitle: 'Some combinations are reserved by GNOME and cannot be captured.',
        });
        const shortcutLabel = new Gtk.ShortcutLabel({
            accelerator: settings.get_strv('open-shortcut')[0] ?? '',
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        const changeButton = new Gtk.Button({label: 'Change...', valign: Gtk.Align.CENTER});
        shortcutRow.add_suffix(shortcutLabel);
        shortcutRow.add_suffix(changeButton);
        shortcutGroup.add(shortcutRow);

        const changedId = settings.connect('changed::open-shortcut', () => {
            shortcutLabel.accelerator = settings.get_strv('open-shortcut')[0] ?? '';
        });
        cleanups.push(() => settings.disconnect(changedId));

        changeButton.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'New shortcut',
                body: 'Press the key combination you want.\nEsc cancels, Backspace disables the shortcut.',
            });
            dialog.add_response('cancel', 'Cancel');

            const keys = new Gtk.EventControllerKey();
            keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            keys.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
                const mask = state & Gtk.accelerator_get_default_mod_mask();

                if (keyval === Gdk.KEY_Escape && !mask) {
                    dialog.close();
                    return Gdk.EVENT_STOP;
                }
                if (keyval === Gdk.KEY_BackSpace && !mask) {
                    settings.set_strv('open-shortcut', []);
                    dialog.close();
                    return Gdk.EVENT_STOP;
                }

                // Require a real modifier (Shift alone would break normal typing)
                // and ignore bare modifier presses while the user is still holding keys.
                const hasRealModifier = (mask & ~Gdk.ModifierType.SHIFT_MASK) !== 0;
                if (!hasRealModifier || !Gtk.accelerator_valid(keyval, mask))
                    return Gdk.EVENT_STOP;

                settings.set_strv('open-shortcut', [Gtk.accelerator_name(Gdk.keyval_to_lower(keyval), mask)]);
                dialog.close();
                return Gdk.EVENT_STOP;
            });
            dialog.add_controller(keys);
            dialog.present(window);
        });

        // ---- Heads-up ---------------------------------------------------------
        const noteGroup = new Adw.PreferencesGroup({
            title: 'About your API key',
            description: 'The key is stored in GSettings (dconf) as plain text in your user account, ' +
                'like most GNOME extensions do. Do not share your dconf database or screenshots of this page.',
        });
        page.add(noteGroup);

        window.connect('close-request', () => {
            cleanups.forEach(fn => fn());
            window._settings = null;
            return false;
        });
    }
}
