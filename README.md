# Emoji Images

A single-file plugin for **[Distra](https://github.com/OMetaVR/Distra)**, the iOS Discord mod, that turns custom Discord emojis you send into images. It works like the well-known *Freemoji* / *NitroSpoof* plugins:

- You can pick **any** custom emoji in the emoji picker, also ones from servers you cannot normally use, and animated ones, without Nitro.
- When you send the message, every emoji you cannot really use is replaced by a link to its image on Discord's CDN. Discord shows the link as a picture, so the people in the chat see the emoji.
- Emojis you are allowed to use in that chat stay normal emojis (setting, on by default).

Image links:

| Emoji | Link that is sent |
| --- | --- |
| still `<:name:id>` | `https://cdn.discordapp.com/emojis/{id}.webp?size={size}&quality=lossless` |
| animated `<a:name:id>` | `https://cdn.discordapp.com/emojis/{id}.gif?size={size}` |

## Install in Distra

Plugin file (raw URL):

```
https://raw.githubusercontent.com/kkaixzz/distra-emoji-images/main/EmojiImages.js
```

1. In Discord open **Settings > Distra > Plugins**.
2. Tap **Install plugin** and paste the URL above.
3. Distra sees that the URL ends in `.js` and installs it as a single-file plugin (the Enmity/Aliucord type in Distra's "Plugin type" list, the same type as the Silent Typing plugin). If you used the advanced install and it asks for the type, pick that one. There is no `manifest.json` for this plugin, so nothing else has to be downloaded.
4. Enable **Emoji Images**. Open its settings page for the switches.

The button labels can differ between Distra versions.

### Updating

Open the plugin's page in Distra and use its update button. That downloads `EmojiImages.js` again and restarts the plugin. GitHub's raw files can be cached for a few minutes, so an update pushed a moment ago may take a little while to arrive.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| **Turn emojis into images** | on | Master switch. While off, the plugin does nothing and the emoji picker is back to normal. |
| **Image size** | 48 | Size in pixels of the sent image: 32, 48, 64, 96 or 128. |
| **Only convert emojis I cannot use** | on | On: emojis you can use in that chat stay emojis. Off: every custom emoji you send becomes an image. |

The settings page also has a small *Status* line that shows which of the hooks below were found in your Discord version.

## How it works

The plugin does not need a build step. `EmojiImages.js` is plain JavaScript with no imports. Distra evaluates it and the file calls `window.enmity.plugins.registerPlugin(plugin)`. Distra reads the plugin's name, description and version from the source text, so those are plain string literals at the top of the plugin object.

The approach is the one used by Rico040's *Freemoji* plugin, which is also bundled with Distra.

1. **Emoji picker unlock.** Discord's two checks `canUseEmojisEverywhere` and `canUseAnimatedEmojis` are patched to answer yes while the plugin is on. That is what lets locked emojis be picked and typed. Before patching, the plugin keeps Discord's real answers (it reads them again when it starts), so it still knows which emojis you may really use.
2. **Sending.** A `before` patch on `sendMessage` (and on `uploadLocalFiles` for messages with attached files, when that function exists) looks at the message text right before it is sent. For every `<:name:id>` and `<a:name:id>` it decides:
   - *Only convert emojis I cannot use* is on and the emoji is usable: it stays an emoji. An emoji is usable when Discord knows it, it is available, it is from the server of the channel you send in (or you have Nitro and it is from any server you are in) and, if it is animated, you may use animated emojis.
   - Otherwise it is replaced by its image link. A space is added where the link would touch other text, so the link stays clean.
3. The message's `invalidEmojis` list is then emptied, so Discord does not block the message with a Nitro warning.

If you have Nitro, emojis you can already use are left alone (with the default setting) and only the ones from servers you have left or are not in are converted.

On unload every patch is removed (`unpatchAll`) and the settings page listeners are dropped.

### Tips

- For Discord to show the picture, the link usually has to be on its own or be the first link in the message. If you want a clean image, send the emoji by itself or at the start of the message.
- Discord shows only a limited number of embeds per message. Many converted emojis in one message may not all turn into pictures.
- A converted emoji is a longer text than the emoji code, so a very long message full of emojis can run into Discord's message length limit.

## Files

| File | Purpose |
| --- | --- |
| `EmojiImages.js` | The whole plugin: metadata, picker unlock, message rewriting and settings panel. |
| `LICENSE` | MIT license. |

## Status and caveats

- **This plugin has not been tested on a device yet.** It was written from Distra's source and from the Freemoji plugin that Distra ships. Please open an issue if something is wrong.
- It depends on internal parts of Discord (`canUseEmojisEverywhere`, `canUseAnimatedEmojis`, `sendMessage`, `getCustomEmojiById`, the channel store). A Discord update that renames them can stop part of the plugin. The settings page shows which hooks were found. If the picker unlock is not found, locked emojis stay locked in the picker, but emojis that are typed or pasted are still converted.
- Compatibility is only claimed for **Distra**. The file uses the Enmity plugin format, which Distra implements, but it has not been tried on any other client.
- Distra ships a built-in plugin called **Freemoji**. Do not enable it together with this one, because both patch the same functions.
- **Client mods are unofficial and are against Discord's Terms of Service.** Sending emojis you do not own as images may also be seen as working around Nitro. Use it at your own risk.

## Credits and license

MIT licensed, see [LICENSE](LICENSE). Distra is by [OMetaVR](https://github.com/OMetaVR/Distra). The idea and the patched functions come from the *Freemoji* plugin by Rico040 and the *NitroSpoof* plugin by luimu64; this is an independent implementation in Distra's single-file format with its own settings. This project is not affiliated with Discord or Distra.
