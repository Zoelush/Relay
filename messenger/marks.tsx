import { useState } from "react";
import { drawn } from "../lib/draw-art";
import { iconMark, withLauncher, type LauncherLook } from "../lib/launcher";

/**
 * The marks inside the messenger's window (messenger settings M6; docs/MESSENGER_SETTINGS_STEP6.md).
 * They're styled in frame.css with the brand's colours, and say nothing to a screen reader: the
 * words beside them do.
 */

/** The header's mark when the brand has no Home logo: what its launcher shows, so the two match. */
export function BrandMark({
  look,
  shape,
  allowed,
}: {
  look?: Partial<LauncherLook> & { launcherLogo?: string };
  shape?: string;
  /** Whether an image address may be shown (Relay's own, or https). */
  allowed: (address: string) => boolean;
}) {
  const [failed, setFailed] = useState("");
  const l = withLauncher<{ launcherLogo?: string } & Partial<LauncherLook>>(look ?? {});
  const logo =
    l.launcherIcon === "logo" && l.launcherLogo && allowed(l.launcherLogo) && failed !== l.launcherLogo
      ? l.launcherLogo
      : "";
  return (
    <span
      className="brand-mark"
      data-shape={shape}
      data-backing={logo && l.launcherLogoBacking && l.launcherLogoStyle !== "plain" ? "" : undefined}
      aria-hidden="true"
    >
      {logo ? <img src={logo} alt="" onError={() => setFailed(logo)} /> : drawn(iconMark(l.launcherIcon))}
    </span>
  );
}

/** Zoe, on her replies, when the brand hasn't given her a picture: a face of her own, never the brand's icon. */
export const ZoeMark = () => (
  <span className="ai-mark" aria-hidden="true">
    <svg viewBox="0 0 32 32">
      <path d="M11 8v5M21 8v5M8 19c1.7 3.8 4.6 5.7 8 5.7s6.3-1.9 8-5.7" />
    </svg>
  </span>
);

/** The spaces' tabs, drawn as one set: a shape, tinted while its space is open, and what's inside it. */
const TABS = {
  // A house, with the launcher's smile.
  home: ["M6.5 13.5 16 5.5l9.5 8V24a2.5 2.5 0 0 1-2.5 2.5H9A2.5 2.5 0 0 1 6.5 24Z", "M12 18.5c1 1.7 2.3 2.5 4 2.5s3-.8 4-2.5"],
  messages: [
    "M16 5.5c6.5 0 11.3 4.1 11.3 9.6S22.5 24.7 16 24.7c-1.3 0-2.5-.2-3.6-.5L7 26.8l1.1-4.9c-2.1-1.7-3.4-4.1-3.4-6.8C4.7 9.6 9.5 5.5 16 5.5Z",
    "M11.5 13.2h9M11.5 17.5h5.5",
  ],
  tickets: [
    "M4.5 10A2.5 2.5 0 0 1 7 7.5h18a2.5 2.5 0 0 1 2.5 2.5v3.3a2.7 2.7 0 0 0 0 5.4V22a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 22v-3.3a2.7 2.7 0 0 0 0-5.4Z",
    "M19.5 12v1.5M19.5 18.5V20",
  ],
  news: ["M5 13v6h5l11 6V7l-11 6Z", "M10.5 19.5l1.5 6h3.5l-1.3-4.5M25.5 12.5c1.6 2.1 1.6 4.9 0 7"],
  help: [
    "M16 5a11 11 0 1 0 0 22 11 11 0 0 0 0-22Z",
    "M12.7 13c.2-2 1.5-3.2 3.4-3.2s3.3 1.2 3.3 2.9c0 2.4-3.3 2.6-3.3 5M16.1 21.9v.1",
  ],
} as const;
export const TabMark = ({ space }: { space: keyof typeof TABS }) => (
  <svg className="nav-mark" viewBox="0 0 32 32">
    {TABS[space].map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);
