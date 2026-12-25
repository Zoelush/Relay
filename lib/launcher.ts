/**
 * The launcher's picture (messenger settings M6; docs/MESSENGER_SETTINGS_STEP6.md). It's described
 * once, here, as plain nodes: the boot sends the brand's own to the loader, which builds it without
 * markup (some sites require Trusted Types), and Settings draws the same nodes for its preview.
 * The classes are styled in public/messenger/launcher.css; no colour is set here.
 */
export type Art = [
  tag: "span" | "img" | "svg" | "g" | "path" | "circle",
  attributes: Record<string, string>,
  ...children: Art[],
];

export const LAUNCHER_ICONS = [
  "smiling-r",
  "split-smile",
  "open-line",
  "peek",
] as const;
export type LauncherIcon = (typeof LAUNCHER_ICONS)[number];
export const DEFAULT_ICON: LauncherIcon = "smiling-r";
/** How a brand's own logo is worn: with a smile, in a plain speech bubble, or on its own. */
export const LOGO_STYLES = ["smiling", "bubble", "plain"] as const;
export type LogoStyle = (typeof LOGO_STYLES)[number];

export type LauncherLook = {
  /** One of Relay's icons, or the brand's uploaded logo. */
  launcherIcon: LauncherIcon | "logo";
  launcherLogoStyle: LogoStyle;
  /** White behind the logo; off for a logo drawn in white. */
  launcherLogoBacking: boolean;
};
export const DEFAULT_LAUNCHER: LauncherLook = {
  launcherIcon: DEFAULT_ICON,
  launcherLogoStyle: "smiling",
  launcherLogoBacking: true,
};
/**
 * A look with the launcher's choices filled in. A brand that had a launcher logo before there was a
 * choice keeps it exactly as it was, on the brand's colour, until it chooses otherwise.
 */
export function withLauncher<T extends { launcherLogo?: unknown }>(
  look: T,
): T & LauncherLook {
  const before: LauncherLook = look.launcherLogo
    ? { launcherIcon: "logo", launcherLogoStyle: "plain", launcherLogoBacking: true }
    : DEFAULT_LAUNCHER;
  return { ...before, ...look };
}

const svg = (name: string, box: number, ...children: Art[]): Art => [
  "svg",
  { class: name, viewBox: `0 0 ${box} ${box}`, "aria-hidden": "true" },
  ...children,
];
const path = (name: string, d: string): Art => ["path", { class: name, d }];
const group = (name: string, ...children: Art[]): Art => ["g", { class: name }, ...children];

/** `ink` is the readable colour on the brand's, `cut` the brand's colour showing through. */
const ICONS: Record<LauncherIcon, Art[]> = {
  // Relay's R as a bubble: two feet that are two speech tails, and a smile for its counter.
  "smiling-r": [
    path(
      "ink",
      "M7.5 2.5h12.7c4.3 0 7.8 3.5 7.8 7.8v3.4c0 3-1.7 5.6-4.3 6.9l4 7.3c.6 1.2-.5 2.5-1.8 2.1-4.1-1.3-7.4-4.3-9.3-8.7h-3.3c-.9 3.9-3.3 7-6.7 8.6-1.2.5-2.5-.3-2.5-1.6V6.5c0-2.3 1.5-4 3.4-4Z",
    ),
    path(
      "cut grin",
      "M10 8.9h11.3c.8 0 1.4.7 1.2 1.5-.8 3.4-3.5 5.6-6.9 5.6s-6-2.2-6.8-5.6c-.2-.8.4-1.5 1.2-1.5Z",
    ),
  ],
  // One bubble, cut in two by a smile.
  "split-smile": [
    path(
      "ink upper",
      "M16 2.5c6.6 0 12.1 4.6 13 10.7-2.7 4.3-7.4 7-13 7s-10.3-2.7-13-7C3.9 7.1 9.4 2.5 16 2.5Z",
    ),
    path(
      "ink lower",
      "M3.3 18.1c3.2 3.3 7.7 5.2 12.7 5.2s9.5-1.9 12.7-5.2c-1.7 5.4-6.8 9.3-12.7 9.3-1.3 0-2.5-.2-3.7-.5l-5.2 2.9c-1 .5-2.1-.4-1.8-1.4l1-3.8c-1.4-1.8-2.5-4.1-3-6.5Z",
    ),
  ],
  // An outline that draws itself, with the smile inside.
  "open-line": [
    [
      "path",
      {
        class: "line ring",
        pathLength: "100",
        d: "M16.5 28.2c6.7-.3 12-5.7 12-12.3C28.5 9.1 22.9 3.6 16 3.6S3.5 9.1 3.5 15.9c0 2.4.7 4.7 1.9 6.6L3.8 28.5l6.4-1.7",
      },
    ],
    path("line curve", "M10.4 17c1.1 2.7 3.2 4.1 5.7 4.1s4.6-1.4 5.7-4.1"),
  ],
  // Eyes that follow the pointer (the loader moves `eyes`) and blink (`lids`).
  peek: [
    path(
      "ink",
      "M16 2.8c7.7 0 13.4 5.1 13.4 12S23.7 26.8 16 26.8c-1.5 0-2.9-.2-4.2-.5l-5.7 3.3c-1 .6-2.1-.3-1.8-1.4l1.2-4.9c-1.9-2.2-2.9-5.2-2.9-8.5 0-6.9 5.7-12 13.4-12Z",
    ),
    group(
      "eyes",
      group(
        "lids",
        path(
          "cut",
          "M11.9 10.3a2.1 2.1 0 0 1 2.1 2.1v4.2a2.1 2.1 0 0 1-4.2 0v-4.2a2.1 2.1 0 0 1 2.1-2.1ZM20.1 10.3a2.1 2.1 0 0 1 2.1 2.1v4.2a2.1 2.1 0 0 1-4.2 0v-4.2a2.1 2.1 0 0 1 2.1-2.1Z",
        ),
      ),
    ),
  ],
};
const ARROW = svg("arrow", 32, path("line", "M8 12.5l8 7.5 8-7.5"));

/** An icon by itself. One this version doesn't know (a newer version's, after a rollback) is Relay's own. */
export const iconMark = (icon: string): Art =>
  svg("icon", 32, ...ICONS[LAUNCHER_ICONS.find((i) => i === icon) ?? DEFAULT_ICON]);

export const iconArt = (icon: LauncherIcon): Art => [
  "span",
  { class: "art", "data-art": icon },
  iconMark(icon),
  ARROW,
];

/** The brand's logo as a face: the bubble's tail, white behind it, the logo, and its smile. */
export function logoArt(
  src: string,
  style: LogoStyle,
  backing: boolean,
): Art {
  const logo: Art = ["img", { class: "logo", src, alt: "" }];
  if (style === "plain")
    return ["span", { class: "art", "data-art": "logo", "data-style": style }, logo, ARROW];
  const face: Art[] = [
    path("tail", "M4 38 1.5 55.5c-.2 1.4 1.2 2.4 2.4 1.7L20 49Z"),
    ...(backing ? [["circle", { class: "disc", cx: "29", cy: "29", r: "25.5" }] as Art] : []),
    ...(style === "smiling"
      ? [
          path("smile", "M15.5 38.5c3 5.4 7.8 8.3 13.5 8.3s10.5-2.9 13.5-8.3"),
          path("laugh", "M15.2 36.5h27.6c.9 0 1.5.8 1.3 1.7-1.5 7-7.5 11.8-15.1 11.8s-13.6-4.8-15.1-11.8c-.2-.9.4-1.7 1.3-1.7Z"),
        ]
      : []),
  ];
  return [
    "span",
    {
      class: "art",
      "data-art": "logo",
      "data-style": style,
      ...(backing ? { "data-backing": "" } : {}),
    },
    svg("face", 58, ...face),
    logo,
    ARROW,
  ];
}

/** What the loader draws: the brand's choice, and Relay's icon should its logo not load. */
export function launcherArt(look?: { launcherLogo?: unknown } | null) {
  const l = withLauncher<{ launcherLogo?: unknown } & Partial<LauncherLook>>(look ?? {});
  const fallback = iconArt(DEFAULT_ICON);
  if (l.launcherIcon === "logo")
    return typeof l.launcherLogo === "string" && l.launcherLogo
      ? { art: logoArt(l.launcherLogo, l.launcherLogoStyle, l.launcherLogoBacking), fallback }
      : { art: fallback };
  // An icon this version doesn't know (a newer version's, after a rollback) is Relay's own.
  return { art: LAUNCHER_ICONS.includes(l.launcherIcon) ? iconArt(l.launcherIcon) : fallback };
}
