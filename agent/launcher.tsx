import { createElement, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_ICON, iconArt, logoArt, type Art, type LauncherIcon, type LogoStyle } from "../lib/launcher";
import { palette } from "../lib/brand-colours";

/**
 * The customer's launcher, drawn in Settings (messenger settings M6; docs/MESSENGER_SETTINGS_STEP6.md):
 * the same picture (lib/launcher.ts) in the launcher's own stylesheet, inside a shadow root as on a
 * website, so what's shown here is what customers get.
 */
export type LauncherState = "resting" | "unread" | "open";

const drawn = ([tag, { class: className, ...attributes }, ...children]: Art, key?: number): ReactNode =>
  createElement(tag, { ...attributes, className, key }, ...children.map(drawn));

export function Launcher({
  icon,
  logo = "",
  logoStyle = "smiling",
  backing = true,
  color,
  shape,
  position = "right",
  side = 0,
  bottom = 0,
  state = "resting",
}: {
  icon: LauncherIcon | "logo";
  logo?: string;
  logoStyle?: LogoStyle;
  backing?: boolean;
  color: string;
  shape: "circle" | "rounded";
  position?: "left" | "right";
  side?: number;
  bottom?: number;
  state?: LauncherState;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  const [styled, setStyled] = useState(false);
  useEffect(() => {
    const el = host.current!;
    setRoot(el.shadowRoot ?? el.attachShadow({ mode: "open" }));
  }, []);
  const { light } = palette(color);
  const art = icon !== "logo" ? iconArt(icon) : logo ? logoArt(logo, logoStyle, backing) : iconArt(DEFAULT_ICON);
  return (
    <span
      ref={host}
      aria-hidden="true"
      style={
        {
          "--relay-accent": light.accent,
          "--relay-on-accent": light.onAccent,
          "--relay-accent-text": light.accentText,
          "--relay-side": side + "px",
          "--relay-bottom": bottom + "px",
        } as CSSProperties
      }
    >
      {root &&
        createPortal(
          <>
            {/* The launcher's own stylesheet, for this shadow root only: the page's styles can't reach in.
                eslint-disable-next-line @next/next/no-css-tags */}
            <link rel="stylesheet" href="/messenger/launcher.css" onLoad={() => setStyled(true)} />
            {styled && (
              // A picture of the launcher, never a control: disabled, so nothing can reach it.
              <button
                type="button"
                disabled
                data-position={position}
                data-shape={shape}
                data-unread={state === "unread" ? "" : undefined}
                data-hop={state === "unread" ? "" : undefined}
                aria-expanded={state === "open"}
              >
                {drawn(art)}
                <span className="badge">{state === "unread" ? "1" : ""}</span>
              </button>
            )}
          </>,
          root,
        )}
    </span>
  );
}
