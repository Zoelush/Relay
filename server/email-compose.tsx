/** @jsxImportSource react */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "../lib/rich-view";

/**
 * The words of an outgoing email (phase 12, step E3; docs/OMNICHANNEL_STEP3.md): each as HTML
 * and as plain text, so every HTML mail has a plain-text alternative. A reply's rich document is
 * rendered by the inbox's own `RichText` (text escaped, never parsed as HTML); images in it show
 * as their alt text. Email clients ignore stylesheets, so the few styles are inline, and the
 * colours are email's own, not the app's tokens (an email can't read them).
 */
export type Said = { author: string; doc?: unknown; body: string };
export type Quote = { name: string; at: string; text: string } | null;
const PAPER = "#ffffff";
const INK = "#1f2933";
const MUTED = "#5f6b7a";
const RULE = "#d9dee5";

function page(children: ReactNode, footer: string) {
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      <html>
        {/* An email's document, rendered on the server: not a Next page. */}
        {/* eslint-disable-next-line @next/next/no-head-element */}
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width" />
        </head>
        <body style={{ margin: 0, padding: "16px", background: PAPER, color: INK, font: "15px/1.5 -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif" }}>
          <div style={{ maxWidth: "600px" }}>{children}</div>
          <p style={{ color: MUTED, fontSize: "12px", borderTop: `1px solid ${RULE}`, paddingTop: "8px", marginTop: "24px" }}>{footer}</p>
        </body>
      </html>,
    )
  );
}
const said = (s: Said) => <RichText doc={s.doc} fallback={s.body} />;
const quoted = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => "> " + l)
    .join("\n");

/** A reply on an email conversation, with the customer's last message quoted below. */
export function composeReply(m: { brand: string; said: Said; quote: Quote; footer?: string }) {
  const footer = m.footer ?? `Reply to this email to answer ${m.brand}.`;
  const html = page(
    <>
      {said(m.said)}
      {m.quote && (
        <>
          <p style={{ color: MUTED, marginTop: "24px" }}>
            On {m.quote.at}, {m.quote.name} wrote:
          </p>
          <blockquote style={{ margin: 0, paddingLeft: "12px", borderLeft: `3px solid ${RULE}`, color: MUTED, whiteSpace: "pre-wrap" }}>{m.quote.text}</blockquote>
        </>
      )}
    </>,
    footer,
  );
  const text = [m.said.body, ...(m.quote ? ["", `On ${m.quote.at}, ${m.quote.name} wrote:`, quoted(m.quote.text)] : []), "", "--", footer].join("\n");
  return { html, text };
}

/**
 * An away email: the replies a messenger customer hasn't read. With the brand's switch off it
 * carries none of them, only that there's a reply.
 */
export function composeAway(m: { brand: string; replies: Said[]; content: boolean }) {
  const n = m.replies.length;
  const lead = n === 1 ? `You have a new reply from ${m.brand}.` : `You have ${n} new replies from ${m.brand}.`;
  const footer = `Reply to this email, or open the chat on ${m.brand}'s website, to answer.`;
  const html = page(
    <>
      <p>{lead}</p>
      {m.content &&
        m.replies.map((r, i) => (
          <div key={i} style={{ borderTop: `1px solid ${RULE}`, paddingTop: "8px", marginTop: "8px" }}>
            <p style={{ color: MUTED, margin: "0 0 4px", fontSize: "13px" }}>{r.author}</p>
            {said(r)}
          </div>
        ))}
    </>,
    footer,
  );
  const text = [lead, ...(m.content ? m.replies.flatMap((r) => ["", `${r.author}:`, r.body]) : []), "", "--", footer].join("\n");
  return { html, text };
}

/**
 * O6c: the question's choices, as a table (mail apps have no other dependable layout). A scale's
 * numbers share the width, so eleven of them fit a phone; options are one to a row. The words are
 * dark on white with the brand's colour as their border, so any brand colour can be read.
 */
function Asked({ q, colour }: { q: AskedQuestion; colour: string }) {
  const link = { display: "block", padding: "10px 2px", border: `1px solid ${colour}`, borderRadius: "6px", color: INK, background: PAPER, textDecoration: "none", fontWeight: 600 } as const;
  return (
    <div>
      <p style={{ fontSize: "17px", fontWeight: 600, margin: "16px 0 12px" }}>{q.text}</p>
      {q.kind === "scale" && (
        <table role="presentation" style={{ width: "100%", maxWidth: q.choices.length > 5 ? "560px" : "320px", tableLayout: "fixed", borderCollapse: "separate", borderSpacing: "3px 0" }}>
          <tbody>
            <tr>
              {q.choices.map((c) => (
                <td key={c.label} style={{ textAlign: "center", padding: 0 }}>
                  <a href={c.url} style={link}>
                    {c.label}
                  </a>
                </td>
              ))}
            </tr>
            {(q.low || q.high) && (
              <tr>
                <td colSpan={Math.floor(q.choices.length / 2)} style={{ color: MUTED, fontSize: "13px", paddingTop: "6px", verticalAlign: "top" }}>
                  {q.low}
                </td>
                <td colSpan={Math.ceil(q.choices.length / 2)} style={{ color: MUTED, fontSize: "13px", paddingTop: "6px", verticalAlign: "top", textAlign: "right" }}>
                  {q.high}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {q.kind !== "scale" && (
        <table role="presentation" style={{ width: "100%", maxWidth: "400px", borderCollapse: "separate", borderSpacing: "0 6px" }}>
          <tbody>
            {(q.kind === "page" ? [{ label: "Answer", url: q.answerUrl }] : q.choices).map((c) => (
              <tr key={c.url}>
                <td style={{ padding: 0, textAlign: q.kind === "page" ? "center" : "left" }}>
                  <a href={c.url} style={{ ...link, padding: "10px 12px" }}>
                    {c.label}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * Phase 13 O4a: an outbound email, in one of the fixed templates (no HTML from teammates). Plain
 * reads as a person's email; Personal puts the sender's name above; Company puts the brand's logo
 * (or name) on a band of its colour. The body is the composer's document with its placeholders
 * already filled and its links already rewritten; the plain text is made from the same document.
 * The footer always carries the postal address and the unsubscribe link (bulk mail must).
 */
export type CampaignLook = { template: "plain" | "personal" | "company"; brand: string; sender: string; color: string; logo: string | null };
export type CampaignFooter = { postal: string; reason: string; unsubscribe: string };
/** O6c: a survey's first question, under the introduction: its choices as links, or one link to the page. */
export type AskedQuestion = { text: string; kind: "scale" | "options" | "page"; low: string; high: string; choices: { label: string; url: string }[]; answerUrl: string };
export function composeCampaign(m: { look: CampaignLook; preheader: string; doc: unknown; text: string; question?: AskedQuestion | null; footer: CampaignFooter; openUrl: string | null }) {
  const { look } = m;
  const colour = /^#[0-9a-fA-F]{6}$/.test(look.color) ? look.color : INK;
  const html =
    "<!doctype html>" +
    renderToStaticMarkup(
      <html>
        {/* An email's document, rendered on the server: not a Next page. */}
        {/* eslint-disable-next-line @next/next/no-head-element */}
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width" />
        </head>
        <body style={{ margin: 0, padding: "16px", background: PAPER, color: INK, font: "15px/1.5 -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif" }}>
          {/* The preview text mail apps show beside the subject; never shown in the email itself. */}
          {m.preheader && <div style={{ display: "none", maxHeight: 0, overflow: "hidden", opacity: 0, fontSize: "1px", lineHeight: "1px" }}>{m.preheader}</div>}
          <div style={{ maxWidth: "600px" }}>
            {look.template === "company" && (
              <div style={{ background: colour, padding: "16px", marginBottom: "16px", borderRadius: "6px" }}>
                {look.logo ? (
                  // An email: there is no image optimiser, only the address the mail client loads.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={look.logo} alt={look.brand} height={32} style={{ display: "block", height: "32px", width: "auto" }} />
                ) : (
                  <strong style={{ color: PAPER, fontSize: "18px" }}>{look.brand}</strong>
                )}
              </div>
            )}
            {look.template === "personal" && (
              <table role="presentation" style={{ marginBottom: "16px", borderCollapse: "collapse" }}>
                <tbody>
                  <tr>
                    <td style={{ width: "36px", height: "36px", borderRadius: "18px", background: colour, color: PAPER, textAlign: "center", fontWeight: 600 }}>
                      {(look.sender.trim()[0] ?? "?").toUpperCase()}
                    </td>
                    <td style={{ paddingLeft: "10px" }}>
                      <strong>{look.sender}</strong>
                      <br />
                      <span style={{ color: MUTED, fontSize: "13px" }}>{look.brand}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            )}
            {(m.text || !m.question) && <RichText doc={m.doc} fallback={m.text} />}
            {m.question && <Asked q={m.question} colour={colour} />}
          </div>
          <p style={{ color: MUTED, fontSize: "12px", borderTop: `1px solid ${RULE}`, paddingTop: "8px", marginTop: "24px" }}>
            {m.footer.reason}{" "}
            <a href={m.footer.unsubscribe} style={{ color: MUTED }}>
              Unsubscribe or choose what you get
            </a>
            <br />
            {look.brand}, {m.footer.postal}
          </p>
          {/* The open image: approximate (mail clients load or block images as they choose). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {m.openUrl && <img src={m.openUrl} alt="" width={1} height={1} style={{ display: "block", width: "1px", height: "1px", border: 0 }} />}
        </body>
      </html>,
    );
  const q = m.question;
  const asked = !q
    ? []
    : [
        ...(m.text ? [""] : []),
        q.text,
        "",
        ...(q.kind === "page" ? [`Answer: ${q.answerUrl}`] : q.choices.map((c, i) => `${c.label}${i === 0 && q.low ? ` (${q.low})` : i === q.choices.length - 1 && q.high ? ` (${q.high})` : ""}: ${c.url}`)),
      ];
  const text = [...(m.text || !q ? [m.text] : []), ...asked, "", "--", `${m.footer.reason} Unsubscribe or choose what you get: ${m.footer.unsubscribe}`, `${look.brand}, ${m.footer.postal}`].join("\n");
  return { html, text };
}
