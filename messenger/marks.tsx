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

/** The News space's tab. */
export const NewsMark = () => (
  <svg className="nav-mark" viewBox="0 0 32 32">
    <path d="M5 13v6h5l11 6V7l-11 6ZM10.5 19.5l1.5 6h3.5l-1.3-4.5M25.5 12.5c1.6 2.1 1.6 4.9 0 7" />
  </svg>
);
