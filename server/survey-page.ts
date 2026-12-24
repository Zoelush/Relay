import { DomainError, type Connect, type Sql } from "./db";
import { versionOf } from "./outbound";
import { withEntry } from "./email-campaign";
import { resolveAssets } from "./brand-assets";
import { record, shown, surveyEmailOn, type Entry, type ShownQuestion, type ShownSurvey } from "./outbound-surveys";
import { language, type Dictionary } from "../messenger/strings";
import { palette, paletteVariables } from "../lib/brand-colours";
import { SCALE, type SurveyQuestion } from "../lib/survey";
import { sentBy, type OutboundDefinition } from "../lib/outbound";

/**
 * Where a survey sent by email is answered (phase 13, step O6c; docs/OUTBOUND_STEP10.md):
 * `/v1/email/s/<w>/<token>[/<n>]`, whose token is the entry's own (`email_token`), so a link is
 * that person's survey and nothing else.
 *
 * - **Opening it keeps no answer.** `<n>` is the choice pressed in the email, chosen on the page;
 *   it's kept with Next (a POST). Mail scanners open every link, and would answer otherwise.
 * - **One question at a time, without scripts:** a form, then a redirect to the page again, so a
 *   reload or the back button repeats nothing. The rules are the messenger's (`record`): an answer
 *   to a question they've passed changes nothing and shows where they are.
 * - Its links work for `LINK_DAYS`, and until the survey is archived.
 */
export const LINK_DAYS = 30;
const DAY = 86_400_000;
const MAX_FORM = 40_000;
const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
  // Nothing runs, nothing frames it, and its form goes nowhere else.
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

type Look = { brand: string; logo: string | null; colours: string; lang: string; dir: string; t: Dictionary };
type Row = Entry & { status: string; entered_at: Date | null; state: string };

const CSS = `:root{color-scheme:light dark;--bg:#fff;--text:#1d1d1f;--muted:#5f5f66;--line:#8a8a92;--error:#b3261e;--accent:var(--accent-light);--on-accent:var(--on-accent-light);--accent-text:var(--accent-text-light)}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--text:#f2f2f4;--muted:#a7a7ae;--line:#77777f;--error:#ffb4ab;--accent:var(--accent-dark);--on-accent:var(--on-accent-dark);--accent-text:var(--accent-text-dark)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}main{max-width:560px;margin:0 auto;padding:32px 16px}
header{display:flex;align-items:center;gap:10px;margin-bottom:28px;font-weight:600}header img{max-height:32px;max-width:180px;display:block}
.about{color:var(--muted);margin:0 0 6px;overflow-wrap:anywhere}h1{font-size:22px;line-height:1.3;margin:0 0 18px;overflow-wrap:anywhere}
fieldset{border:0;margin:0;padding:0;min-width:0}legend{padding:0}.scale{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:6px}.scale.long{gap:4px}
.pick{position:relative;display:flex}.pick input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.pick span{flex:1;padding:11px 2px;border:1px solid var(--line);border-radius:8px;text-align:center;font-weight:600}
.pick input:checked+span{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}.pick input:focus-visible+span{outline:3px solid var(--accent-text);outline-offset:2px}
.ends{display:flex;justify-content:space-between;gap:16px;color:var(--muted);font-size:14px;margin-top:8px}.ends span{overflow-wrap:anywhere}
.option{display:flex;gap:12px;align-items:flex-start;padding:11px 12px;border:1px solid var(--line);border-radius:8px;margin-bottom:8px;cursor:pointer;overflow-wrap:anywhere}
.option input{margin:4px 0 0;width:17px;height:17px;flex:none;accent-color:var(--accent-text)}.option:has(input:checked){border-color:var(--accent-text);box-shadow:inset 0 0 0 1px var(--accent-text)}
select,textarea{width:100%;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px}textarea{min-height:120px;resize:vertical}
.hint{color:var(--muted);margin:-10px 0 14px}.error{color:var(--error);margin:0 0 14px}.actions{display:flex;gap:12px;margin-top:22px}
button{font:inherit;font-weight:600;padding:10px 22px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--on-accent);cursor:pointer}button.skip{background:none;border-color:var(--line);color:var(--text)}
button:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid var(--accent-text);outline-offset:2px}@media (max-width:480px){.scale.long{gap:3px}.long .pick span{padding:11px 0;font-size:15px}}
/* What a teammate wrote keeps its own direction, whatever the reader's language. */
h1,.about,.ends span,.option span{unicode-bidi:plaintext;text-align:start}`;

function page(status: number, look: Look, title: string, body: string) {
  const top = look.brand ? `<header>${look.logo ? `<img src="${html(look.logo)}" alt="${html(look.brand)}">` : html(look.brand)}</header>` : "";
  return new Response(
    `<!doctype html><html lang="${html(look.lang)}" dir="${look.dir}" style="${html(look.colours)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title><style>${CSS}</style></head><body><main>${top}${body}</main></body></html>`,
    { status, headers: HEADERS },
  );
}
const message = (status: number, look: Look, text: string) => page(status, look, text, `<h1>${html(text)}</h1>`);
/** What the link shows with nobody behind it. */
const plain = (): Look => ({ brand: "", logo: null, colours: colours({}), lang: "en", dir: "ltr", t: language("en").strings });
const colours = (settings: { color?: unknown }) =>
  Object.entries(paletteVariables(palette(settings.color)))
    .map(([k, v]) => `${k}:${v}`)
    .join(";");

/** The brand it was sent for, in the reader's language when Relay has its words. */
async function lookOf(db: Sql, w: string, brandId: string, req: Request, apiOrigin: string): Promise<Look> {
  const b = (await db.query<{ name: string; settings: Record<string, unknown> }>("SELECT name,settings FROM brands WHERE workspace_id=$1 AND id=$2", [w, brandId])).rows[0];
  const settings = resolveAssets(b?.settings ?? {}, apiOrigin, w) as { color?: unknown; logo?: unknown; locale?: unknown };
  const asked = (req.headers.get("accept-language") ?? "").split(",")[0].split(";")[0].trim();
  const { strings, locale } = language(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(asked) ? asked : "", typeof settings.locale === "string" ? settings.locale : "en");
  const logo = typeof settings.logo === "string" && /^https?:\/\//.test(settings.logo) ? settings.logo : null;
  return { brand: b?.name ?? "", logo, colours: colours(settings), lang: locale, dir: locale === "ar" ? "rtl" : "ltr", t: strings };
}

/** The choice an email's link names (`<n>`: a number on the scale, or the option's place), as the form gives it. */
function chosen(q: ShownQuestion, n: number | null): string[] {
  if (n === null) return [];
  if (q.kind === "rating" || q.kind === "nps") return n >= SCALE[q.kind][0] && n <= SCALE[q.kind][1] ? [String(n)] : [];
  const o = q.options?.[n];
  return o ? [o.id] : [];
}

function field(q: ShownQuestion, t: Dictionary, given: string[]) {
  const need = q.required ? " required" : "";
  const on = (v: string) => (given.includes(v) ? " checked" : "");
  if (q.kind === "rating" || q.kind === "nps") {
    const [lo, hi] = SCALE[q.kind];
    const cells = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((n) => {
      const end = n === lo ? q.low : n === hi ? q.high : "";
      const name = t.surveyOf.replace("{n}", String(n)).replace("{max}", String(hi)) + (end ? `, ${end}` : "");
      return `<label class="pick"><input type="radio" name="a" value="${n}" aria-label="${html(name)}"${on(String(n))}${need}><span>${n}</span></label>`;
    });
    // The ends are in the first and last numbers' names.
    const ends = q.low || q.high ? `<div class="ends" aria-hidden="true"><span>${html(q.low ?? "")}</span><span>${html(q.high ?? "")}</span></div>` : "";
    return `<div class="scale${cells.length > 5 ? " long" : ""}" style="--n:${cells.length}">${cells.join("")}</div>${ends}`;
  }
  if (q.kind === "dropdown")
    return `<select name="a" aria-labelledby="q"${need}><option value="">${html(t.surveyChoose)}</option>${(q.options ?? []).map((o) => `<option value="${html(o.id)}"${given.includes(o.id) ? " selected" : ""}>${html(o.label)}</option>`).join("")}</select>`;
  if (q.kind === "text") return `<textarea name="a" aria-labelledby="q" maxlength="2000"${need}>\n${html(given[0] ?? "")}</textarea>`;
  // Several can be chosen: `required` would ask for every one, so the server says when none is.
  return (q.options ?? [])
    .map((o) => `<label class="option"><input type="${q.multiple ? "checkbox" : "radio"}" name="a" value="${html(o.id)}"${on(o.id)}${q.multiple ? "" : need}><span>${html(o.label)}</span></label>`)
    .join("");
}

function questionPage(look: Look, s: ShownSurvey, action: string, given: string[], error = "") {
  const q = s.question!;
  const { t } = look;
  const heading = `<h1 id="q">${html(q.text)}</h1>`;
  const many = q.kind === "choice" && q.multiple ? `<p class="hint">${html(t.surveyMany)}</p>` : "";
  const wrong = error ? `<p class="error" role="alert">${html(error)}</p>` : "";
  const group = q.kind === "text" || q.kind === "dropdown" ? heading + wrong + field(q, t, given) : `<fieldset><legend>${heading}</legend>${many}${wrong}${field(q, t, given)}</fieldset>`;
  const skip = q.required ? "" : `<button class="skip" type="submit" name="skip" value="1" formnovalidate>${html(t.surveySkip)}</button>`;
  return page(
    error ? 400 : 200,
    look,
    `${s.title}: ${q.text}`,
    `<p class="about">${html(s.title)}${s.sender ? ` · ${html(s.sender)}` : ""}</p><form method="post" action="${html(action)}"><input type="hidden" name="q" value="${html(q.id)}">${group}<div class="actions"><button type="submit">${html(t.surveyNext)}</button>${skip}</div></form>`,
  );
}

/** The form's answer as `checkAnswer` takes it. */
function answerFrom(q: SurveyQuestion, form: URLSearchParams): unknown {
  const given = form.getAll("a");
  if (form.get("skip")) return null;
  if (q.kind === "choice") return given;
  const one = given[0] ?? "";
  if (q.kind === "rating" || q.kind === "nps") return one === "" ? null : Number(one);
  // A form sends line ends as CRLF.
  return one.replace(/\r\n/g, "\n");
}

/** Who rates an after-close survey's conversation: whoever it's with, whose address the email went to. */
async function rater(db: Sql, w: string, conversationId: string) {
  const c = (
    await db.query<{ primary_identity_id: string; brand_id: string }>("SELECT primary_identity_id,brand_id FROM conversations WHERE workspace_id=$1 AND id=$2 AND visibility='customer' AND merged_into_id IS NULL", [w, conversationId])
  ).rows[0];
  return c ? { identityId: c.primary_identity_id, brandId: c.brand_id } : null;
}

export type Answered = { response: Response; /** The conversation it rated. */ rated: string | null };

/** `GET` and `POST /v1/email/s/<w>/<token>[/<n>]`. */
export async function surveyPage(connect: Connect, w: string, token: string, n: number | null, req: Request, apiOrigin: string, now = new Date()): Promise<Answered> {
  const say = (response: Response): Answered => ({ response, rated: null });
  if (token === "test") return say(message(200, plain(), "This is a test email: its answers work in the emails people are sent."));
  let form: URLSearchParams | null = null;
  if (req.method === "POST") {
    if (Number(req.headers.get("content-length") ?? 0) > MAX_FORM) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
    const raw = await req.text();
    if (raw.length > MAX_FORM) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
    form = new URLSearchParams(raw);
  }
  const missing = () => say(message(404, plain(), "This link isn't valid."));
  return withEntry(
    connect,
    w,
    token,
    async (db, found) => {
      if (!(await surveyEmailOn(db, w))) return missing();
      const e = (
        await db.query<Row>(
          `SELECT e.id,e.message_id,e.version,e.contact_id,e.occurrence,e.dismissed_at,e.status,e.entered_at,m.state FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='survey'
           WHERE e.workspace_id=$1 AND e.id=$2 AND e.status='sent' FOR UPDATE OF e`,
          [w, found.id],
        )
      ).rows[0];
      const def: OutboundDefinition | undefined = e && (await versionOf(db, w, e.message_id, e.version));
      if (!e || !def || sentBy(def) !== "email") return missing();
      const look = await lookOf(db, w, def.content.brandId ?? "default", req, apiOrigin);
      const over = e.state === "archived" || !e.entered_at || new Date(e.entered_at).getTime() < now.getTime() - LINK_DAYS * DAY;
      const at = await shown(db, w, e, def);
      const finished = () => message(200, look, at.thanks || look.t.surveyThanks);
      if (over) return say(at.question ? message(410, look, look.t.surveyClosed) : finished());
      const here = `/v1/email/s/${encodeURIComponent(w)}/${token}`;
      if (!form) {
        await db.query("UPDATE outbound_entries SET seen_at=COALESCE(seen_at,$3),clicked_at=COALESCE(clicked_at,$3) WHERE workspace_id=$1 AND id=$2", [w, e.id, now.toISOString()]);
        if (!at.question) return say(finished());
        // The email asks only the first question.
        return say(questionPage(look, at, here, at.answered ? [] : chosen(at.question, n)));
      }
      const questionId = form.get("q") ?? "";
      const q = at.question && at.question.id === questionId ? def.content.questions!.find((x) => x.id === questionId) : undefined;
      let rated: string | null = null;
      if (q)
        try {
          rated = (await record(db, w, e, def, { questionId, answer: answerFrom(q, form) }, (id) => rater(db, w, id), now)).rated;
        } catch (err) {
          if (!(err instanceof DomainError) || err.code !== "INVALID_ANSWER") throw err;
          const given = form.getAll("a");
          return say(questionPage(look, at, here, given, given.some((x) => x.trim()) ? err.message : look.t.surveyRequired));
        }
      return { response: new Response(null, { status: 303, headers: { location: here, "cache-control": "no-store", "referrer-policy": "no-referrer" } }), rated };
    },
    missing,
  );
}
