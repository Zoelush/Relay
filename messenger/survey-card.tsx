import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SurveyAnswer } from "../lib/survey";
import type { ShownSurvey } from "../server/outbound-surveys";
import { palette, paletteVariables } from "../lib/brand-colours";
import { language } from "./strings";
import { SurveyForm } from "./survey";
import "./frame.css";

/**
 * A survey's card above the launcher (phase 13 O6b; docs/OUTBOUND_STEP9.md): its own small page,
 * framed by the loader as the messenger is, so the site it's on can't read or give the answers. It
 * tells the loader its height, and when it's closed.
 */
type Boot = { token: string; locale: string; brand: { locale?: string; color?: string; theme?: string; messenger3?: { look?: { darkColor?: string | null } } } };
const query = new URLSearchParams(location.search),
  parentOrigin = query.get("parent") ?? "",
  channel = query.get("channel");
const sendParent = (type: string, data: Record<string, unknown> = {}) => parent.postMessage({ relay: channel, type, ...data }, parentOrigin);

function Card({ boot, api, survey: first }: { boot: Boot; api: string; survey: ShownSurvey }) {
  const { strings: t } = language(boot.locale, boot.brand.locale);
  const [survey, setSurvey] = useState(first);
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const tell = () => sendParent("surveySize", { height: Math.ceil(box.current?.getBoundingClientRect().height ?? 0) });
    tell();
    const seen = new ResizeObserver(tell);
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);
  const post = useCallback(
    async (path: string, body: unknown, keepalive = false) => {
      let r: Response, data: { survey?: ShownSurvey; error?: { message?: string } };
      try {
        r = await fetch(api + "/v1/messenger/" + path, {
          method: "POST",
          credentials: "omit",
          keepalive,
          headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), Authorization: "Bearer " + boot.token },
          body: JSON.stringify(body),
        });
        data = await r.json();
      } catch {
        throw new Error(t.error);
      }
      if (!r.ok) throw new Error(data.error?.message || t.error);
      return data;
    },
    [api, boot.token, t.error],
  );
  const answer = async (questionId: string, value: SurveyAnswer) => {
    const r = await post("survey-answer", { entryId: survey.entryId, questionId, answer: value });
    setSurvey(r.survey!);
    if (!r.survey!.question) sendParent("surveyDone");
  };
  const close = () => {
    if (survey.question) void post("survey-dismiss", { entryId: survey.entryId }, true).catch(() => {});
    sendParent("surveyClose");
  };
  return (
    <main ref={box} className="survey-card" aria-label={survey.title}>
      <div className="survey-card-top">
        <p>
          <strong>{survey.title}</strong>
          {survey.sender ? ` · ${survey.sender}` : ""}
        </p>
        <button type="button" className="survey-close" aria-label={t.surveyClose} onClick={close}>
          ✕
        </button>
      </div>
      <SurveyForm survey={survey} t={t} answer={answer} />
    </main>
  );
}

const root = createRoot(document.getElementById("root")!);
addEventListener("message", (event) => {
  if (event.source !== parent || event.origin !== parentOrigin || event.data?.relay !== channel || event.data.type !== "initialize") return;
  const { boot, api, survey } = event.data as { boot: Boot; api: string; survey: ShownSurvey };
  const { locale, dir } = language(boot.locale, boot.brand.locale);
  const html = document.documentElement;
  html.lang = locale;
  html.dir = dir;
  html.dataset.theme = boot.brand.theme ?? "auto";
  for (const [name, value] of Object.entries(paletteVariables(palette(String(boot.brand.color ?? ""), boot.brand.messenger3?.look?.darkColor ?? null)))) html.style.setProperty(name, value);
  root.render(<Card key={survey.entryId} boot={boot} api={api} survey={survey} />);
});
sendParent("ready");
