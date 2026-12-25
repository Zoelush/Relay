# Messenger settings, step M6: the launcher's icon

Branch `feature/launcher-icons`. Plan: `docs/MESSENGER_SETTINGS_PLAN.md`. The choice is behind `messenger_v3`, as drafts and published versions. Every other brand gets the default icon.

## What it does

Under Widget › Appearance › Launcher icon, a brand chooses what its launcher shows. The ✦ is gone from the launcher and from the messenger's window.

**Relay's icons,** each in the brand's colour and the readable colour on it:
- **Smiling R** (the default): Relay's R, whose feet are two speech tails, with a smile for its counter.
- **Split smile:** a bubble cut in two by a smile.
- **Open line:** an outline that draws itself when pointed at.
- **Peek:** eyes that follow the pointer, and blink when it moves again after a rest.

**The brand's own logo,** worn one of three ways:
- **Smiling:** the logo becomes a face in a speech bubble. Its smile opens into a laugh while something is unread.
- **In a bubble:** the same bubble and a bigger logo, without the smile.
- **On its own:** straight on the brand's colour, as before M6.
- **White behind your logo** is on by default, so a logo in the brand's own colour can be seen. It's turned off for a white logo.

**What the launcher does:**
- **Pointed at:** the icon tilts and smiles wider.
- **A new message:** it hops twice, then rests. Messages already waiting when the page loads don't make it hop.
- **Open:** it turns into an arrow that closes the messenger.
- **Less motion asked for:** no animation, and Peek's eyes stay still.

**Inside the window** (added the same day, on request):
- **The header,** when the brand has no Home logo, shows what the launcher shows: its icon, or its launcher logo, in the launcher's shape. A brand with a launcher logo and no Home logo now sees its logo there.
- **Zoe,** when the brand hasn't given her a picture, has a smiling face of her own, never the brand's icon.
- **The tabs** (Home, Messages, Tickets, News and Help) have icons drawn as one set. The open tab's is tinted.

**In Settings:** uploading a logo chooses it, smiling. Choosing one of Relay's icons keeps the logo for later. Removing the logo in use goes back to the smiling R. The preview is the launcher itself, shown resting, with a new message, or open.

## How it works

- **The drawings** are in `lib/launcher.ts` only, as plain nodes. The boot sends the brand's own as `brand.launcher` (`art`, and a `fallback` for a logo). The loader builds them with `createElement`, never from markup, so sites that require Trusted Types work. `agent/launcher.tsx` builds the same nodes in a shadow root for Settings.
- **The window's marks** are in `messenger/marks.tsx`. The header draws the launcher's icon from the same nodes (`iconMark`, through `lib/draw-art.ts`), and falls back to the smiling R as the launcher does.
- **The styles** are in `public/messenger/launcher.css`, with no colour of their own. `theme.css` gains `--relay-accent-text`, the brand's colour kept at 4.5:1, for the smile and arrow on white.
- **Everything in `.art` is positioned,** so it's painted in the order it's written. Without that, the white behind a logo hides it.
- **There is always an icon.** A logo that fails to load, or whose address isn't https or Relay's own, gives way to the smiling R. So does an icon this version doesn't know.
- **The look** gains `launcherIcon`, `launcherLogoStyle` and `launcherLogoBacking`. `withLauncher` fills them in for an older look: one with a logo reads as that logo on its own, so nothing changes on a live site.
- **Peek's pointer listener** exists only for Peek, runs at most once a frame, and is removed when the messenger is booted again. Nothing about the pointer is kept or sent.

## Migration

None: the choices are in the look, inside the draft and versions already stored.

To roll back, deploy the previous version. It ignores the new choices, and shows an uploaded logo if there is one, else the ✦.

## Not included

- **Zoe's mark in the agent app** is still her sparkle.
- **The legacy widget** (`public/widget.js`, the D1 inbox) keeps its text button.
- **Different icons** for visitors and signed-in users, and a brand's own animation.
- **A trademark search** for the four icons. It needs doing before launch.
- **Seed data:** none. The demo brand shows the default icon, as a new brand does.

## Tests

- **`tests/launcher.test.ts` (new):** the default and the fallbacks, an older logo unchanged, every part styled and without a colour of its own, no markup in the loader, and each refusal with its reason. The header draws every icon, and no text symbol stands in for a mark or a tab's icon in the messenger or the portal.
- **`tests/browser/messenger-launcher.spec.ts` (new; ports 9390/9391):**
  - **Happy path:** the smiling R on a hostile, strict site; the arrow while open; Peek chosen, previewed and set live, following the pointer, and still with reduced motion.
  - **A logo:** uploaded, previewed, set live; a reply makes it laugh, and reading it brings the smile back. It counts the pixels a person sees, because a loaded image can still be hidden.
  - **Failure path:** a site that can't load the logo gets the smiling R, in the launcher and the header.
- **Updated:** `messenger-assets.spec.ts` and `messenger-layout.spec.ts` for the new section and header, `ai-agent.spec.ts` for Zoe's face, `messenger-settings.spec.ts` for the tabs, `messenger-colours.test.ts` for the new colour, and `messenger-look.test.ts` for the new choices.
