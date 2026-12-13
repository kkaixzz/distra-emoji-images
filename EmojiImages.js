/*
 * Emoji Images for Distra (single-file plugin).
 *
 * Distra installs a plugin whose URL ends in .js as a single-file plugin: it
 * downloads this file, evaluates it, and expects it to call
 * window.enmity.plugins.registerPlugin(plugin) exactly once. It reads the
 * display data (the plugin title, description and version) straight from the
 * source text, so those three fields are plain string literals and come first
 * in the file. Do not write them anywhere above the plugin object.
 *
 * What it does (the same idea as the Freemoji / NitroSpoof plugins):
 *
 * 1. Emoji picker: Discord's two Nitro checks for emojis are answered with yes,
 *    so every custom emoji can be picked and typed, also the ones from other
 *    servers and the animated ones. The real answer of Discord is remembered
 *    and used to decide which emojis you may really use.
 *
 * 2. Sending: right before a message goes out (also a message with attached
 *    files), every custom emoji in the text is looked at. An emoji you cannot
 *    really use is replaced by a link to its image on Discord's CDN, so the
 *    people in the chat see a picture. An emoji you can use stays an emoji
 *    (while the only-unusable switch is on).
 *
 * Everything is patched through the plugin patcher and removed again when the
 * plugin stops.
 */
(function () {
  'use strict';

  var enmity = (typeof window !== 'undefined' && window.enmity) || globalThis.enmity;
  if (!enmity) {
    throw new Error('Emoji Images: the plugin API (window.enmity) is not available in this client.');
  }

  var plugin = {
    name: 'Emoji Images',
    version: '1.0.0',
    description: 'Sends custom emojis you cannot use (other servers, animated) as image links so everyone sees them. Settings: on/off, image size, only convert emojis you cannot use.',
    authors: [{ name: 'kkaixzz' }],
    patches: [],

    onStart: function () {
      alive = true;
      status = { picker: false, send: false, upload: false };
      resetLookups();

      var messages = findModule('sendMessage', 'receiveMessage');
      if (!messages || typeof messages.sendMessage !== 'function') {
        throw new Error(
          'Emoji Images could not find the message sender of Discord, so this Discord version is not supported by the plugin yet.'
        );
      }

      // The real Nitro answers have to be read BEFORE the picker checks are
      // patched, because afterwards they always say yes.
      var nitro = findModule('canUseEmojisEverywhere');
      if (nitro) {
        realEverywhere = typeof nitro.canUseEmojisEverywhere === 'function' ? nitro.canUseEmojisEverywhere.bind(nitro) : null;
        realAnimated = typeof nitro.canUseAnimatedEmojis === 'function' ? nitro.canUseAnimatedEmojis.bind(nitro) : null;

        // Picker unlock: with the switch on, every emoji can be picked and
        // typed. With it off, Discord answers as usual.
        if (typeof nitro.canUseEmojisEverywhere === 'function') {
          Patcher.instead(nitro, 'canUseEmojisEverywhere', function (self, args, original) {
            if (isEnabled()) return true;
            return original.apply(self, args);
          });
          status.picker = true;
        }
        if (typeof nitro.canUseAnimatedEmojis === 'function') {
          Patcher.instead(nitro, 'canUseAnimatedEmojis', function (self, args, original) {
            if (isEnabled()) return true;
            return original.apply(self, args);
          });
          status.picker = true;
        }
      } else {
        log('the Nitro emoji checks were not found, so locked emojis stay locked in the picker. Sending emojis you type or paste still works');
      }

      // Plain messages: rewrite the message object right before it is sent.
      Patcher.before(messages, 'sendMessage', function (self, args) {
        if (!isEnabled()) return undefined;
        try {
          processMessage(args[0], args[1]);
        } catch (e) {
          log('could not rewrite a message, it is sent unchanged', e);
        }
        return undefined;
      });
      status.send = true;

      // Messages that come with attached files go through another function.
      // It does not exist in every Discord version, so it is optional.
      var uploads = findModule('uploadLocalFiles');
      if (uploads && typeof uploads.uploadLocalFiles === 'function') {
        Patcher.before(uploads, 'uploadLocalFiles', function (self, args) {
          if (!isEnabled()) return undefined;
          try {
            var options = args[0];
            if (options && options.parsedMessage) {
              var channelId = options.channelId || (options.channel && options.channel.id);
              processMessage(channelId, options.parsedMessage);
            }
          } catch (e) {
            log('could not rewrite a message with files, it is sent unchanged', e);
          }
          return undefined;
        });
        status.upload = true;
      }

      emit();
    },

    onStop: function () {
      alive = false;
      try {
        Patcher.unpatchAll();
      } finally {
        realEverywhere = null;
        realAnimated = null;
        resetLookups();
        // Drops every listener of the settings page.
        emit();
        listeners = [];
      }
    },

    getSettingsPanel: function () {
      return enmity.modules.common.React.createElement(SettingsPanel, null);
    },
  };

  // The settings file and the patcher are both keyed by the plugin name.
  var PLUGIN_NAME = plugin.name;
  var KEY_ENABLED = 'enabled';
  var KEY_SIZE = 'size';
  var KEY_ONLY_UNUSABLE = 'onlyUnusable';

  var SIZES = [32, 48, 64, 96, 128];
  var DEFAULT_SIZE = 48;

  var LABEL_ENABLED = 'Turn emojis into images';
  var HINT_ENABLED =
    'While on, custom emojis you send are replaced by a link to their image, and every emoji can be picked in the emoji picker. Takes effect immediately.';
  var LABEL_ONLY = 'Only convert emojis I cannot use';
  var HINT_ONLY =
    'On: emojis you can use in that chat stay normal emojis, only the locked ones become images. Off: every custom emoji becomes an image.';
  var LABEL_SIZE = 'Image size';
  var HINT_SIZE = 'Size in pixels of the emoji image that is sent. 48 is a good default.';

  var COLOR_SELECTED = '#5865F2';
  var COLOR_IDLE = '#6D6F78';

  var Patcher = enmity.patcher.create(PLUGIN_NAME);

  var alive = false;
  var listeners = [];
  var status = { picker: false, send: false, upload: false };

  // Real Nitro answers of Discord, read before the picker patch is applied.
  var realEverywhere = null;
  var realAnimated = null;

  // Lazily found Discord modules, cleared on start and stop.
  var emojiStore = null;
  var channelStore = null;
  var selectedGuildStore = null;

  // ---- storage and sync ---------------------------------------------------

  // On by default once the plugin is installed.
  function isEnabled() {
    return enmity.settings.getBoolean(PLUGIN_NAME, KEY_ENABLED, true);
  }

  function isOnlyUnusable() {
    return enmity.settings.getBoolean(PLUGIN_NAME, KEY_ONLY_UNUSABLE, true);
  }

  function getSize() {
    var value = Number(enmity.settings.get(PLUGIN_NAME, KEY_SIZE, DEFAULT_SIZE));
    return SIZES.indexOf(value) !== -1 ? value : DEFAULT_SIZE;
  }

  function setEnabled(value) {
    enmity.settings.set(PLUGIN_NAME, KEY_ENABLED, !!value);
    emit();
  }

  function setOnlyUnusable(value) {
    enmity.settings.set(PLUGIN_NAME, KEY_ONLY_UNUSABLE, !!value);
    emit();
  }

  function setSize(value) {
    var number = Number(value);
    enmity.settings.set(PLUGIN_NAME, KEY_SIZE, SIZES.indexOf(number) !== -1 ? number : DEFAULT_SIZE);
    emit();
  }

  function subscribe(listener) {
    listeners.push(listener);
    return function () {
      var index = listeners.indexOf(listener);
      if (index !== -1) listeners.splice(index, 1);
    };
  }

  function emit() {
    var copy = listeners.slice();
    for (var i = 0; i < copy.length; i++) {
      try {
        copy[i]();
      } catch (e) {
        // one broken listener must not stop the others
      }
    }
  }

  // Re-renders the calling component whenever emit() runs.
  function useStoreSync() {
    var React = enmity.modules.common.React;
    var bump = React.useState(0)[1];
    React.useEffect(function () {
      return subscribe(function () {
        bump(function (n) {
          return n + 1;
        });
      });
    }, []);
  }

  function log(message, error) {
    try {
      var detail = error ? ': ' + (error.message ? error.message : String(error)) : '';
      console.warn('[Emoji Images] ' + message + detail);
    } catch (e) {
      // nothing to do
    }
  }

  function findModule() {
    try {
      return enmity.modules.getByProps.apply(null, arguments);
    } catch (e) {
      return undefined;
    }
  }

  // A React Native or legacy form component by name, or undefined.
  function component(componentName) {
    try {
      var found = enmity.components && enmity.components[componentName];
      if (found) return found;
    } catch (e) {
      // fall through to React Native
    }
    try {
      var rn = enmity.modules.common.ReactNative;
      return rn ? rn[componentName] : undefined;
    } catch (e2) {
      return undefined;
    }
  }

  // ---- Discord lookups ----------------------------------------------------

  function resetLookups() {
    emojiStore = null;
    channelStore = null;
    selectedGuildStore = null;
  }

  function getEmojiStore() {
    if (!emojiStore) emojiStore = findModule('getCustomEmojiById') || null;
    return emojiStore;
  }

  function getChannelStore() {
    if (!channelStore) channelStore = findModule('getChannel', 'hasChannel') || findModule('getChannel', 'getDMFromUserId') || null;
    return channelStore;
  }

  function getSelectedGuildStore() {
    if (!selectedGuildStore) selectedGuildStore = findModule('getGuildId', 'getLastSelectedGuildId') || null;
    return selectedGuildStore;
  }

  function currentUser() {
    try {
      var users = enmity.modules.common.Users;
      if (users && typeof users.getCurrentUser === 'function') return users.getCurrentUser();
    } catch (e) {
      // try the next way
    }
    var store = findModule('getCurrentUser', 'getUser');
    return store ? store.getCurrentUser() : null;
  }

  // Premium types: 1 = Nitro Classic, 2 = Nitro, 3 = Nitro Basic.
  function premiumFallback(user) {
    var type = user ? Number(user.premiumType) : 0;
    return type === 1 || type === 2;
  }

  // The real answer of Discord to: may this account use emojis from any server?
  function realCanUseEverywhere() {
    var user = null;
    try {
      user = currentUser();
      if (realEverywhere) return !!realEverywhere(user);
    } catch (e) {
      // use the fallback below
    }
    return premiumFallback(user);
  }

  // The real answer of Discord to: may this account use animated emojis?
  function realCanUseAnimated() {
    var user = null;
    try {
      user = currentUser();
      if (realAnimated) return !!realAnimated(user);
    } catch (e) {
      // use the fallback below
    }
    return premiumFallback(user);
  }

  // The server a message to this channel goes to, or null in a DM.
  function guildIdFor(channelId) {
    try {
      var channels = getChannelStore();
      if (channels && channelId) {
        var channel = channels.getChannel(channelId);
        if (channel) return channel.guild_id || channel.guildId || null;
      }
    } catch (e) {
      // fall back to the selected server
    }
    try {
      var selected = getSelectedGuildStore();
      if (selected) return selected.getGuildId() || null;
    } catch (e2) {
      // unknown
    }
    return null;
  }

  // ---- the conversion -----------------------------------------------------

  // May the account really send this emoji as an emoji in this server?
  function canReallyUse(id, animated, guildId) {
    var store = getEmojiStore();
    var emoji = null;
    try {
      emoji = store ? store.getCustomEmojiById(id) : null;
    } catch (e) {
      emoji = null;
    }
    // An emoji the account does not know (for example from a server it left)
    // cannot be used, so it becomes an image.
    if (!emoji) return false;
    if (emoji.available === false) return false;
    if ((animated || emoji.animated) && !realCanUseAnimated()) return false;
    if (realCanUseEverywhere()) return true;
    return !!guildId && emoji.guildId === guildId;
  }

  function emojiUrl(id, animated, size) {
    if (animated) return 'https://cdn.discordapp.com/emojis/' + id + '.gif?size=' + size;
    return 'https://cdn.discordapp.com/emojis/' + id + '.webp?size=' + size + '&quality=lossless';
  }

  // Rewrites message.content in place. The object is the one Discord is about
  // to send, so the change is what goes out.
  function processMessage(channelId, message) {
    if (!message || typeof message.content !== 'string' || message.content.indexOf('<') === -1) return;

    var size = getSize();
    var onlyUnusable = isOnlyUnusable();
    var guildId = null;
    var guildLooked = false;
    var changed = false;

    var next = message.content.replace(/<(a?):(\w+):(\d+)>/g, function (match, a, emojiName, id, offset, whole) {
      var animated = a === 'a';
      if (onlyUnusable) {
        if (!guildLooked) {
          guildId = guildIdFor(channelId);
          guildLooked = true;
        }
        if (canReallyUse(id, animated, guildId)) return match;
      }
      changed = true;
      // A link must be separated from the text next to it, or the text would
      // become part of the link.
      var end = offset + match.length;
      var needBefore = offset > 0 && !/\s/.test(whole.charAt(offset - 1));
      var needAfter = end < whole.length && !/\s/.test(whole.charAt(end));
      return (needBefore ? ' ' : '') + emojiUrl(id, animated, size) + (needAfter ? ' ' : '');
    });

    if (!changed) return;
    message.content = next.trim();
    // Tells Discord that no emoji of this message is locked, so it does not
    // stop the message with a Nitro warning.
    message.invalidEmojis = [];
  }

  // ---- settings page ------------------------------------------------------

  function statusText() {
    function word(ok) {
      return ok ? 'hooked' : 'not found';
    }
    return (
      'Emoji picker unlock: ' + word(status.picker) +
      '. Message sending: ' + word(status.send) +
      '. Messages with files: ' + word(status.upload) + ' (optional).'
    );
  }

  // The row of size buttons.
  function SizeChips() {
    var React = enmity.modules.common.React;
    var h = React.createElement;
    var View = component('View');
    var Text = component('Text');
    var Pressable = component('Pressable') || component('TouchableOpacity');
    var current = getSize();

    return h(
      View,
      { style: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 10, paddingBottom: 4 } },
      SIZES.map(function (size) {
        var selected = size === current;
        return h(
          Pressable,
          {
            key: 'size-' + size,
            accessibilityRole: 'button',
            accessibilityLabel: 'Image size ' + size + (selected ? ', selected' : ''),
            onPress: function () {
              setSize(size);
            },
            style: {
              minWidth: 56,
              paddingVertical: 10,
              paddingHorizontal: 14,
              marginRight: 8,
              marginBottom: 8,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: selected ? COLOR_SELECTED : COLOR_IDLE,
            },
          },
          h(Text, { allowFontScaling: false, style: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' } }, String(size))
        );
      })
    );
  }

  // Settings page: three settings and a small status line. Uses Discord's
  // current design-system rows when they can be found, then the legacy form
  // rows, then plain React Native.
  function SettingsPanel() {
    var React = enmity.modules.common.React;
    var h = React.createElement;
    useStoreSync();

    var View = component('View');
    var Text = component('Text');
    var Switch = component('Switch');
    var ScrollView = component('ScrollView') || View;
    var design = findModule('TableSwitchRow', 'TableRowGroup');
    var FormRow = component('FormRow');
    var FormSection = component('FormSection');

    var rows = [
      { key: 'enabled', label: LABEL_ENABLED, hint: HINT_ENABLED, value: isEnabled(), onChange: setEnabled },
      { key: 'only', label: LABEL_ONLY, hint: HINT_ONLY, value: isOnlyUnusable(), onChange: setOnlyUnusable },
    ];

    var content;
    if (design && design.TableSwitchRow && design.TableRowGroup && design.TableRow) {
      content = h(
        View,
        { style: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32 } },
        h(
          design.TableRowGroup,
          { title: PLUGIN_NAME },
          rows.map(function (row) {
            return h(design.TableSwitchRow, {
              key: row.key,
              label: row.label,
              subLabel: row.hint,
              value: row.value,
              onValueChange: row.onChange,
            });
          })
        ),
        h(View, { style: { height: 16 } }),
        h(design.TableRowGroup, { title: LABEL_SIZE }, [
          h(design.TableRow, { key: 'size', label: 'Pixels: ' + getSize(), subLabel: HINT_SIZE }),
        ]),
        h(SizeChips, null),
        h(View, { style: { height: 8 } }),
        h(design.TableRowGroup, { title: 'Status' }, [
          h(design.TableRow, { key: 'status', label: 'Hooks', subLabel: statusText() }),
        ])
      );
    } else if (FormRow && Switch) {
      var formRows = rows.map(function (row) {
        return h(FormRow, {
          key: row.key,
          label: row.label,
          subLabel: row.hint,
          trailing: h(Switch, { value: row.value, onValueChange: row.onChange }),
        });
      });
      formRows.push(h(FormRow, { key: 'size', label: LABEL_SIZE + ': ' + getSize(), subLabel: HINT_SIZE }));
      content = h(
        View,
        { style: { paddingBottom: 32 } },
        FormSection ? h(FormSection, { title: PLUGIN_NAME }, formRows) : h(View, null, formRows),
        h(View, { style: { paddingHorizontal: 16 } }, h(SizeChips, null)),
        h(FormRow, { key: 'status', label: 'Hooks', subLabel: statusText() })
      );
    } else {
      content = h(
        View,
        { style: { padding: 16 } },
        rows.map(function (row) {
          return h(
            View,
            { key: row.key, style: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8 } },
            h(Text, { style: { flex: 1 } }, row.label),
            h(Switch, { value: row.value, onValueChange: row.onChange })
          );
        }),
        h(Text, { style: { paddingVertical: 8 } }, LABEL_SIZE + ': ' + getSize()),
        h(SizeChips, null),
        h(Text, { style: { paddingVertical: 8 } }, statusText())
      );
    }

    return h(ScrollView, { style: { flex: 1 } }, content);
  }

  enmity.plugins.registerPlugin(plugin);
})();
