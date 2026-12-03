import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ChatClient, CancelledError} from './client.js';
import {markdownToPango} from './markdown.js';
import {PROVIDERS} from './providers.js';

const ICON = 'chat-message-new-symbolic';
const VERTICAL = Clutter.Orientation.VERTICAL;
const THINKING_FRAMES = ['Thinking', 'Thinking.', 'Thinking..', 'Thinking...'];

const ChatIndicator = GObject.registerClass(
class ChatIndicator extends PanelMenu.Button {
    _init(settings, openPrefs) {
        super._init(0.5, 'AI Chat');

        this._settings = settings;
        this._openPrefs = openPrefs;
        this._client = new ChatClient();
        this._messages = [];      // conversation history sent with every request
        this._busy = false;
        this._destroyed = false;
        this._generation = 0;     // bumped by Clear so stale async results are dropped
        this._stickToBottom = false;
        this._sources = new Set();   // pending GLib timeouts, removed in destroy()
        this._signals = [];          // [object, id] pairs, disconnected in destroy()

        this.add_child(new St.Icon({icon_name: ICON, style_class: 'system-status-icon'}));

        this._buildMenu();
        this._showHint();
        this._refreshHeader();

        this._signals.push([this.menu, this.menu.connect('open-state-changed', (_menu, open) => {
            if (!open)
                return;
            this._refreshHeader(); // the model may have been changed in prefs
            // Wait a moment so the menu is mapped before we grab focus.
            this._later(50, () => {
                this._input.clutter_text.grab_key_focus();
                this._scrollToEnd();
            });
        })]);
    }

    // ---- helpers ---------------------------------------------------------

    /** GLib timeout that is tracked, so destroy() can cancel it. */
    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            if (!this._destroyed)
                fn();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _readConfig() {
        const s = this._settings;
        return {
            provider: s.get_string('provider'),
            baseUrl: s.get_string('base-url'),
            apiKey: s.get_string('api-key'),
            model: s.get_string('model'),
            systemPrompt: s.get_string('system-prompt'),
            maxTokens: s.get_int('max-tokens'),
        };
    }

    _refreshHeader() {
        const provider = this._settings.get_string('provider');
        const model = this._settings.get_string('model');
        const name = PROVIDERS[provider]?.label ?? provider;
        this._modelLabel.set_text(model ? `${name} \u00B7 ${model}` : name);
    }

    // ---- UI construction ----------------------------------------------------

    /** Flat pill button with an icon and an optional text label. */
    _makeFlatButton(iconName, text, accessibleName, onClick) {
        const box = new St.BoxLayout({style_class: 'ai-chat-flat-content'});
        box.add_child(new St.Icon({
            icon_name: iconName,
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        if (text) {
            box.add_child(new St.Label({
                text,
                style_class: 'ai-chat-flat-label',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        const button = new St.Button({
            child: box,
            style_class: 'ai-chat-flat',
            accessible_name: accessibleName,
            can_focus: true,
        });
        button.connect('clicked', onClick);
        return button;
    }

    _buildMenu() {
        const content = new St.BoxLayout({orientation: VERTICAL, style_class: 'ai-chat-content', x_expand: true});

        // ---- Header: title + model, Clear and Settings buttons
        const header = new St.BoxLayout({style_class: 'ai-chat-header', x_expand: true});
        const titles = new St.BoxLayout({
            orientation: VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titles.add_child(new St.Label({text: 'AI Chat', style_class: 'ai-chat-title'}));
        this._modelLabel = new St.Label({text: '', style_class: 'ai-chat-model'});
        this._modelLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        titles.add_child(this._modelLabel);
        header.add_child(titles);
        header.add_child(this._makeFlatButton('user-trash-symbolic', 'Clear', 'Clear chat', () => this._clear()));
        header.add_child(this._makeFlatButton('emblem-system-symbolic', null, 'Settings', () => {
            this.menu.close();
            this._openPrefs();
        }));
        content.add_child(header);

        // ---- Scrollable history
        this._scroll = new St.ScrollView({
            style_class: 'ai-chat-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._history = new St.BoxLayout({orientation: VERTICAL, style_class: 'ai-chat-history'});
        this._scroll.set_child(this._history);
        content.add_child(this._scroll);

        // Auto-scroll: the adjustment's "upper" grows after the *next* layout pass,
        // so we react to that instead of scrolling immediately (which lands one line short).
        this._adjustment = this._scroll.vadjustment ?? this._scroll.vscroll?.adjustment;
        if (this._adjustment) {
            this._signals.push([this._adjustment, this._adjustment.connect('notify::upper', () => {
                if (this._stickToBottom)
                    this._scrollToEnd();
            })]);
        }

        // ---- Input row: multi-line entry + round send button
        const inputRow = new St.BoxLayout({style_class: 'ai-chat-input-row', x_expand: true});

        this._input = new St.Entry({
            style_class: 'ai-chat-input',
            hint_text: 'Message...',
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        const ct = this._input.clutter_text;
        ct.single_line_mode = false;
        ct.activatable = false;
        ct.line_wrap = true;
        ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._signals.push([ct, ct.connect('key-press-event', (_actor, event) => {
            const sym = event.get_key_symbol();
            if (sym !== Clutter.KEY_Return && sym !== Clutter.KEY_KP_Enter)
                return Clutter.EVENT_PROPAGATE;

            if (event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
                // Insert the newline ourselves so behaviour doesn't depend on
                // how Clutter.Text treats Shift+Return.
                const text = ct.get_text();
                const pos = ct.get_cursor_position(); // -1 means "at the end"
                const at = pos < 0 ? text.length : pos;
                ct.insert_text('\n', at);
                ct.set_cursor_position(at + 1);
            } else {
                this._send().catch(e => console.error(`ai-chat: ${e}`));
            }
            return Clutter.EVENT_STOP;
        })]);
        inputRow.add_child(this._input);

        // The send button turns into a stop button while a reply streams.
        this._sendIcon = new St.Icon({
            icon_name: 'go-up-symbolic',
            icon_size: 16,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._sendButton = new St.Button({
            child: this._sendIcon,
            style_class: 'ai-chat-send',
            accessible_name: 'Send',
            can_focus: true,
            y_align: Clutter.ActorAlign.END,
        });
        this._sendButton.connect('clicked', () => {
            this._send().catch(e => console.error(`ai-chat: ${e}`));
        });
        inputRow.add_child(this._sendButton);
        content.add_child(inputRow);

        // Non-reactive menu item so clicks inside the chat don't close the menu.
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_child(content);
        this.menu.addMenuItem(item);
    }

    _showHint() {
        const hint = new St.BoxLayout({
            orientation: VERTICAL,
            style_class: 'ai-chat-hint',
            x_expand: true,
        });
        const center = {x_align: Clutter.ActorAlign.CENTER};
        hint.add_child(new St.Icon({icon_name: ICON, icon_size: 40, style_class: 'ai-chat-hint-icon', ...center}));
        hint.add_child(new St.Label({text: 'How can I help?', style_class: 'ai-chat-hint-title', ...center}));
        hint.add_child(new St.Label({
            text: 'Enter sends \u00B7 Shift+Enter adds a newline',
            style_class: 'ai-chat-hint-sub',
            ...center,
        }));
        this._hint = hint;
        this._history.add_child(hint);
    }

    _clearHint() {
        this._hint?.destroy();
        this._hint = null;
    }

    _scrollToEnd() {
        if (!this._adjustment)
            return;
        this._adjustment.value = this._adjustment.upper - this._adjustment.page_size;
    }

    _setBusy(busy) {
        this._busy = busy;
        this._sendIcon.icon_name = busy ? 'media-playback-stop-symbolic' : 'go-up-symbolic';
        this._sendButton.accessible_name = busy ? 'Stop' : 'Send';
        if (busy)
            this._sendButton.add_style_class_name('ai-chat-send-busy');
        else
            this._sendButton.remove_style_class_name('ai-chat-send-busy');
    }

    /**
     * Add a chat bubble. kind: 'user' | 'assistant' | 'error'.
     * Returns {row, text, setText, setPlaceholder}.
     */
    _addBubble(kind, text) {
        const row = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        const bubble = new St.BoxLayout({
            orientation: VERTICAL,
            style_class: `ai-chat-bubble ai-chat-${kind}`,
            x_align: kind === 'user' ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
        });
        const label = new St.Label({text: text || '', style_class: 'ai-chat-text'});
        label.clutter_text.line_wrap = true;
        label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        bubble.add_child(label);
        row.add_child(bubble);

        const entry = {
            row,
            text,
            // Shown (dimmed) until the first real token arrives.
            setPlaceholder(t) {
                label.add_style_class_name('ai-chat-placeholder');
                label.clutter_text.set_text(t);
            },
            setText(t) {
                this.text = t;
                label.remove_style_class_name('ai-chat-placeholder');
                if (kind !== 'assistant') {
                    label.clutter_text.set_text(t);
                    return;
                }
                // Render Markdown. If odd nesting yields invalid Pango markup,
                // fall back to plain text instead of showing nothing.
                try {
                    const markup = markdownToPango(t);
                    Pango.parse_markup(markup, -1, '\0'); // throws if invalid
                    label.clutter_text.set_markup(markup);
                } catch {
                    label.clutter_text.set_text(t);
                }
            },
        };

        if (kind === 'assistant') {
            // Copy-to-clipboard button on every reply
            const icon = new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 13});
            const copy = new St.Button({
                child: icon,
                style_class: 'ai-chat-copy',
                accessible_name: 'Copy reply',
                can_focus: true,
                x_align: Clutter.ActorAlign.START,
            });
            let alive = true;
            row.connect('destroy', () => {
                alive = false;
            });
            copy.connect('clicked', () => {
                if (!entry.text)
                    return;
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, entry.text);
                icon.icon_name = 'object-select-symbolic'; // brief "copied" feedback
                this._later(1500, () => {
                    if (alive)
                        icon.icon_name = 'edit-copy-symbolic';
                });
            });
            bubble.add_child(copy);
        } else if (text) {
            entry.setText(text);
        }

        this._history.add_child(row);
        return entry;
    }

    // ---- behaviour ------------------------------------------------------------

    _clear() {
        this._generation++;       // any in-flight request becomes stale
        this._client.cancel();
        this._messages = [];
        this._history.destroy_all_children();
        this._hint = null;
        this._showHint();
        this._setBusy(false);
    }

    async _send() {
        // The Send button doubles as Stop while a reply is streaming.
        if (this._busy) {
            this._client.cancel();
            return;
        }

        const text = this._input.get_text().trim();
        if (!text)
            return;

        this._input.set_text('');
        this._clearHint();
        this._messages.push({role: 'user', content: text});
        this._addBubble('user', text);
        const bubble = this._addBubble('assistant', '');

        const gen = this._generation;
        this._stickToBottom = true;
        this._setBusy(true);

        // Animated "Thinking..." until the first token arrives.
        let frame = 0;
        const tick = () => {
            if (this._destroyed || gen !== this._generation || !this._busy || bubble.text)
                return;
            bubble.setPlaceholder(THINKING_FRAMES[frame++ % THINKING_FRAMES.length]);
            this._later(350, tick);
        };
        tick();

        let reply = '';
        let failure = null;
        try {
            await this._client.stream(this._readConfig(), this._messages.slice(), delta => {
                if (this._destroyed || gen !== this._generation)
                    return;
                reply += delta;
                bubble.setText(reply);
            });
        } catch (e) {
            if (!(e instanceof CancelledError))
                failure = e?.message ?? String(e);
        }

        // Chat was cleared or the extension disabled while we were waiting.
        if (this._destroyed || gen !== this._generation)
            return;

        if (reply)
            this._messages.push({role: 'assistant', content: reply}); // keep partial replies too
        else
            bubble.row.destroy();

        if (failure)
            this._addBubble('error', `\u26A0 ${failure}`);

        this._setBusy(false);
        // Let the final layout pass scroll us down, then stop forcing it.
        this._later(200, () => {
            this._stickToBottom = false;
        });
    }

    destroy() {
        this._destroyed = true;
        this._generation++;
        this._client.destroy(); // cancels the request and aborts the Soup session

        for (const id of this._sources)
            GLib.Source.remove(id);
        this._sources.clear();

        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];

        this._settings = null;
        this._openPrefs = null;
        super.destroy();
    }
});

export default class AiChatExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._indicator = new ChatIndicator(this._settings, () => this.openPreferences());
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');

        Main.wm.addKeybinding(
            'open-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._indicator?.menu.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('open-shortcut');
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
