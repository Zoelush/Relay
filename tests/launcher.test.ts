import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DEFAULT_LOOK, validConfig, withLook, configOf } from "../server/messenger-config";
import {
  LAUNCHER_ICONS,
  LOGO_STYLES,
  iconArt,
  iconMark,
  launcherArt,
  logoArt,
  withLauncher,
  type Art,
} from "../lib/launcher";

/** Messenger settings M6 (docs/MESSENGER_SETTINGS_STEP6.md): the launcher's icon. */
const LOGO = "https://cdn.shop.test/logo.png";
const nodes = (art: Art): Art[] => [art, ...art.slice(2).flatMap((c) => nodes(c as Art))];
const every = [
  ...LAUNCHER_ICONS.map(iconArt),
  ...LOGO_STYLES.flatMap((s) => [logoArt(LOGO, s, true), logoArt(LOGO, s, false)]),
];
const kind = (look?: Record<string, unknown> | null) => {
  const [, attributes] = launcherArt(look).art;
  return attributes["data-art"] + (attributes["data-style"] ? ":" + attributes["data-style"] : "");
};

test("launcher icon: there is always one, and Relay's smiling R is it unless the brand chose otherwise", () => {
  assert.equal(kind(), "smiling-r");
  assert.equal(kind(null), "smiling-r");
  assert.equal(kind(DEFAULT_LOOK), "smiling-r");
  for (const icon of LAUNCHER_ICONS) assert.equal(kind({ launcherIcon: icon }), icon);
  // An icon from a newer version, and a logo that's gone, are never an empty launcher.
  assert.equal(kind({ launcherIcon: "hologram" }), "smiling-r");
  assert.equal(kind({ launcherIcon: "logo", launcherLogo: "" }), "smiling-r");
  // A logo comes with Relay's icon, for when a site can't load it.
  assert.equal(launcherArt({ launcherLogo: LOGO }).fallback?.[1]["data-art"], "smiling-r");
});

test("launcher icon: a logo from before there was a choice looks exactly as it did", () => {
  assert.equal(kind({ launcherLogo: LOGO }), "logo:plain");
  assert.deepEqual(withLauncher({ launcherLogo: LOGO }), {
    launcherLogo: LOGO,
    launcherIcon: "logo",
    launcherLogoStyle: "plain",
    launcherLogoBacking: true,
  });
  // A brand that has chosen keeps its choice, with its logo kept for later.
  assert.equal(kind({ launcherLogo: LOGO, launcherIcon: "peek" }), "peek");
  assert.equal(kind({ launcherLogo: LOGO, launcherIcon: "logo", launcherLogoStyle: "smiling" }), "logo:smiling");
});

test("launcher icon: every part of every picture is styled by launcher.css, and none has a colour of its own", () => {
  const css = readFileSync("public/messenger/launcher.css", "utf8");
  for (const art of every)
    for (const [tag, attributes] of nodes(art)) {
      for (const name of Object.keys(attributes))
        assert.ok(!["fill", "stroke", "style"].includes(name) && !name.startsWith("on"), `${tag} ${name}`);
      for (const c of (attributes.class ?? "").split(" ").filter((c) => c && c !== "eyes"))
        assert.match(css, new RegExp(`\\.${c}\\b`), c);
    }
  // The loader builds the picture node by node: never from markup.
  assert.doesNotMatch(readFileSync("public/messenger/loader.js", "utf8"), /innerHTML|insertAdjacentHTML|✦/);
});

test("launcher icon: what a draft can't say is refused with the reason", () => {
  const draft = withLook(configOf({}));
  const save = (look: Record<string, unknown>) => validConfig({ ...draft, look: { ...draft.look, ...look } }).look;
  assert.equal(save({}).launcherIcon, "smiling-r");
  assert.equal(save({ launcherIcon: "split-smile" }).launcherIcon, "split-smile");
  const logo = save({ launcherIcon: "logo", launcherLogo: LOGO, launcherLogoBacking: false });
  assert.deepEqual([logo.launcherLogoStyle, logo.launcherLogoBacking], ["smiling", false]);
  assert.throws(() => save({ launcherIcon: "hologram" }), /Choose one of the launcher icons/);
  assert.throws(() => save({ launcherIcon: "logo" }), /Upload your launcher logo/);
  assert.throws(() => save({ launcherLogo: LOGO, launcherLogoStyle: "neon" }), /how the launcher shows your logo/);
});

test("messenger marks: the header draws every icon the launcher can, and no symbol from a font stands in for an icon", () => {
  const css = readFileSync("messenger/frame.css", "utf8");
  for (const icon of LAUNCHER_ICONS) {
    assert.deepEqual(iconArt(icon)[2], iconMark(icon));
    // Its shapes are filled or drawn; `grin`, `lids` and the rest only move in the launcher.
    for (const [tag, attributes] of nodes(iconMark(icon)).filter(([tag]) => tag === "path"))
      assert.ok(
        attributes.class.split(" ").some((c) => ["ink", "cut", "line"].includes(c) && css.includes(`.brand-mark .${c} {`)),
        `${icon} ${tag}.${attributes.class}`,
      );
  }
  assert.deepEqual(iconMark("hologram"), iconMark("smiling-r"));
  for (const folder of ["messenger", "portal"])
    for (const file of readdirSync(folder))
      if (/\.(tsx?|css)$/.test(file)) assert.doesNotMatch(readFileSync(`${folder}/${file}`, "utf8"), /[✦⌂▤▣⌕]/, file);
});
