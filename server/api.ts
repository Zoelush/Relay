import { workspaceFromProof } from "./workspaces";
import { askCopilot, changeCopilotSettings, changeCopilotTranslating, rateCopilotTranslation, readCopilotAccess, readCopilotSettings, readCopilotTranslations, readCopilotTriage, findSimilarConversations } from "./copilot";
import { checkAddress, completeSignup, readSignup, requestSignup, signupInfo, type HumanCheck } from "./signup";
import { changeChecklist, finishFirstRun, readOnboarding } from "./onboarding";
import { helpCapabilities, openHelp, type HelpEnvironment } from "./help";
import { SignJWT, jwtVerify, decodeJwt } from "jose";
import {
  assert,
  DomainError,
  tenant,
  once,
  digest,
  type Connect,
  type Sql,
} from "./db";
import {
  verifyIdentity,
  unwrapIdentityKey,
  type IdentityProof,
} from "./identity";
import { getIdentity, mergeVisitorIdentity } from "./people";
import { applyCompanyClaim, changeCompanies, changePeopleSettings, findCompanies } from "./companies";
import { changePeopleTags, readPeopleTags } from "./people-tags";
import { changeObjectTypes, readObjectTypes } from "./custom-objects";
import { changeBlock } from "./blocking";
import { editAttribute } from "./attribute-edits";
import { changeContentTags } from "./content-tags";
import { applyMessengerAttributes } from "./contact-attributes";
import {
  command,
  timeline,
  recentTimeline,
  olderTimeline,
  conversation,
  access,
  agentConversation,
  listPreviews,
  type Actor,
  type Command,
  type Conversation,
  type OlderBounds,
} from "./conversations";
import { authorize, can, scopeSql } from "./policy";
import { readDrafts, saveDraft } from "./drafts";
import { applyMacro, listMacros, saveMacro } from "./macros";
import { commitBulk, prepareBulk, readBulk, undoBulk } from "./bulk";
import { listTicketTypes, previewTypeChange, saveTicketType } from "./tickets";
import {
  commitBroadcast,
  createInternalTicket,
  listTrackers,
  prepareBroadcast,
  readBroadcast,
} from "./ticket-links";
import {
  assignCalendar,
  conversationCalendar,
  listCalendars,
  publishCalendar,
} from "./calendars";
import { listPolicies, savePolicy } from "./sla";
import {
  createHandoff,
  currentSession,
  endSession,
  listRequests,
  portalContext,
  portalScope,
  portalSettings,
  PORTAL_COOKIE,
  readRequest,
  replyToRequest,
  requirePortalSession,
  SESSION_MS,
  startSession,
} from "./portal";
import {
  queuePosition,
  listTeams,
  myWorkload,
  nextConversation,
  saveTeam,
  saveTeammateLimits,
  setPresence,
} from "./routing";
import { assignmentSettings, readAssignmentSettings, saveAssignmentSettingsOnce } from "./assignment-settings";
import { changeKnowledge, listKnowledge, readKnowledge } from "./knowledge";
import {
  readSettings,
  saveSettings,
  settingsEnabled,
  settingsOverview,
} from "./settings";
import {
  listAttributes,
  listTags,
  saveAttribute,
  saveTag,
} from "./workspace-data";
import {
  listRoles,
  listTeammates,
  saveRole,
  setTeammateRole,
} from "./people-settings";
import { listBrands, saveBrand } from "./channel-settings";
import {
  changeMessenger,
  generalOf,
  messengerV3,
  readMessenger,
} from "./messenger-config";
import { launcherArt } from "../lib/launcher";

/**
 * Messenger M3: a boot that fails identity verification is counted (brand, generic reason, hour)
 * for Settings' install check, in its own transaction since the boot's rolls back. Seven days kept.
 */
async function recordingIdentityFailures<T>(
  connect: Connect,
  w: string,
  brandId: string,
  boot: () => Promise<T>,
): Promise<T> {
  try {
    return await boot();
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("IDENTITY_"))
      await tenant(connect, w, async (db) => {
        await db.query(
          `INSERT INTO identity_failures(workspace_id,brand_id,reason,hour) VALUES($1,$2,$3,date_trunc('hour',now()))
           ON CONFLICT(workspace_id,brand_id,reason,hour) DO UPDATE SET count=identity_failures.count+1,last_at=now()`,
          [w, brandId, e.message.slice(0, 200)],
        );
        await db.query(
          "DELETE FROM identity_failures WHERE workspace_id=$1 AND hour<now()-interval '7 days'",
          [w],
        );
      }).catch(() => undefined);
    throw e;
  }
}

/**
 * The brand as the messenger boots with it: its live settings, with the M1 additions
 * (`messenger3`) only while messenger drafts are on, so switching them off falls back cleanly.
 */
export async function bootBrand(
  db: Sql,
  w: string,
  b: { id: string; name: string; settings: Record<string, unknown> },
  /** Where uploaded images are served from (messenger M5): this API's origin. */
  apiOrigin = "",
) {
  const { messenger3, ...settings } = resolveAssets(b.settings, apiOrigin, w);
  // Z1: Zoe's name, avatars and disclosure on her replies, while the AI agent is on.
  const agent = await bootIdentity(db, w, b.id, apiOrigin);
  if (agent) (settings as Record<string, unknown>).agent = agent;
  if (!messenger3 || !(await messengerV3(db, w)))
    return { id: b.id, name: b.name, ...settings, launcher: launcherArt() };
  const m3 = messenger3 as { look?: { showTeammates?: boolean; launcherLogo?: unknown } };
  // Teammates on Home (messenger M2): up to three active teammates' first names and initials,
  // nothing else about them.
  const team = m3.look?.showTeammates
    ? (
        await db.query<{ name: string }>(
          "SELECT name FROM teammates WHERE workspace_id=$1 ORDER BY presence='active' DESC,name,id LIMIT 3",
          [w],
        )
      ).rows.map((t) => {
        const words = t.name.trim().split(/\s+/);
        return {
          firstName: words[0].slice(0, 40),
          initials: (
            words[0][0] + (words.length > 1 ? words.at(-1)![0] : "")
          ).toUpperCase(),
        };
      })
    : [];
  return { id: b.id, name: b.name, ...settings, launcher: launcherArt(m3.look), messenger3: { ...m3, team } };
}
import { changeHealth, knowledgeHealth } from "./knowledge-health";
import {
  completeBrandAsset,
  deleteAssetObjects,
  liveAsset,
  prepareBrandAsset,
  resolveAssets,
  teammateAsset,
} from "./brand-assets";
import {
  aiAnswers,
  aiEnabled,
  agentRow,
  changeAiSettings,
  previewAiReply,
  readAiSettings,
  type AiEnvironment,
} from "./ai-agent";
import {
  bootIdentity,
  saveIdentity,
  zoeContent,
  zoeDeploy,
  zoeGaps,
  zoeOverview,
  zoePerformance,
} from "./zoe";
import { changeGuidance, readGuidance, readGuidanceVersion } from "./zoe-guidance";
import { changeSpecialist, readSpecialists, specialistNames } from "./zoe-specialists";
import { changeReview, gapsForHealth, readReview } from "./zoe-review";
import { changeMonitors, readIncidents, readMonitors } from "./zoe-monitors";
import { changeConnector, finishOAuth, readConnector, readConnectors, type ConnectorEnvironment } from "./connectors";
import { changeProcedure, decideApproval, readApproval, readProcedure, readProcedures } from "./procedures";
import { auditText, readAiAudit } from "./ai-audit";
import { changeWorkflow, readRun, readRuns, readWorkflow, readWorkflows, runManually } from "./workflows";
import { estimateWorkflow } from "./workflow-estimate";
import { simulateWorkflow, simulationConversations } from "./workflow-simulate";
import { workflowsEnabled } from "./workflow-engine";
import { pageVisited, receiveWebhook } from "./workflow-triggers";
import { changeSuppression, decideHeld, readDeliveries, readReplyTarget, readSuppressions } from "./channels";
import { changeSideConversation, readSideConversations } from "./email-side";
import { receiveSesNotification, type SnsEnvironment } from "./email-sns";
import { changeWhatsApp, readWhatsApp, receiveWhatsAppWebhook, verifyWhatsAppWebhook } from "./whatsapp";
import type { WhatsAppApi } from "./whatsapp-api";
import { changeSms, EMPTY_TWIML, readSms, receiveSmsWebhook } from "./sms";
import { changeMeta, readMeta, receiveMetaWebhook, verifyMetaWebhook } from "./meta-messaging";
import { changeCommunity, readCommunity, receiveSlackWebhook } from "./community";
import { changeVoice, readVoice, voiceHook, type VoiceEnvironment } from "./voice";
import { apiEvents, changeEvents, messengerEvent, readEvents } from "./events";
import { changePeople, readPeople, segmentsOn } from "./segments";
import { changeSubscriptionTypes, preferencePage, readSubscriptionTypes } from "./subscriptions";
import { changeSeries, readSeries, readSeriesList, readSeriesPeople } from "./outbound-series";
import { changeOutboundMessage, changeOutboundSettings, dueBanner, dueInApp, outboundAction, outboundOn, outboundSeen, readOutbound, readOutboundEmail, readOutboundMessage } from "./outbound";
import { duePost, postReply, postsFor, uploadList } from "./outbound-posts";
import { dueNews, newsFor, reactToNews, readNews } from "./outbound-news";
import { checklistAction, checklistsFor } from "./outbound-checklists";
import { endBuilder, openBuilder, readBuilder, saveBuilder, startBuilding } from "./outbound-builder";
import { dueTours, resumeTour, startTour, tourAbsent, tourAction } from "./outbound-tours";
import { dueTooltips, tooltipAction, TOOLTIP_ACTIONS } from "./outbound-tooltips";
import { answerSurvey, dismissSurvey, dueSurvey, exportSurvey, surveyAfterClose, surveyWords } from "./outbound-surveys";
import { surveyPage } from "./survey-page";
import { arrived, decideRecognition, signedIn } from "./recognition";
import { changeOutboundEmail, trackClick, trackOpen, unsubscribe } from "./email-campaign";
import { deviceOf } from "../lib/outbound";
import { readReportingStatus, reportFlow, reportMetric, reportsOn, type AnalyticsStore } from "./analytics";
import { liveDashboard } from "./live";
import { handleRest } from "./rest";
import { changeDeveloperTokens, readDeveloperSettings } from "./developer";
import { changeWebhooks, getDelivery, listDeliveries, listWebhooks, TOPICS } from "./webhooks";
import {
  changeApps,
  decideConsent,
  oauthRevoke,
  oauthToken,
  readApps,
  readConsent,
  readDirectory,
  readInstallations,
  releaseFromWorkspace,
  submitToDirectory,
  upgradeInstallation,
  type AuthorizeQuery,
} from "./oauth";
import { directoryStateFor } from "./directory";
import { canvasOverview, canvasRequest, listCanvasApps, type CanvasEnvironment } from "./canvas";
import { changeAudit, readAudit } from "./audit";
import { acceptInvitation, changeAccount, changeInvitations, changeSessions, completeTwoFactor, readAccount, readInvitation, readInvitations, readSessions, resolveSession, sessionLive, signIn, signInAllowed, signOut, twoFactorSetup } from "./accounts";
import { assertPlatformAllowed, changeAccess, readAccess } from "./two-factor";
import { assertNetwork, notAllowed } from "./allowlists";
import { changeDataRequests, readDataRequests } from "./data-requests";
import { changeRetention, readRetention } from "./retention";
import { changeDataProtection, readDataProtection } from "./redaction";
import { changeLinks, linkVerdict, readLinks } from "./links";
import type { LinkReputation } from "./link-reputation";
import { countRequest, flushCounters, flushDue, type OpsEnvironment } from "./ops";
import { handleOps } from "./ops-access";
import { changeSupport, finishSupport, isSupportToken, readSupport, recordSupportView, resolveSupportSession, signOutSupport, startSupport, type SupportEnvironment } from "./support";
import { isSupport } from "./policy";
import { readHealthCheck } from "./health-check";
import { changePlan, readPlan } from "./plans";
import { createTestWorkspace, mayActIn, pairOf, readTestDeliveries } from "./test-workspace";
import { promote, readPromotable, readPromotions, undoPromotion } from "./promote";
import { changeSeat, readSeats } from "./seats";
import { readUsage, readUsageUnits } from "./meters";
import { changeLimits, readLimits } from "./limits";
import { changeSso, discover, finishSso, readSso, samlAcs, ssoInfo, ssoMetadata, startSso } from "./sso";
import type { FetchPolicy } from "./safe-fetch";
import { apiReferenceHtml } from "../lib/api-reference";
import { memoryRateLimiter, type RateLimiter } from "./rate-limit";
import type { WebhookEnvironment } from "./webhooks";
import { changeEmailSettings, readEmailMessage, readEmailSettings } from "./email-in";
import {
  indexStatus,
  rebuildIndex,
  tryRetrieval,
  type IndexEnvironment,
} from "./knowledge-index";
import {
  changeSource,
  listSources,
  readSource,
  type SyncEnvironment,
} from "./knowledge-sync";
import {
  articleImage,
  completeKnowledgeFile,
  deleteKnowledgeObjects,
  fileResponse,
  prepareKnowledgeFile,
  removeKnowledgeFile,
  teammateFile,
  verifyFileUrl,
} from "./knowledge-files";
import {
  changeHelpCenter,
  listHelpCenters,
  readHelpCenter,
  previewDraft,
} from "./help-centers";
import { previewMessage, previewPage } from "./help-site";
import {
  helpAvailable,
  helpContextArticle,
  messengerArticle,
  messengerCollection,
  messengerFeedback,
  messengerHelp,
  messengerSearch,
  type MessengerScope,
} from "./help-messenger";
import { helpInsights, linkFeedback, verifyReceipt } from "./help-search";
import { bodyLimit } from "./agent-bridge";
import { conversationContext } from "./context";
import {
  listNotifications,
  markNotifications,
  unreadNotifications,
} from "./mentions";
import {
  customerRead,
  customerUnreadSnapshots,
  customerAudience,
} from "./unread";
import { availabilityFor, expectedReply } from "./office-hours";
import {
  prepareAttachment,
  completeAttachment,
  downloadAttachment,
  type AttachmentStorage,
} from "./attachments";
import { readJob, enqueueJob } from "./jobs";
import { changeProviders, readProviders, type ProviderEnvironment } from "./ai-providers";
import { changeImport, readImport, type ImportEnvironment } from "./importer";
import { changeBilling, readBilling, readInvoice, readInvoiceUnits, receivePaymentWebhook, type BillingEnvironment } from "./invoices";
import { invoicePdf } from "./invoice-pdf";
import { searchConversations } from "./search";
import { parseTraceparent, routeName, span, traceparentOf } from "./trace";
import { findTrace, readTrace } from "./trace-view";
import {
  viewCounts,
  viewsEnabled,
  viewSnapshot,
  mutateView,
  viewPage,
} from "./inbox-views";

/** Phase 16 C9d: the key that seals workspaces' AI provider keys (the connector key), and how calls reach providers. */
const providerEnvironment = (env: ApiEnvironment): ProviderEnvironment | undefined =>
  env.ai?.providers ?? (env.connectors ? { key: env.connectors.key } : undefined);
/** Phase 17 I1: the importer's environment (the connector key seals the Intercom token). */
const importEnvironment = (env: ApiEnvironment): ImportEnvironment | undefined => env.importer ?? (env.connectors ? { key: env.connectors.key } : undefined);
/** Relay's own AI here: the answering model's name, or null when the deployment has none. */
const relayAi = (env: ApiEnvironment) => ({ model: env.ai && env.ai.model.model !== "unavailable" ? env.ai.model.model : null });
export interface ApiEnvironment {
  connect: Connect;
  /** Phase 15 D1: the public API's rate limits (in memory unless a deployment provides its own). */
  rateLimiter?: RateLimiter;
  /** Phase 15 D3: webhooks' secrets are sealed with the connector key; their fetch policy (tests allow loopback). */
  webhooks?: WebhookEnvironment;
  /** Phase 15 D5: Canvas apps' signing secrets are sealed with the connector key; their fetch policy and time limit. */
  canvas?: CanvasEnvironment;
  storageTransport?: "hyperdrive" | "local-pglite";
  sessionSecret: string;
  identityMaster: string;
  bridgeSecret: string;
  notify?: (workspace: string, resource: string) => Promise<void>;
  realtimeUrl?: string;
  attachments?: AttachmentStorage;
  dispatchJobs?: (workspace: string) => Promise<void>;
  /** Phase 17 L1b: self-serve sign-up, while the deployment turns it on (`RELAY_SIGNUP=on`). */
  signup?: { enabled: boolean; humanCheck: HumanCheck; appDomain: string; dailyCap?: number };
  /** Website sync (phase 07 C1b): fetch policy and page renderer. */
  sync?: SyncEnvironment;
  /** The AI agent (phase 08): the answering model, the reranker and the AI index. */
  ai?: AiEnvironment;
  /** Phase 16 C7a: link reputation (Safe Browsing deployed, a stand-in locally); without it, only the checks in code. */
  linkReputation?: LinkReputation;
  /** Phase 16 C7b: Relay support's sign-in (Relay's own identity provider and staff list); without it, staff can't sign in. */
  support?: SupportEnvironment;
  /** The AI index (phase 07 C2a): embedding models and the vector store. */
  knowledgeIndex?: IndexEnvironment;
  /** Data connectors (phase 09 D1): RELAY_CONNECTOR_KEY and the fetch policy. */
  connectors?: ConnectorEnvironment;
  /** Phase 16 C10a: invoices' payment provider (Stripe deployed, a stand-in locally) and, for tests, prices. */
  billing?: BillingEnvironment;
  /** Email in (phase 12 E2): the domain brands' inbound addresses are on. */
  emailDomain?: string;
  /** Email out (phase 12 E3): Relay's own sending domain and the provider's region. */
  emailSending?: { sendingDomain: string; region: string };
  /** Email out (phase 12 E3): SES's reports through SNS (its topic; tests pass their certificate). */
  sesReports?: SnsEnvironment;
  /** WhatsApp (phase 12 E5): Meta's Cloud API (its credentials are sealed with the connector key). */
  whatsapp?: { api: WhatsAppApi };
  /** Voice (phase 12 E9): Twilio (the SMS account's) for the call's steps. */
  voice?: VoiceEnvironment;
  /** Reporting (phase 14 R1): the analytical store, a separate database. */
  analytics?: AnalyticsStore;
  /** Phase 17 I1: importing from Intercom (the connector key, and for tests the stand-in's address). */
  importer?: ImportEnvironment;
  /** Single sign-on (phase 16 C4a): the fetch policy for identity providers (tests allow their loopback provider). */
  sso?: { policy?: FetchPolicy };
  /** Phase 17 L3b: Relay's own workspace and brand, whose messenger Help opens; without it, there's no Help. */
  help?: HelpEnvironment;
  /** Phase 17 O2: the on-call address alerts are emailed to, and (tests) the rules' minimum volume. */
  ops?: OpsEnvironment;
  /** Phase 17 O2: the Worker's `ctx.waitUntil`, so writing the request counters never delays a response. */
  waitUntil?: (work: Promise<unknown>) => void;
}
export type Session = {
  workspace: string;
  brandId: string;
  identityId: string;
  sessionId: string;
  verified: boolean;
  originTimezone?: string;
  locale?: string;
  expiresAt?: number;
};
export type AgentSession = {
  kind: "agent";
  inbox?: boolean;
  workspace: string;
  principal: string;
  teammateId: string;
  expiresAt: number;
  /** Phase 16 C3a: the Relay session behind it, checked each time the socket re-validates. */
  agentSessionId?: string | null;
};
export type RealtimeSession = Session | AgentSession;
export function isAgent(s: RealtimeSession): s is AgentSession {
  return "kind" in s && s.kind === "agent";
}
type Brand = {
  id: string;
  name: string;
  settings: Record<string, unknown> & { locale?: string };
  identity_enforced: boolean;
  legacy_hmac_enabled: boolean;
};
const bytes = (s: string) => new TextEncoder().encode(s);
async function sign(
  payload: Record<string, unknown>,
  env: ApiEnvironment,
  expires: number,
  audience: string,
) {
  assert(
    env.sessionSecret.length >= 32,
    "CONFIGURATION",
    "Session signing is unavailable.",
    503,
  );
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("relay")
    .setAudience(audience)
    .setExpirationTime(expires)
    .sign(bytes(env.sessionSecret));
}
async function claims(token: string, env: ApiEnvironment, audience: string) {
  try {
    return (
      await jwtVerify(token, bytes(env.sessionSecret), {
        algorithms: ["HS256"],
        issuer: "relay",
        audience,
      })
    ).payload;
  } catch {
    throw new DomainError(
      "SESSION_EXPIRED",
      "Your session expired. Refresh your identity and try again.",
      401,
    );
  }
}
const authLimiter = memoryRateLimiter();
/**
 * Phase 16 C3a: `/v1/auth/<action>`, signed by the host (`bridgeAuthRequest`): sign in, accept an
 * invitation, sign out, or read an invitation. At most 20 at once, then one every 3 seconds, per
 * address (each account also locks after ten wrong passwords). C3b: the two-factor step (`two-factor`,
 * and `two-factor-setup` when it's required), and only from the app's allowlist (signing out aside).
 */
async function handleAuth(req: Request, env: ApiEnvironment): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  try {
    assert(req.method === "POST", "NOT_FOUND", "Endpoint unavailable.", 404);
    const action = new URL(req.url).pathname.slice("/v1/auth/".length);
    let c;
    try {
      c = (await jwtVerify(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "", bytes(env.bridgeSecret), { algorithms: ["HS256"], audience: "relay-auth", issuer: "relay-sites" })).payload;
    } catch {
      throw new DomainError("FORBIDDEN", "Sign-in must come through Relay's own pages.", 401);
    }
    // Phase 16 C4b: a SAML response is larger than any other sign-in step.
    const body = (await readBody(req, action === "saml-acs" ? 310_000 : 4000)) as Record<string, unknown>;
    assert((typeof c.workspace === "string" || typeof c.address === "string") && c.action === action && c.digest === (await digest(body)), "FORBIDDEN", "Request signature does not match.", 401);
    const client = { ip: typeof c.ip === "string" ? c.ip : null, userAgent: typeof c.ua === "string" ? c.ua : null, origin: typeof c.origin === "string" ? c.origin : null };
    // Phase 17 L1a: a host on Relay's domain names the workspace's address; resolved before anything else.
    const w = await workspaceFromProof(env.connect, c);
    // Phase 16 C4a: whether the sign-in page offers single sign-on is read on every page view: not an attempt.
    if (action === "sso-info") return reply(await ssoInfo(env.connect, w));
    // Phase 16 C4b: Relay's SAML metadata, for the identity provider's administrator: public, not an attempt.
    if (action === "saml-metadata") return reply(await ssoMetadata(env.connect, w, client));
    const taken = await (env.rateLimiter ?? authLimiter).take("auth:" + (client.ip ?? "unknown"), { capacity: 20, perSecond: 1 / 3 });
    assert(taken.ok, "RATE_LIMITED", "Too many attempts from here. Wait a minute and try again.", 429);
    const keys = { key: env.connectors?.key ?? env.webhooks?.key };
    if (action !== "signout" && !(await signInAllowed(env.connect, w, client))) throw notAllowed(client.ip);
    if (action === "signin") return reply(await signIn(env.connect, w, body, client));
    if (action === "two-factor-setup") return reply(await twoFactorSetup(env.connect, w, keys, body));
    if (action === "two-factor") return reply(await completeTwoFactor(env.connect, w, keys, body, client));
    // Phase 16 C4a: single sign-on: where to send the browser, and its return.
    if (action === "sso-start") return reply(await startSso(env.connect, w, body, client));
    if (action === "saml-acs") return reply(await samlAcs(env.connect, w, body));
    if (action === "sso-finish") return reply(await finishSso(env.connect, w, { ...keys, policy: env.sso?.policy }, body, client));
    // Phase 16 C7b: Relay support's sign-in, only while the workspace has granted access.
    if (action === "support-start") return reply(await startSupport(env.connect, w, env.support, client));
    if (action === "support-finish") return reply(await finishSupport(env.connect, w, env.support, body, client));
    if (action === "accept") return reply(await acceptInvitation(env.connect, w, body, client));
    if (action === "signout")
      return reply(isSupportToken(String(body.token ?? "")) ? await signOutSupport(env.connect, w, String(body.token)) : await signOut(env.connect, w, String(body.token ?? "")));
    if (action === "invitation") return reply(await readInvitation(env.connect, w, body.token));
    throw new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
  } catch (e) {
    const f = e instanceof DomainError ? e : null;
    // Phase 16 C6b: never the error itself (it can carry what was sent); only where it came from.
    if (!f) console.error("auth", errorFingerprint(e));
    return reply({ error: { code: f?.code ?? "UNAVAILABLE", message: f?.message ?? "Sign-in is unavailable. Try again." } }, f?.status ?? 503);
  }
}
/**
 * Phase 17 L1b (docs/LAUNCH_STEP2.md): self-serve sign-up, through the host's bridge (audience
 * `relay-signup`). Its form is on Relay's own domain, with no workspace; its link opens at the new
 * workspace's address, which the proof names. Off unless the deployment turns it on: then every
 * action answers 404, as if it weren't there.
 */
async function handleSignup(req: Request, env: ApiEnvironment): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  try {
    assert(req.method === "POST" && env.signup?.enabled, "NOT_FOUND", "Endpoint unavailable.", 404);
    const action = new URL(req.url).pathname.slice("/v1/signup/".length);
    let c;
    try {
      c = (await jwtVerify(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "", bytes(env.bridgeSecret), { algorithms: ["HS256"], audience: "relay-signup", issuer: "relay-sites" })).payload;
    } catch {
      throw new DomainError("FORBIDDEN", "Sign-up must come through Relay's own pages.", 401);
    }
    const body = (await readBody(req, 4000)) as Record<string, unknown>;
    assert(c.action === action && c.digest === (await digest(body)), "FORBIDDEN", "Request signature does not match.", 401);
    const client = { ip: typeof c.ip === "string" ? c.ip : null, userAgent: typeof c.ua === "string" ? c.ua : null, origin: typeof c.origin === "string" ? c.origin : null };
    const address = typeof c.address === "string" ? c.address : null;
    const signup = { ...env.signup!, identityMaster: env.identityMaster, key: env.connectors?.key ?? env.webhooks?.key, dispatchJobs: env.dispatchJobs };
    if (action === "signup-info") return reply(signupInfo(signup));
    const taken = await (env.rateLimiter ?? authLimiter).take("signup:" + (client.ip ?? "unknown"), { capacity: 30, perSecond: 1 / 2 });
    assert(taken.ok, "RATE_LIMITED", "Too many attempts from here. Wait a minute and try again.", 429);
    if (action === "signup-check") return reply(await checkAddress(env.connect, signup, body));
    if (action === "signup-request") {
      const sent = await requestSignup(env.connect, signup, body, client);
      // The link goes only by email, never back to the browser.
      return reply({ sent: true, email: sent.email });
    }
    if (action === "signup-read") return reply(await readSignup(env.connect, signup, body.token, address));
    if (action === "signup-complete") return reply(await completeSignup(env.connect, signup, body, address, client));
    throw new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
  } catch (e) {
    const f = e instanceof DomainError ? e : null;
    if (!f) console.error("signup", errorFingerprint(e));
    return reply({ error: { code: f?.code ?? "UNAVAILABLE", message: f?.message ?? "Sign-up is unavailable. Try again.", field: (f?.details as { field?: string } | undefined)?.field } }, f?.status ?? 503);
  }
}
async function readBody(req: Request, limit = 20000) {
  assert(
    Number(req.headers.get("content-length") ?? 0) <= limit,
    "BODY_TOO_LARGE",
    "Request is too large.",
    413,
  );
  const reader = req.body?.getReader();
  let size = 0,
    raw = "";
  const decoder = new TextDecoder();
  if (reader)
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      }
      raw += decoder.decode(value, { stream: true });
    }
  raw += decoder.decode();
  try {
    const value = JSON.parse(raw);
    assert(
      value && typeof value === "object" && !Array.isArray(value),
      "INVALID_JSON",
      "Send a JSON object.",
    );
    return value;
  } catch {
    throw new DomainError("INVALID_JSON", "Send a JSON object.");
  }
}
function pageUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    assert(
      ["https:", "http:"].includes(url.protocol),
      "PAGE_URL_INVALID",
      "Use an HTTP page URL.",
    );
    return url.origin + url.pathname;
  } catch {
    throw new DomainError("PAGE_URL_INVALID", "Provide the current page URL.");
  }
}
function originTimezone(value: unknown) {
  if (value === undefined) return undefined;
  assert(
    typeof value === "string" && value.length <= 100,
    "TIMEZONE_INVALID",
    "Use an IANA timezone.",
  );
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    throw new DomainError("TIMEZONE_INVALID", "Use an IANA timezone.");
  }
}
async function brand(db: Sql, w: string, id: string) {
  const b = (
    await db.query<Brand>(
      "SELECT * FROM brands WHERE workspace_id=$1 AND id=$2",
      [w, id],
    )
  ).rows[0];
  assert(b, "BRAND_NOT_FOUND", "Brand unavailable.", 404);
  return b;
}
function allowedOrigin(b: Brand, origin: string | null) {
  assert(
    origin &&
      Array.isArray(b.settings.allowedOrigins) &&
      b.settings.allowedOrigins.includes(origin),
    "ORIGIN_NOT_ALLOWED",
    "This website is not enabled for this brand.",
    403,
  );
}
/**
 * Boots a messenger session: the public boot route (after the brand's website check) and, phase 17
 * L3b, Help in the agent app (`server/help.ts`), where the API itself vouches for the teammate.
 * `admit` runs with the brand before anything is written, and refuses by throwing.
 */
export async function bootMessenger(
  env: ApiEnvironment,
  apiOrigin: string,
  p: Awaited<ReturnType<typeof readBody>>,
  idempotencyKey: string,
  admit: (b: Brand) => void,
) {
  assert(
    typeof p.workspaceId === "string" && typeof p.brandId === "string",
    "BOOT_INVALID",
    "Workspace and brand are required.",
  );
  const result = await recordingIdentityFailures(
    env.connect,
    p.workspaceId,
    p.brandId,
    () =>
      tenant(env.connect, p.workspaceId, async (db) => {
        const b = await brand(db, p.workspaceId, p.brandId);
        admit(b);
        assert(
          (
            await db.query(
              "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name=$2 AND enabled=true",
              [p.workspaceId, "messenger_v2"],
            )
          ).rows.length,
          "FEATURE_DISABLED",
          "Messenger is not enabled for this workspace.",
          404,
        );
        assert(
          typeof p.deviceToken === "string" &&
            p.deviceToken.length >= 32 &&
            p.deviceToken.length <= 200,
          "DEVICE_TOKEN_REQUIRED",
          "A device token is required.",
        );
        const keys: Record<string, Uint8Array> = {};
        for (const key of (
          await db.query<{ kid: string; wrapped_key: string }>(
            "SELECT kid,wrapped_key FROM identity_keys WHERE workspace_id=$1",
            [p.workspaceId],
          )
        ).rows)
          keys[key.kid] = await unwrapIdentityKey(
            key.wrapped_key,
            env.identityMaster,
            p.workspaceId,
            key.kid,
          );
        const verified = p.user
          ? await verifyIdentity(p.user as IdentityProof, {
              workspaceId: p.workspaceId,
              enforced: b.identity_enforced,
              legacyHmacEnabled: b.legacy_hmac_enabled,
              keys,
            })
          : false;
        return once(
          db,
          p.workspaceId,
          "boot:" + (await digest(p.deviceToken)),
          idempotencyKey,
          p,
          async () => {
            const visitor = await getIdentity(
              db,
              p.workspaceId,
              "anonymous",
              p.deviceToken,
              p.user && !verified
                ? { name: p.user.name, email: p.user.email }
                : {},
            );
            let identity = visitor;
            // Phase 13 O4d: from a campaign email's link: a suggestion for teammates, nothing more.
            if (!verified && p.from !== undefined) await arrived(db, p.workspaceId, env.sessionSecret, p.from, b.id, visitor);
            if (verified) {
              identity = await getIdentity(
                db,
                p.workspaceId,
                "user",
                p.user.userId,
                { name: p.user.name, email: p.user.email },
              );
              // O4d: a device a teammate said was someone else's is separated from them first.
              visitor.contactId = await signedIn(db, p.workspaceId, visitor, { contactId: identity.contactId, email: p.user.email });
              // A device already signed in as another user (who didn't log out) stays theirs:
              // this user boots with their own identity, and nothing of the other's merges into
              // it or shows to them. Only an anonymous visitor or a lead merges into a user.
              const deviceOwner = (
                await db.query<{ role: string }>(
                  "SELECT role FROM contacts WHERE workspace_id=$1 AND id=$2",
                  [p.workspaceId, visitor.contactId],
                )
              ).rows[0];
              if (
                deviceOwner?.role !== "user" ||
                visitor.contactId === identity.contactId
              )
                await mergeVisitorIdentity(
                  db,
                  p.workspaceId,
                  visitor.identityId,
                  identity.contactId,
                );
              // P1b: their companies, only from the signed token (never a legacy HMAC proof or
              // an unsigned field), and only while the workspace allows it.
              if (p.user.jwt) {
                const claims = decodeJwt(p.user.jwt);
                await applyCompanyClaim(db, p.workspaceId, identity.contactId, claims.companies);
                // P4b1: and their attributes, each only where the messenger may write it.
                await applyMessengerAttributes(db, p.workspaceId, identity.contactId, claims.attributes);
              }
            }
            const sessionId = crypto.randomUUID(),
              proofExpiry = verified
                ? p.user.jwt
                  ? Number(decodeJwt(p.user.jwt).exp)
                  : Number(p.user.hmac.expiresAt)
                : Infinity;
            const expires = Math.min(
              Math.floor(Date.now() / 1000) + (verified ? 900 : 86400),
              proofExpiry,
            );
            let locale =
              typeof p.locale === "string" && p.locale.length < 50
                ? p.locale
                : (b.settings.locale ?? "en");
            try {
              locale = Intl.getCanonicalLocales(locale)[0];
            } catch {
              locale = "en";
            }
            // Messenger M3: only the interface languages the brand offers; others get its own.
            const general = await generalOf(db, p.workspaceId, b.settings);
            if (general) {
              const own = String(b.settings.locale ?? "en");
              const offered = [own, ...general.languages];
              locale =
                offered.find((l) => l === locale) ??
                offered.find((l) => l === locale.split("-")[0]) ??
                offered.find(
                  (l) => l.split("-")[0] === locale.split("-")[0],
                ) ??
                own;
            }
            const timezone = originTimezone(p.timezone);
            await db.query(
              "INSERT INTO messenger_sessions(workspace_id,id,brand_id,identity_id,secret_hash,expires_at,page_url,locale,origin_timezone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
              [
                p.workspaceId,
                sessionId,
                b.id,
                identity.identityId,
                await digest(sessionId),
                new Date(expires * 1000).toISOString(),
                pageUrl(p.pageUrl),
                locale,
                timezone ?? null,
              ],
            );
            return {
              session: {
                workspace: p.workspaceId,
                brandId: b.id,
                identityId: identity.identityId,
                sessionId,
                verified,
                originTimezone: timezone,
                locale,
              },
              expires,
              brand: await bootBrand(db, p.workspaceId, b, apiOrigin),
              // A verified customer's first name, for the welcome greeting (messenger M1).
              ...(verified &&
              typeof p.user?.name === "string" &&
              p.user.name.trim()
                ? {
                    profile: {
                      firstName: p.user.name
                        .trim()
                        .split(/\s+/)[0]
                        .slice(0, 40),
                    },
                  }
                : {}),
              locale,
              // One source for office hours: the calendar that applies (phase 06, step C).
              // Messenger M3: on Home, or only once a team has the conversation.
              availability:
                general?.replyTimes === "after_team"
                  ? null
                  : await availabilityFor(
                      db,
                      p.workspaceId,
                      { brandId: b.id },
                      locale,
                    ),
              replyTime:
                general?.replyTimes === "after_team"
                  ? null
                  : await expectedReply(db, p.workspaceId, b.id),
              capabilities: {
                // The brand's help center in the messenger's Help space (phase 07, B2).
                help: await helpAvailable(db, p.workspaceId, b.id),
                // The portal is for verified customers; the messenger links to it for them.
                tickets:
                  verified &&
                  (
                    await db.query(
                      "SELECT 1 FROM workspace_features WHERE workspace_id=$1 AND name='portal_v1' AND enabled",
                      [p.workspaceId],
                    )
                  ).rows.length > 0,
                queue: true,
                attachments: !!env.attachments,
                realtime: !!env.realtimeUrl,
              },
            };
          },
        );
      }),
  );
  const token = await sign(
    result.session,
    env,
    result.expires,
    "messenger",
  );
  return {
    ...result,
    token,
    realtime: env.realtimeUrl
      ? {
          url: env.realtimeUrl,
          ticket: await sign(
            { sessionToken: token },
            env,
            Math.floor(Date.now() / 1000) + 60,
            "realtime",
          ),
        }
      : null,
  };
}
async function sessionClaims(
  req: Request,
  env: ApiEnvironment,
): Promise<Session> {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const c = await claims(token, env, "messenger");
  assert(
    typeof c.workspace === "string" &&
      typeof c.brandId === "string" &&
      typeof c.identityId === "string" &&
      typeof c.sessionId === "string",
    "SESSION_INVALID",
    "Session unavailable.",
    401,
  );
  return { ...(c as unknown as Session), expiresAt: Number(c.exp) };
}
async function validateSession(db: Sql, s: Session) {
  assert(
    (
      await db.query(
        "SELECT s.id FROM messenger_sessions s JOIN workspace_features f ON f.workspace_id=s.workspace_id AND f.name='messenger_v2' AND f.enabled WHERE s.workspace_id=$1 AND s.id=$2 AND s.identity_id=$3 AND s.brand_id=$4 AND s.revoked_at IS NULL AND s.expires_at>now()",
        [s.workspace, s.sessionId, s.identityId, s.brandId],
      )
    ).rows.length,
    "SESSION_EXPIRED",
    "Your session expired. Please reconnect.",
    401,
  );
}
export async function requireSession(
  req: Request,
  env: ApiEnvironment,
): Promise<Session> {
  const s = await sessionClaims(req, env);
  await tenant(env.connect, s.workspace, (db) => validateSession(db, s));
  return s;
}
async function inboxEnabled(db: Sql, workspace: string) {
  assert(
    (
      await db.query(
        "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='agent_inbox_v1' AND enabled",
        [workspace],
      )
    ).rows.length,
    "FEATURE_DISABLED",
    "The new agent inbox is not enabled.",
    404,
  );
}
export async function socketContext(
  token: string,
  env: ApiEnvironment,
): Promise<{ session: RealtimeSession; token: string }> {
  const c = await claims(token, env, "realtime");
  if (c.agent && typeof c.agent === "object") {
    const a = c.agent as Record<string, unknown>;
    assert(
      typeof a.workspace === "string" && typeof a.principal === "string",
      "SESSION_INVALID",
      "Agent session unavailable.",
      401,
    );
    const workspace = a.workspace,
      principal = a.principal;
    const teammate = await tenant(env.connect, workspace, async (db) => {
      if (a.inbox === true) await inboxEnabled(db, workspace);
      if (typeof a.agentSessionId === "string") assert(await sessionLive(db, workspace, a.agentSessionId), "SESSION_EXPIRED", "You're signed out. Sign in again.", 401);
      else await assertPlatformAllowed(db, workspace, principal);
      return authorize(db, workspace, principal, "conversations.read");
    });
    return {
      session: {
        kind: "agent",
        inbox: a.inbox === true,
        workspace,
        principal,
        teammateId: teammate.id,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        agentSessionId: typeof a.agentSessionId === "string" ? a.agentSessionId : null,
      },
      token,
    };
  }
  assert(
    typeof c.sessionToken === "string",
    "SESSION_INVALID",
    "Session unavailable.",
    401,
  );
  const req = new Request("https://relay.invalid", {
    headers: { authorization: "Bearer " + c.sessionToken },
  });
  return { session: await requireSession(req, env), token: c.sessionToken };
}
export async function validateRealtime(
  env: ApiEnvironment,
  s: RealtimeSession,
  token: string,
) {
  if (!isAgent(s))
    return requireSession(
      new Request("https://relay.invalid", {
        headers: { authorization: "Bearer " + token },
      }),
      env,
    );
  assert(
    s.expiresAt > Math.floor(Date.now() / 1000),
    "SESSION_EXPIRED",
    "Refresh agent authorization.",
    401,
  );
  await tenant(env.connect, s.workspace, async (db) => {
    if (s.inbox) await inboxEnabled(db, s.workspace);
    await authorize(db, s.workspace, s.principal, "conversations.read");
    // Phase 16 C3a: a Relay session signed out or revoked ends the socket too.
    if (s.agentSessionId) assert(await sessionLive(db, s.workspace, s.agentSessionId), "SESSION_EXPIRED", "You're signed out. Sign in again.", 401);
    // Phase 16 C4a: and platform sign-in stops for all but owners once single sign-on is enforced.
    else await assertPlatformAllowed(db, s.workspace, s.principal);
  });
  return s;
}
export async function realtimeUnread(env: ApiEnvironment, s: RealtimeSession) {
  if (!isAgent(s)) return unreadSnapshot(env, s);
  return tenant(env.connect, s.workspace, async (db) => ({
    viewCounts: s.inbox
      ? await viewCounts(db, s.workspace, [s.teammateId])
      : [],
    ...(s.inbox
      ? {
          notifications: await unreadNotifications(
            db,
            s.workspace,
            s.teammateId,
          ),
        }
      : {}),
    views: (
      await db.query(
        "SELECT view,count::int,version FROM inbox_counters WHERE workspace_id=$1 AND teammate_id=$2",
        [s.workspace, s.teammateId],
      )
    ).rows,
  }));
}
/** Parts in the inbox's first screen, and in each older page loaded by scrolling back. */
const FIRST_SCREEN_PARTS = 50,
  OLDER_PAGE_PARTS = 100;
/** One page of older history for the inbox, below a signed cursor from the first screen. */
export async function agentOlderPage(
  env: ApiEnvironment,
  workspace: string,
  principal: string,
  id: string,
  token: string,
) {
  const c = await claims(token, env, "agent-older");
  assert(
    c.workspace === workspace &&
      c.principal === principal &&
      c.requestedId === id,
    "CURSOR_INVALID",
    "Cursor belongs to another agent.",
    403,
  );
  const { result, personalData } = await tenant(
    env.connect,
    workspace,
    async (db) => {
      await inboxEnabled(db, workspace);
      const result = await olderTimeline(
        db,
        workspace,
        id,
        { type: "teammate", principal },
        c.before as OlderBounds,
        OLDER_PAGE_PARTS,
      );
      assert(
        result.revision === c.revision,
        "CURSOR_INVALID",
        "This conversation changed. Reopen it.",
        409,
      );
      const personalData = await can(
        db,
        workspace,
        principal,
        "contacts.personal_data",
      );
      return { result, personalData };
    },
  );
  return {
    conversation: agentConversation(result.conversation, personalData),
    parts: result.parts,
    older: result.older
      ? await sign(
          {
            workspace,
            principal,
            requestedId: id,
            revision: result.revision,
            before: result.older,
          },
          env,
          Math.floor(Date.now() / 1000) + 86400,
          "agent-older",
        )
      : null,
  };
}
export async function agentHistoryPage(
  env: ApiEnvironment,
  s: AgentSession,
  id: string,
  cursor?: string,
) {
  assert(
    s.expiresAt > Date.now() / 1000,
    "SESSION_EXPIRED",
    "Refresh agent authorization.",
    401,
  );
  let after:
    { revision: string; positions: Record<string, string> } | undefined;
  if (cursor) {
    const c = await claims(cursor, env, "agent-timeline");
    assert(
      c.workspace === s.workspace &&
        c.principal === s.principal &&
        c.requestedId === id,
      "CURSOR_INVALID",
      "Cursor belongs to another agent.",
      403,
    );
    after = c.after as typeof after;
  }
  const { result, personalData } = await tenant(
    env.connect,
    s.workspace,
    async (db) => {
      assert(
        (
          await db.query(
            "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='conversations_v1' AND enabled",
            [s.workspace],
          )
        ).rows.length,
        "FEATURE_DISABLED",
        "Conversation core is not enabled.",
        404,
      );
      if (s.inbox) await inboxEnabled(db, s.workspace);
      const actor: Actor = { type: "teammate", principal: s.principal };
      // The inbox opens on the newest parts; older history loads on demand from
      // /v1/agent/history. Other agent clients keep the full forward replay.
      const result =
        s.inbox && !after
          ? await recentTimeline(db, s.workspace, id, actor, FIRST_SCREEN_PARTS)
          : await timeline(db, s.workspace, id, actor, after);
      const personalData = await can(
        db,
        s.workspace,
        s.principal,
        "contacts.personal_data",
      );
      return { result, personalData };
    },
  );
  const older =
    "older" in result && result.older
      ? await sign(
          {
            workspace: s.workspace,
            principal: s.principal,
            requestedId: id,
            revision: result.revision,
            before: result.older,
          },
          env,
          Math.floor(Date.now() / 1000) + 86400,
          "agent-older",
        )
      : null;
  const recent = "older" in result;
  return {
    ...result,
    hasMore: recent ? false : result.hasMore,
    reset: recent ? true : result.reset,
    older,
    revision: undefined,
    conversation: agentConversation(result.conversation, personalData),
    positions: undefined,
    cursor: await sign(
      {
        workspace: s.workspace,
        principal: s.principal,
        requestedId: id,
        after: {
          revision:
            result.conversation.id +
            ":" +
            String(result.conversation.timeline_revision),
          positions: result.positions,
        },
      },
      env,
      Math.floor(Date.now() / 1000) + 86400,
      "agent-timeline",
    ),
  };
}
export async function unreadSnapshot(env: ApiEnvironment, s: Session) {
  return tenant(env.connect, s.workspace, async (db) => {
    const row = (await customerUnreadSnapshots(db, s.workspace, [s]))[0];
    return {
      unread_count: row?.unread_count ?? 0,
      version: row?.version ?? "0",
    };
  });
}
export async function historyPage(
  env: ApiEnvironment,
  session: Session,
  id: string,
  cursor?: string,
) {
  let after:
    { revision: string; positions: Record<string, string> } | undefined;
  if (cursor) {
    const payload = await claims(cursor, env, "timeline");
    assert(
      payload.sessionId === session.sessionId &&
        payload.workspace === session.workspace &&
        payload.requestedId === id,
      "CURSOR_INVALID",
      "Cursor belongs to a different session.",
      403,
    );
    after = payload.after as typeof after;
  }
  const data = await tenant(env.connect, session.workspace, async (db) => {
    const page = await timeline(
      db,
      session.workspace,
      id,
      {
        type: "contact",
        identityId: session.identityId,
        brandId: session.brandId,
        verified: session.verified,
      },
      after,
    );
    // While waiting: the customer's place in line, and when their team is next open.
    const c = page.conversation;
    return {
      ...page,
      waiting: {
        queue: await queuePosition(db, session.workspace, c.id),
        availability:
          c.status === "open" && c.team_id
            ? await availabilityFor(
                db,
                session.workspace,
                { brandId: c.brand_id, teamId: c.team_id },
                session.locale ?? "en",
              )
            : null,
      },
    };
  });
  const {
    id: canonicalId,
    title,
    status,
    brand_id,
    timeline_revision,
  } = data.conversation;
  return {
    ...data,
    parts: data.parts.map((p) => ({
      ...p,
      display_time: new Intl.DateTimeFormat(session.locale ?? "en", {
        timeZone: session.originTimezone ?? "UTC",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(new Date(p.created_at)),
    })),
    conversation: {
      id: canonicalId,
      title,
      status,
      brand_id,
      timeline_revision,
    },
    waiting: data.waiting,
    positions: undefined,
    cursor: await sign(
      {
        workspace: session.workspace,
        sessionId: session.sessionId,
        requestedId: id,
        after: {
          revision:
            data.conversation.id +
            ":" +
            String(data.conversation.timeline_revision),
          positions: data.positions,
        },
      },
      env,
      Math.floor(Date.now() / 1000) + 86400,
      "timeline",
    ),
  };
}

/**
 * What an unexpected error log may say: the error class, a PostgreSQL SQLSTATE code if there is
 * one (for example 40P01, a deadlock), and the source file and line where it was thrown. Never
 * the message or any request data, which can contain customer details.
 */
export function errorFingerprint(error: unknown) {
  const type = error instanceof Error ? error.name : typeof error;
  const raw = (error as { code?: unknown } | null)?.code;
  const code =
    typeof raw === "string" && /^[0-9A-Z]{5}$/.test(raw) ? raw : undefined;
  const frame = (error instanceof Error ? (error.stack ?? "") : "")
    .split("\n")
    .slice(1)
    .map((line) =>
      line.match(
        /((?:server|scripts|workers|app|lib)\/[\w./-]+\.[jt]sx?):(\d+)/,
      ),
    )
    .find((m) => m);
  return {
    type,
    ...(code ? { code } : {}),
    ...(frame ? { at: `${frame[1]}:${frame[2]}` } : {}),
  };
}
/**
 * Phase 17 O1: every API request is a span. It continues the caller's trace (`traceparent`, as the
 * messenger sends for each action) or starts one, and answers with its own `traceparent`.
 */
export async function handleApi(
  req: Request,
  env: ApiEnvironment,
): Promise<Response> {
  const started = performance.now();
  const path = new URL(req.url).pathname;
  return span(
    routeName(req.method, path),
    { kind: "server" },
    async (context, attributes) => {
      const response = await routeApi(req, env).catch((e) => {
        countRequest(req.method, path, 500, performance.now() - started);
        throw e;
      });
      attributes.status = response.status;
      // Phase 17 O2: counted for the objectives, added to the minute's rows about once a minute.
      countRequest(req.method, path, response.status, performance.now() - started);
      if (flushDue(Date.now(), env.ops?.flushEveryMs)) {
        const flushing = flushCounters(env.connect);
        if (env.waitUntil) env.waitUntil(flushing);
        else await flushing;
      }
      try {
        response.headers.set("traceparent", traceparentOf(context));
        if (response.headers.has("access-control-allow-origin")) response.headers.set("access-control-expose-headers", "traceparent");
      } catch {
        // A response with immutable headers (a fetched one passed through) keeps its own.
      }
      return response;
    },
    parseTraceparent(req.headers.get("traceparent")),
  );
}
async function routeApi(
  req: Request,
  env: ApiEnvironment,
): Promise<Response> {
  const started = performance.now(),
    url = new URL(req.url),
    origin = req.headers.get("origin");
  let corsOrigin: string | undefined;
  const json = (data: unknown, status = 200) =>
    Response.json(data, {
      status,
      headers: {
        "cache-control": "no-store",
        "server-timing": `relay;dur=${(performance.now() - started).toFixed(3)}`,
        ...(url.pathname.startsWith("/v1/agent/")
          ? {
              "x-relay-storage": "postgresql",
              "x-relay-transport": env.storageTransport ?? "hyperdrive",
            }
          : {}),
        ...(corsOrigin
          ? { "access-control-allow-origin": corsOrigin, vary: "Origin" }
          : {}),
      },
    });
  // Phase 15 D1: the public REST API, its own surface with its own errors and headers.
  // Phase 16 C3a: signing in and out, and invitations, forwarded by the host (no principal yet).
  if (url.pathname.startsWith("/v1/signup/")) return handleSignup(req, env);
  if (url.pathname.startsWith("/v1/auth/")) return handleAuth(req, env);
  // Phase 17 O2: the Operations page and its staff sign-in, on Relay's own host.
  if (url.pathname === "/ops" || url.pathname.startsWith("/ops/")) return handleOps(req, env);
  if (url.pathname === "/rest" || url.pathname.startsWith("/rest/")) return handleRest(req, { connect: env.connect, rateLimiter: env.rateLimiter, storage: env.attachments, webhooks: env.webhooks });
  // Phase 15 D4: OAuth's token and revoke endpoints (RFC 6749 and 7009), for apps' servers.
  if (url.pathname === "/oauth/token") return oauthToken(req, env.connect);
  if (url.pathname === "/oauth/revoke") return oauthRevoke(req, env.connect);
  // The API's reference, generated from its spec.
  if (url.pathname === "/developers" && req.method === "GET")
    return new Response(apiReferenceHtml(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
  try {
    if (req.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin ?? "null",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers":
            "Content-Type, Authorization, Idempotency-Key, traceparent",
          vary: "Origin",
        },
      });
    if (url.pathname.startsWith("/v1/portal/")) {
      // Same-origin only: the portal page and its API share the Relay origin (or a mapped
      // domain). Every change must come from that origin; the session cookie is SameSite=Lax.
      const post = req.method === "POST";
      if (post)
        assert(
          origin === url.origin,
          "FORBIDDEN",
          "Cross-site request refused.",
          403,
        );
      const body = post ? await readBody(req) : {};
      const scope = await portalScope(env.connect, url.host, {
        workspace: post ? body.workspace : url.searchParams.get("workspace"),
        brand: post ? body.brand : url.searchParams.get("brand"),
      });
      const cookie = req.headers.get("cookie");
      const route = url.pathname.slice("/v1/portal/".length);
      const cookieAttributes = `HttpOnly; SameSite=Lax; Path=/${url.protocol === "https:" ? "; Secure" : ""}`;
      if (post && route === "session") {
        const started = await tenant(env.connect, scope.workspace, (db) =>
          startSession(db, scope, env.identityMaster, body),
        );
        const response = json({
          ok: true,
          expiresAt: started.expires.toISOString(),
        });
        response.headers.append(
          "set-cookie",
          `${PORTAL_COOKIE}=${started.token}; Max-Age=${Math.floor(SESSION_MS / 1000)}; ${cookieAttributes}`,
        );
        return response;
      }
      return await tenant(env.connect, scope.workspace, async (db) => {
        const session = await currentSession(db, scope, cookie);
        if (!post && route === "context")
          return json(await portalContext(db, scope, session));
        if (post && route === "logout") {
          const response = json(await endSession(db, scope, session));
          response.headers.append(
            "set-cookie",
            `${PORTAL_COOKIE}=; Max-Age=0; ${cookieAttributes}`,
          );
          return response;
        }
        const signedIn = requirePortalSession(session);
        if (!post && route === "requests")
          return json(await listRequests(db, scope, signedIn));
        if (!post && route === "request")
          return json(
            await readRequest(
              db,
              scope,
              signedIn,
              url.searchParams.get("id") ?? "",
            ),
          );
        if (post && route === "reply")
          return json(
            await replyToRequest(
              db,
              scope,
              signedIn,
              req.headers.get("idempotency-key") ?? "",
              body,
            ),
          );
        throw new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
      });
    }
    // Phase 12 E5: Meta's WhatsApp webhook, per workspace: its set-up check, and signed calls.
    const waHook = /^\/v1\/hooks\/whatsapp\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);
    if (waHook && req.method === "GET") {
      const r = await verifyWhatsAppWebhook(env.connect, waHook[1], url.searchParams);
      return new Response(r.body, { status: r.status, headers: { "content-type": "text/plain" } });
    }
    if (waHook && req.method === "POST") {
      // The signature covers the exact bytes, so the body is read as text (at most 1 MB).
      if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const r = await receiveWhatsAppWebhook(env.connect, env.connectors?.key, waHook[1], raw, req.headers.get("x-hub-signature-256") ?? "");
      return json(r.body, r.status);
    }
    // Phase 13 O1: events from the customer's server, signed with the workspace's identity key.
    if (url.pathname === "/v1/events" && req.method === "POST")
      return json(await apiEvents(env.connect, env.identityMaster, req.headers.get("authorization") ?? "", await readBody(req, 256_000)));
    // Phase 13 O1: a contact's subscriptions, from the signed link in what they're sent.
    const preferences = /^\/v1\/preferences\/([A-Za-z0-9_.-]{10,600})$/.exec(url.pathname);
    if (preferences && (req.method === "GET" || req.method === "POST")) return preferencePage(env.connect, env.sessionSecret, preferences[1], req);
    // Phase 13 O4a: an outbound email's open image, its links, and its unsubscribe link (the footer's
    // GET opens the preference page; mail apps' one-click POST, RFC 8058, unsubscribes). Each names
    // only the entry's random token. O6c: `s` is where a survey sent by email is answered.
    const tracked = /^\/v1\/email\/(o|c|u|s)\/([A-Za-z0-9_-]{1,100})\/([a-z0-9]{24}|test)(?:\/(\d{1,3}))?$/.exec(url.pathname);
    if (tracked) {
      const [, kind, w, token, n] = tracked;
      if (kind === "o" && req.method === "GET" && n === undefined) return trackOpen(env.connect, w, token);
      if (kind === "c" && req.method === "GET" && n !== undefined) return trackClick(env.connect, env.sessionSecret, w, token, Number(n));
      if (kind === "u" && (req.method === "GET" || req.method === "POST") && n === undefined) return unsubscribe(env.connect, env.sessionSecret, w, token, req, url.origin);
      if (kind === "s" && (req.method === "GET" || req.method === "POST")) {
        const r = await surveyPage(env.connect, w, token, n === undefined ? null : Number(n), req, url.origin);
        if (r.rated) await env.notify?.(w, r.rated);
        return r.response;
      }
    }
    // Phase 12 E9: a call's steps, per workspace (Twilio's signature), each answered with TwiML.
    const voice = /^\/v1\/hooks\/voice\/([A-Za-z0-9_-]{1,100})\/([a-z_]{1,20})$/.exec(url.pathname);
    if (voice && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 100_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 100_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const r = await voiceHook(
        env.connect,
        { ...env.voice, key: env.connectors?.key, dispatch: env.dispatchJobs },
        voice[1],
        voice[2],
        req.url,
        new URLSearchParams(raw),
        req.headers.get("x-twilio-signature") ?? "",
      );
      return r.twiml ? new Response(r.twiml, { status: r.status, headers: { "content-type": "text/xml" } }) : new Response(null, { status: r.status });
    }
    // Phase 12 E8: Slack's Events API, per workspace (signed over the timestamp and body).
    const slackHook = /^\/v1\/hooks\/slack\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);
    if (slackHook && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const r = await receiveSlackWebhook(
        env.connect,
        env.connectors?.key,
        slackHook[1],
        raw,
        req.headers.get("x-slack-request-timestamp") ?? "",
        req.headers.get("x-slack-signature") ?? "",
      );
      return json(r.body, r.status);
    }
    // Phase 12 E7: Meta's Messenger and Instagram webhook, per workspace: set-up check, and signed calls.
    const metaHook = /^\/v1\/hooks\/meta\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);
    if (metaHook && req.method === "GET") {
      const r = await verifyMetaWebhook(env.connect, metaHook[1], url.searchParams);
      return new Response(r.body, { status: r.status, headers: { "content-type": "text/plain" } });
    }
    if (metaHook && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const r = await receiveMetaWebhook(env.connect, env.connectors?.key, metaHook[1], raw, req.headers.get("x-hub-signature-256") ?? "");
      return json(r.body, r.status);
    }
    // Phase 12 E6: Twilio's webhook, per workspace: a text, or a sent text's status (signed).
    const smsHook = /^\/v1\/hooks\/sms\/([A-Za-z0-9_-]{1,100})\/(message|status)$/.exec(url.pathname);
    if (smsHook && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 100_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 100_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const kind = smsHook[2] as "message" | "status";
      const r = await receiveSmsWebhook(env.connect, env.connectors?.key, smsHook[1], kind, req.url, new URLSearchParams(raw), req.headers.get("x-twilio-signature") ?? "");
      // Twilio is answered with empty TwiML: replies go out through the delivery job, never here.
      return r.status === 200 && kind === "message"
        ? new Response(EMPTY_TWIML, { status: 200, headers: { "content-type": "text/xml" } })
        : new Response(null, { status: r.status === 200 ? 204 : r.status });
    }
    // Phase 16 C10a: the payment provider's events (signed; each once). The signature covers the exact bytes.
    if (url.pathname === "/v1/hooks/stripe" && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const raw = await req.text();
      if (raw.length > 1_000_000) throw new DomainError("BODY_TOO_LARGE", "Request is too large.", 413);
      const r = await receivePaymentWebhook(env.connect, env.billing ?? {}, raw, req.headers.get("stripe-signature") ?? "");
      return json(r.body, r.status);
    }
    // Phase 12 E3: SES's deliveries, bounces and complaints, through SNS (signed; no session).
    if (url.pathname === "/v1/hooks/ses" && req.method === "POST") {
      if (!env.sesReports?.topicArn) throw new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
      // SNS posts JSON as text/plain; messages are at most 256 KB.
      const p = await readBody(req, 300_000);
      const r = await receiveSesNotification(env.connect, env.sesReports, p);
      return json(r.body, r.status);
    }
    // Phase 11 W4: another system calls a workflow's webhook (its secret as a bearer token).
    const hook = /^\/v1\/hooks\/([A-Za-z0-9_-]{1,100})\/workflows\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (hook && req.method === "POST") {
      const p = await readBody(req, 16_000);
      const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
      return json(
        await tenant(env.connect, hook[1], (db) =>
          receiveWebhook(db, hook[1], hook[2], token, req.headers.get("idempotency-key") ?? "", p),
        ),
      );
    }
    if (url.pathname === "/v1/messenger/boot" && req.method === "POST") {
      const p = await readBody(req);
      return json(
        await bootMessenger(env, url.origin, p, req.headers.get("idempotency-key") ?? "", (b) => {
          allowedOrigin(b, origin);
          corsOrigin = origin!;
        }),
      );
    }
    if (url.pathname === "/v1/messenger/builder" && req.method === "POST") {
      // Phase 13 O8b: the panel a teammate builds a tour or a tooltip with, on the customer's site. It's
      // Relay's own frame: only its origin is answered, never the site's.
      assert(origin === url.origin, "FORBIDDEN", "Cross-site request refused.", 403);
      // As large as a draft may be (50,000), and what's round it.
      const p = await readBody(req, 60_000);
      const w = typeof p.workspaceId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(p.workspaceId) ? p.workspaceId : "";
      assert(w, "BOOT_INVALID", "Workspace is required.");
      const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
      return json(
        await tenant(env.connect, w, async (db) => {
          if (p.action === "open") return openBuilder(db, w, { code: String(p.code ?? ""), origin: String(p.origin ?? "") });
          if (p.action === "read") return readBuilder(db, w, token);
          if (p.action === "save") return saveBuilder(db, w, token, p);
          if (p.action === "end") return endBuilder(db, w, token);
          throw new DomainError("INVALID_OUTBOUND", "Say open, read, save or end.", 400);
        }),
      );
    }
    if (url.pathname.startsWith("/v1/agent/")) {
      assert(
        (req.method === "GET" &&
          [
            "/v1/agent/inbox",
            "/v1/agent/views",
            "/v1/agent/view-page",
            "/v1/agent/search",
            "/v1/agent/job",
            "/v1/agent/attachment/content",
            "/v1/agent/history",
            "/v1/agent/drafts",
            "/v1/agent/notifications",
            "/v1/agent/macros",
            "/v1/agent/context",
            "/v1/agent/ai-answers",
            "/v1/agent/ai-approval",
            "/v1/agent/ai-audit",
            "/v1/agent/trace",
            "/v1/agent/trace-lookup",
            "/v1/agent/workflows",
            "/v1/agent/workflow-runs",
            "/v1/agent/workflow-estimate",
            "/v1/agent/workflow-conversations",
            "/v1/agent/suppressions",
            "/v1/agent/deliveries",
            "/v1/agent/reply-target",
            "/v1/agent/side-conversations",
            "/v1/agent/whatsapp-settings",
            "/v1/agent/sms-settings",
            "/v1/agent/meta-settings",
            "/v1/agent/community-settings",
            "/v1/agent/voice-settings",
            "/v1/agent/people",
            "/v1/agent/companies",
            "/v1/agent/people-settings",
            "/v1/agent/people-tags",
            "/v1/agent/object-types",
            "/v1/agent/contact-block",
            "/v1/agent/recognition",
            "/v1/agent/attribute-edit",
            "/v1/agent/content-tags",
            "/v1/agent/events-settings",
            "/v1/agent/subscription-settings",
            "/v1/agent/outbound",
            "/v1/agent/outbound-message",
            "/v1/agent/outbound-series",
            "/v1/agent/outbound-series-people",
            "/v1/agent/outbound-email",
            "/v1/agent/survey-words",
            "/v1/agent/reporting-status",
            "/v1/agent/live-dashboard",
            "/v1/agent/developer-settings",
            "/v1/agent/developer-webhooks",
            "/v1/agent/developer-apps",
            "/v1/agent/app-directory",
            "/v1/agent/oauth-consent",
            "/v1/agent/canvas-apps",
            "/v1/agent/audit",
            "/v1/agent/account",
            "/v1/agent/security-sessions",
            "/v1/agent/security-access",
            "/v1/agent/sso-settings",
            "/v1/agent/data-requests",
            "/v1/agent/retention",
            "/v1/agent/data-protection",
            "/v1/agent/links",
            "/v1/agent/link-verdict",
            "/v1/agent/support-access",
            "/v1/agent/seats",
            "/v1/agent/health-check",
            "/v1/agent/plan",
            "/v1/agent/onboarding",
            "/v1/agent/workspaces",
            "/v1/agent/test-deliveries",
            "/v1/agent/promotable",
            "/v1/agent/promotions",
            "/v1/agent/usage",
            "/v1/agent/usage-units",
            "/v1/agent/ai-providers",
            "/v1/agent/import",
            "/v1/agent/invoices",
            "/v1/agent/invoice",
            "/v1/agent/invoice-units",
            "/v1/agent/invoice-pdf",
            "/v1/agent/invitations",
            "/v1/agent/developer-webhook-deliveries",
            "/v1/agent/developer-webhook-delivery",
            "/v1/agent/email-message",
            "/v1/agent/email-settings",
            "/v1/agent/ai-settings",
            "/v1/agent/copilot-access",
            "/v1/agent/copilot-settings",
            "/v1/agent/copilot-translations",
            "/v1/agent/copilot-triage",
            "/v1/agent/copilot-similar",
            "/v1/agent/zoe",
            "/v1/agent/bulk",
            "/v1/agent/ticket-types",
            "/v1/agent/ticket-preview",
            "/v1/agent/tickets",
            "/v1/agent/ticket-broadcast",
            "/v1/agent/calendars",
            "/v1/agent/calendar-resolve",
            "/v1/agent/sla-policies",
            "/v1/agent/portal-settings",
            "/v1/agent/teams",
            "/v1/agent/assignment-settings",
            "/v1/agent/workload",
            "/v1/agent/knowledge",
            "/v1/agent/knowledge-record",
            "/v1/agent/knowledge-file",
            "/v1/agent/knowledge-sources",
            "/v1/agent/knowledge-source",
            "/v1/agent/knowledge-index",
            "/v1/agent/knowledge-retrieve",
            "/v1/agent/knowledge-health",
            "/v1/agent/settings",
            "/v1/agent/tags",
            "/v1/agent/attributes",
            "/v1/agent/teammates",
            "/v1/agent/roles",
            "/v1/agent/brands",
            "/v1/agent/messenger",
            "/v1/agent/messenger-asset",
            "/v1/agent/help-centers",
            "/v1/agent/help-center",
            "/v1/agent/help-insights",
            "/v1/agent/help-preview",
          ].includes(url.pathname)) ||
          (req.method === "POST" &&
            [
              "/v1/agent/command",
              "/v1/agent/promote",
              "/v1/agent/promotions",
              "/v1/agent/views",
              "/v1/agent/drafts",
              "/v1/agent/notifications",
              "/v1/agent/macros",
              "/v1/agent/bulk",
              "/v1/agent/ticket-types",
              "/v1/agent/tickets",
              "/v1/agent/calendars",
              "/v1/agent/sla-policies",
              "/v1/agent/portal-settings",
              "/v1/agent/teams",
              "/v1/agent/teammate-limits",
              "/v1/agent/assignment-settings",
              "/v1/agent/presence",
              "/v1/agent/next",
              "/v1/agent/knowledge",
              "/v1/agent/knowledge-files",
              "/v1/agent/knowledge-sources",
              "/v1/agent/knowledge-index",
              "/v1/agent/knowledge-health",
              "/v1/agent/settings",
              "/v1/agent/tags",
              "/v1/agent/attributes",
              "/v1/agent/teammates",
              "/v1/agent/roles",
              "/v1/agent/brands",
              "/v1/agent/messenger",
              "/v1/agent/messenger-assets",
              "/v1/agent/ai-settings",
              "/v1/agent/zoe-identity",
              "/v1/agent/zoe-playground",
              "/v1/agent/copilot",
              "/v1/agent/copilot-settings",
              "/v1/agent/copilot-translating",
              "/v1/agent/copilot-translation-rating",
              "/v1/agent/zoe-guidance",
              "/v1/agent/zoe-specialist",
              "/v1/agent/zoe-review",
              "/v1/agent/zoe-monitors",
              "/v1/agent/zoe-connector",
              "/v1/agent/zoe-procedure",
              "/v1/agent/ai-approval",
              "/v1/agent/workflow",
              "/v1/agent/workflow-run",
              "/v1/agent/workflow-simulate",
              "/v1/agent/suppression",
              "/v1/agent/delivery",
              "/v1/agent/side-conversation",
              "/v1/agent/whatsapp-settings",
              "/v1/agent/sms-settings",
              "/v1/agent/meta-settings",
              "/v1/agent/community-settings",
              "/v1/agent/voice-settings",
              "/v1/agent/people",
              "/v1/agent/companies",
              "/v1/agent/people-settings",
              "/v1/agent/people-tags",
              "/v1/agent/object-types",
              "/v1/agent/contact-block",
              "/v1/agent/recognition",
              "/v1/agent/attribute-edit",
            "/v1/agent/content-tags",
              "/v1/agent/events-settings",
              "/v1/agent/subscription-settings",
              "/v1/agent/outbound-message",
              "/v1/agent/outbound-series",
              "/v1/agent/outbound-builder",
              "/v1/agent/outbound-settings",
              "/v1/agent/outbound-email",
              "/v1/agent/outbound-list",
              "/v1/agent/survey-export",
              "/v1/agent/report-metric",
              "/v1/agent/report-flow",
              "/v1/agent/developer-token",
              "/v1/agent/developer-webhook",
              "/v1/agent/developer-app",
              "/v1/agent/oauth-consent",
              "/v1/agent/canvas",
              "/v1/agent/audit",
              "/v1/agent/account",
              "/v1/agent/security-sessions",
              "/v1/agent/security-access",
              "/v1/agent/sso-settings",
              "/v1/agent/data-requests",
              "/v1/agent/retention",
              "/v1/agent/data-protection",
              "/v1/agent/links",
              "/v1/agent/link-verdict",
              "/v1/agent/support-access",
              "/v1/agent/help",
              "/v1/agent/seats",
              "/v1/agent/plan",
              "/v1/agent/first-run",
              "/v1/agent/checklist",
              "/v1/agent/workspaces",
              "/v1/agent/usage",
              "/v1/agent/ai-providers",
            "/v1/agent/import",
              "/v1/agent/invoices",
              "/v1/agent/invitations",
              "/v1/agent/email-settings",
              "/v1/agent/help-centers",
              "/v1/agent/realtime-ticket",
              "/v1/agent/search/reindex",
              "/v1/agent/unread/rebuild",
              "/v1/agent/attachment/prepare",
              "/v1/agent/attachment/complete",
            ].includes(url.pathname)),
        "NOT_FOUND",
        "Endpoint unavailable.",
        404,
      );
      const proof =
        req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      let c;
      try {
        c = (
          await jwtVerify(proof, bytes(env.bridgeSecret), {
            algorithms: ["HS256"],
            audience: "relay-agent",
            issuer: "relay-sites",
          })
        ).payload;
      } catch {
        throw new DomainError(
          "FORBIDDEN",
          "Agent authentication required.",
          401,
        );
      }
      assert(
        (typeof c.workspace === "string" || typeof c.address === "string") && (typeof c.principal === "string" || typeof c.session === "string"),
        "FORBIDDEN",
        "Agent authentication required.",
        401,
      );
      // Phase 17 L1a: a host on Relay's domain names the workspace's address; resolved before any route.
      const proofWorkspace = await workspaceFromProof(env.connect, c);
      // Phase 16 C3a: a Relay session is resolved here, on every request (revoked or expired: signed out).
      const client = {
        ip: typeof c.ip === "string" ? c.ip : null,
        userAgent: typeof c.ua === "string" ? c.ua : null,
        origin: typeof c.origin === "string" ? c.origin : null,
      };
      // Phase 16 C7b: a Relay support session is its own kind (read-only, under a grant).
      const signedIn =
        typeof c.session === "string"
          ? isSupportToken(c.session)
            ? await resolveSupportSession(env.connect, proofWorkspace, c.session)
            : await resolveSession(env.connect, proofWorkspace, c.session, client)
          : null;
      const sessionId = signedIn?.sessionId ?? null;
      let workspace = proofWorkspace;
      const principal = signedIn ? signedIn.principal : (c.principal as string);
      // The paired test workspace (docs/TEST_WORKSPACE_PLAN.md): a teammate may work in their
      // workspace's test pair with the session they already have. The session itself stays bound
      // to the workspace it was issued for — resolved above, in that workspace — and the pair and
      // this teammate's place in it are checked here, before any route runs.
      if (typeof c.actAs === "string" && c.actAs !== workspace) {
        assert(!isSupport(principal), "SUPPORT_READ_ONLY", "Relay support reads the workspace it was granted.", 403);
        assert(
          await mayActIn(env.connect, workspace, c.actAs, principal),
          "WORKSPACE_NOT_YOURS",
          "You can't work in that workspace.",
          403,
        );
        workspace = c.actAs;
      }
      // Phase 16 C7b: Relay support only reads (refused here, before any route), and each page it opens is audited.
      if (isSupport(principal)) {
        assert(req.method === "GET", "SUPPORT_READ_ONLY", "Relay support has read-only access to this workspace.", 403);
        await recordSupportView(env.connect, workspace, principal, url);
      }
      const inbox = c.inbox === true;
      const actor: Actor = {
        type: "teammate",
        principal,
        originTimezone: originTimezone(c.timezone),
      };
      await tenant(env.connect, workspace, async (db) => {
        // Phase 16 C3b: the app's IP allowlist, however the teammate signed in.
        await assertNetwork(db, workspace, "app", client.ip);
        // Phase 16 C4a: platform sign-in, with single sign-on enforced, is for owners only.
        if (!sessionId) await assertPlatformAllowed(db, workspace, principal);
        if (
          inbox ||
          url.pathname.startsWith("/v1/agent/attachment/") ||
          url.pathname === "/v1/agent/history" ||
          url.pathname === "/v1/agent/drafts" ||
          url.pathname === "/v1/agent/notifications" ||
          url.pathname === "/v1/agent/macros" ||
          url.pathname === "/v1/agent/context" ||
          url.pathname === "/v1/agent/bulk" ||
          url.pathname.startsWith("/v1/agent/ticket") ||
          url.pathname.startsWith("/v1/agent/calendar") ||
          url.pathname === "/v1/agent/sla-policies" ||
          url.pathname === "/v1/agent/portal-settings" ||
          url.pathname === "/v1/agent/teams" ||
          url.pathname === "/v1/agent/teammate-limits" ||
          url.pathname === "/v1/agent/assignment-settings" ||
          url.pathname === "/v1/agent/workload" ||
          url.pathname === "/v1/agent/presence" ||
          url.pathname === "/v1/agent/next" ||
          url.pathname.startsWith("/v1/agent/knowledge") ||
          url.pathname.startsWith("/v1/agent/help-center") ||
          url.pathname === "/v1/agent/help-insights" ||
          ["/v1/agent/views", "/v1/agent/view-page"].includes(url.pathname)
        )
          await inboxEnabled(db, workspace);
        assert(
          (
            await db.query(
              "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='conversations_v1' AND enabled",
              [workspace],
            )
          ).rows.length,
          "FEATURE_DISABLED",
          "Conversation core is not enabled.",
          404,
        );
      });
      if (req.method === "POST") {
        const p = await readBody(
          req,
          bodyLimit(url.pathname.replace("/v1/agent/", "")),
        );
        assert(
          c.digest === (await digest(p)) &&
            c.method === req.method &&
            c.path === url.pathname &&
            c.key === req.headers.get("idempotency-key"),
          "FORBIDDEN",
          "Request signature does not match.",
          401,
        );
        if (url.pathname === "/v1/agent/realtime-ticket") {
          await tenant(env.connect, workspace, (db) =>
            authorize(db, workspace, principal, "conversations.read"),
          );
          return json({
            url: env.realtimeUrl,
            ticket: await sign(
              { agent: { workspace, principal, inbox, agentSessionId: sessionId } },
              env,
              Math.floor(Date.now() / 1000) + 60,
              "realtime",
            ),
          });
        }
        if (url.pathname === "/v1/agent/help-centers")
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "help-centers:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => changeHelpCenter(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/knowledge")
          return json(
            await tenant(env.connect, workspace, (db) =>
              // A retried create or publish returns the first result instead of repeating it.
              once(
                db,
                workspace,
                "knowledge:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => changeKnowledge(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/settings")
        {
          // Settings (S1): your profile, notifications, and the workspace's General page.
          const saved = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "settings:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () => saveSettings(db, workspace, principal, p),
            ),
          );
          // The workspace's name is in everyone's account menu: every open app reloads it.
          if (p.section === "general") await env.notify?.(workspace, "");
          return json(saved);
        }
        if (url.pathname === "/v1/agent/knowledge-health") {
          // Phase 07 C2b: "Check now" for near-duplicates, and "Not duplicates" on a pair.
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "knowledge-health:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () => changeHealth(db, workspace, principal, p),
            ),
          );
          if (p.action === "check") await env.dispatchJobs?.(workspace);
          return json(result);
        }
        if (url.pathname === "/v1/agent/knowledge-index") {
          // Phase 07 C2a: re-embed everything beside the active index version.
          assert(
            p.action === "rebuild",
            "INVALID_ACTION",
            "Choose an index action.",
          );
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "knowledge-index:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () => rebuildIndex(db, workspace, principal, env.knowledgeIndex),
            ),
          );
          await env.dispatchJobs?.(workspace);
          return json(result, 202);
        }
        if (url.pathname === "/v1/agent/knowledge-sources") {
          // Phase 07 C1b: websites synced into knowledge.
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "knowledge-sources:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () => changeSource(db, workspace, principal, env.sync ?? {}, p),
            ),
          );
          if ("jobId" in result) await env.dispatchJobs?.(workspace);
          return json(result, "jobId" in result ? 202 : 200);
        }
        if (url.pathname === "/v1/agent/knowledge-files") {
          // Phase 07 C1a: uploads for file records, article images and help center images.
          assert(
            env.attachments,
            "ATTACHMENTS_UNAVAILABLE",
            "File uploads are unavailable.",
            503,
          );
          const storage = env.attachments;
          const key = req.headers.get("idempotency-key") ?? "";
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "knowledge-files:" + principal,
              key,
              p,
              (): Promise<Record<string, unknown>> =>
                p.op === "prepare"
                  ? prepareKnowledgeFile(db, workspace, principal, storage, p)
                  : p.op === "complete"
                    ? completeKnowledgeFile(db, workspace, principal, p)
                    : p.op === "remove"
                      ? removeKnowledgeFile(db, workspace, principal, p)
                      : Promise.reject(
                          new DomainError(
                            "INVALID_FILE",
                            "Choose prepare, complete or remove.",
                            400,
                          ),
                        ),
            ),
          );
          if (Array.isArray(result.keys)) {
            // Stored objects go only after the removal committed; storage keys stay server-side.
            const keys = result.keys as string[];
            await deleteKnowledgeObjects(storage, keys);
            return json({ recordId: result.recordId, removed: keys.length });
          }
          if (p.op === "complete") await env.dispatchJobs?.(workspace);
          return json(result, p.op === "complete" ? 202 : 200);
        }
        if (
          url.pathname === "/v1/agent/presence" ||
          url.pathname === "/v1/agent/next"
        ) {
          const result = await tenant(
            env.connect,
            workspace,
            (db): Promise<unknown> =>
              url.pathname === "/v1/agent/presence"
                ? setPresence(db, workspace, principal, p)
                : nextConversation(db, workspace, principal),
          );
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (
          url.pathname === "/v1/agent/teams" ||
          url.pathname === "/v1/agent/teammate-limits"
        ) {
          // A retried save (a new team, say) is applied once and answers the same.
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              url.pathname.slice(10) + ":" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              (): Promise<Record<string, unknown>> =>
                url.pathname === "/v1/agent/teams"
                  ? saveTeam(db, workspace, principal, p)
                  : saveTeammateLimits(db, workspace, principal, p),
            ),
          );
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (url.pathname === "/v1/agent/assignment-settings") {
          const result = await tenant(env.connect, workspace, (db) =>
            saveAssignmentSettingsOnce(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
          );
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (url.pathname === "/v1/agent/portal-settings")
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "portal-settings:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => portalSettings(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-identity")
          // Phase 08 Z1: Zoe's name, avatars, disclosure and greeting for a brand.
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "zoe-identity:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => saveIdentity(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-specialist")
          // Phase 08 Z3a: a specialist created, changed or removed.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeSpecialist(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-review")
          // Phase 08 C2a: an answer rated, the daily sample size, or a content gap fixed or dismissed.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeReview(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-monitors")
          // Phase 08 C2b: a monitor's setting, or an incident acknowledged or resolved.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeMonitors(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-connector" && p.action === "oauth_finish")
          // Phase 09 D4: back from the provider; its own transactions, with the exchange between.
          return json(await finishOAuth(env.connect, env.connectors, workspace, principal, p));
        if (url.pathname === "/v1/agent/zoe-connector")
          // Phase 09 D1: a data connector created, saved, published, archived, given a credential
          // or tested (a job).
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeConnector(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                env.connectors,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/workflow")
          // Phase 11 W1: a workflow created, saved, published, paused, rolled back, archived or reordered.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeWorkflow(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
            ),
          );
        if (url.pathname === "/v1/agent/email-settings")
          // Phase 12 E2: a brand's support address, or a new inbound address.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeEmailSettings(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, env.emailDomain ?? "inbound.relay.localhost", env.emailSending),
            ),
          );
        if (url.pathname === "/v1/agent/suppression")
          // Phase 12 E1: an address added to the suppression list, or a manual block lifted.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeSuppression(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
            ),
          );
        if (url.pathname === "/v1/agent/delivery")
          // Phase 12 E4: Zoe's held draft on email, sent or discarded by a teammate.
          return json(await tenant(env.connect, workspace, (db) => decideHeld(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/report-metric")
          // Phase 14 R2: one metric for a period, broken down (read-only: a POST for its body).
          return json(await reportMetric(env.connect, env.analytics, workspace, principal, p));
        if (url.pathname === "/v1/agent/developer-app" && p.action === "submit")
          // T3b: a version asked to be listed: checked in this workspace, recorded in the directory.
          return json(await submitToDirectory(env.connect, workspace, principal, p, env.canvas));
        if (url.pathname === "/v1/agent/developer-app" && p.action === "release")
          // T3b: a listed app's version that widens its reach goes to review instead of out.
          return json(await releaseFromWorkspace(env.connect, workspace, principal, p, env.canvas));
        if (url.pathname === "/v1/agent/developer-app" && p.action === "upgrade")
          // T3a: a manager approves the version waiting for an installation here. It reads the app's
          // versions in the app's own workspace first, so it can't run inside this one's transaction.
          return json(await upgradeInstallation(env.connect, workspace, principal, p));
        if (url.pathname === "/v1/agent/developer-app")
          // Phase 15 D4: an app registered (its secret returned once), changed, given a new secret, archived; or one installed here, uninstalled.
          // T3a: and a version published from its draft, or released beyond the sandbox.
          return json(await tenant(env.connect, workspace, (db) => changeApps(db, workspace, principal, p, env.canvas)));
        if (url.pathname === "/v1/agent/account") {
          // Phase 16 C3a: your password, and signing out your devices. C3b: and two-factor (a wrong
          // code is kept, toward the account's lock, then refused).
          const r = await tenant(env.connect, workspace, (db) => changeAccount(db, workspace, principal, sessionId, p, { key: env.connectors?.key ?? env.webhooks?.key }));
          if ("refused" in r) throw r.refused;
          return json(r);
        }
        if (url.pathname === "/v1/agent/invoices")
          // Phase 16 C10a: billing details, adding a card (the provider's page; back with its session), paying an invoice now.
          return json(await tenant(env.connect, workspace, (db) => changeBilling(db, workspace, principal, p, env.billing ?? {}, client.origin)));
        if (url.pathname === "/v1/agent/import")
          // Phase 17 I1: the Intercom connection, and dry runs and imports started, paused, resumed or cancelled.
          return json(await tenant(env.connect, workspace, (db) => changeImport(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, importEnvironment(env))));
        if (url.pathname === "/v1/agent/ai-providers")
          // Phase 16 C9d: a provider's key and model saved (Save and test queues its test), tested, removed; the primary and fallback.
          return json(await tenant(env.connect, workspace, (db) => changeProviders(db, workspace, principal, p, providerEnvironment(env), relayAi(env))));
        if (url.pathname === "/v1/agent/usage")
          // Phase 16 C9b: limits per meter and the spend cap (held messages released when no longer over).
          return json(
            await tenant(env.connect, workspace, async (db) => {
              const limits = await changeLimits(db, workspace, principal, p);
              return { ...(await readUsage(db, workspace, principal, "current")), limits };
            }),
          );
        if (url.pathname === "/v1/agent/seats")
          // Phase 16 C8b: a teammate's seat changed (the ledger and the audit log are written by the database).
          return json(await tenant(env.connect, workspace, (db) => changeSeat(db, workspace, principal, p)));
        // Phase 17 L1b: the first run answered, and the checklist's banner hidden or shown again.
        if (url.pathname === "/v1/agent/first-run") return json(await tenant(env.connect, workspace, (db) => finishFirstRun(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/checklist") return json(await tenant(env.connect, workspace, (db) => changeChecklist(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/plan")
          // Phase 16 C10b: the trial started, an upgrade applied, a downgrade scheduled or called off.
          return json(await tenant(env.connect, workspace, (db) => changePlan(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/promotions")
          // T2b: a promoted help centre look put back, in the workspace it landed in.
          return json(await undoPromotion(env.connect, workspace, principal, p));
        if (url.pathname === "/v1/agent/promote")
          // T2a: one workflow or Zoe's guidance promoted into the production workspace. Not inside
          // this workspace's transaction: it is written, recorded and audited in that one.
          return json(await promote(env.connect, workspace, principal, p, env.attachments));
        if (url.pathname === "/v1/agent/workspaces") {
          // The paired test workspace: built as a tenant of its own, so not inside this one's transaction.
          assert(p.action === "create_test", "INVALID_FIELD", "Unknown workspace change.", 400);
          return json(await createTestWorkspace(env.connect, workspace, principal, env.attachments));
        }
        if (url.pathname === "/v1/agent/help")
          // Phase 17 L3b: Relay's own messenger, signed in as this teammate. Not inside this
          // workspace's transaction: Relay's workspace is read and written in its own.
          return json(
            await openHelp(env.connect, workspace, principal, p, env, (boot) =>
              bootMessenger(env, url.origin, boot, crypto.randomUUID(), () => {}).then((booted) => ({
                api: url.origin,
                workspace: env.help!.workspace,
                brand: env.help!.brand,
                boot: booted,
              })),
            ),
          );
        if (url.pathname === "/v1/agent/support-access")
          // Phase 16 C7b: read-only access for Relay support granted, or revoked.
          return json(await tenant(env.connect, workspace, (db) => changeSupport(db, workspace, principal, p, !!env.support)));
        if (url.pathname === "/v1/agent/links")
          // Phase 16 C7a: a trusted or blocked domain added, or removed.
          return json(await tenant(env.connect, workspace, (db) => changeLinks(db, workspace, principal, p, env.linkReputation?.name ?? null)));
        if (url.pathname === "/v1/agent/link-verdict")
          // Phase 16 C7a: opening a customer's link (refused when blocked; acknowledged and audited when malicious).
          return json(await tenant(env.connect, workspace, (db) => linkVerdict(db, workspace, principal, { ...p, open: true })));
        if (url.pathname === "/v1/agent/data-protection")
          // Phase 16 C6b: redaction rules (a pattern tried, a built-in or custom rule changed) and what reaches the model.
          return json(await tenant(env.connect, workspace, (db) => changeDataProtection(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/retention")
          // Phase 16 C6a: retention policies, what a change would delete, and a run now.
          return json(await tenant(env.connect, workspace, (db) => changeRetention(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/data-requests")
          // Phase 16 C5a: find a person; export or delete everything about them (each a job); an export's signed link.
          return json(await tenant(env.connect, workspace, (db) => changeDataRequests(db, workspace, principal, { storage: env.attachments }, url.origin, p)));
        if (url.pathname === "/v1/agent/sso-settings") {
          // Phase 16 C4a: the SSO connection (its issuer's discovery read before the transaction), domains, group roles, enforcement.
          const ssoEnv = { key: env.connectors?.key ?? env.webhooks?.key, policy: env.sso?.policy };
          // OIDC only: SAML (C4b) has no discovery document; its fields are checked by `changeSso`.
          const oidc = p.action === "connection" && p.protocol !== "saml";
          if (oidc) await tenant(env.connect, workspace, (db) => authorize(db, workspace, principal, "security.manage"));
          const discovered = oidc ? await discover(ssoEnv, p.issuer) : null;
          return json(await tenant(env.connect, workspace, (db) => changeSso(db, workspace, principal, ssoEnv, client, p, discovered)));
        }
        if (url.pathname === "/v1/agent/security-access")
          // Phase 16 C3b: requiring two-factor, a teammate's two-factor turned off, the IP allowlists.
          return json(await tenant(env.connect, workspace, (db) => changeAccess(db, workspace, principal, client, p)));
        if (url.pathname === "/v1/agent/security-sessions")
          // Phase 16 C3a: session limits, and ending anyone's sessions.
          return json(await tenant(env.connect, workspace, (db) => changeSessions(db, workspace, principal, sessionId, p)));
        if (url.pathname === "/v1/agent/invitations")
          // Phase 16 C3a: an invitation made (its link returned once, and emailed) or withdrawn.
          return json(await tenant(env.connect, workspace, (db) => changeInvitations(db, workspace, principal, { key: env.connectors?.key ?? env.webhooks?.key }, client, p)));
        if (url.pathname === "/v1/agent/audit")
          // Phase 16 C1: the audit log's retention changed, or an export asked for (both audited).
          return json(await tenant(env.connect, workspace, (db) => changeAudit(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/canvas")
          // Phase 15 D5: a Canvas app's card drawn or pressed: the app is asked (signed, time-limited) and its answer checked.
          return json(await canvasRequest(env.connect, env.canvas, workspace, principal, p));
        if (url.pathname === "/v1/agent/oauth-consent")
          // Phase 15 D4: approve or deny an app: where to send the teammate back.
          return json(await decideConsent(env.connect, workspace, principal, p as AuthorizeQuery & { decision?: string }));
        if (url.pathname === "/v1/agent/developer-webhook")
          // Phase 15 D3: a webhook created (its secret returned once), changed, rotated, deleted, tested or replayed.
          return json(await tenant(env.connect, workspace, (db) => changeWebhooks(db, workspace, principal, env.webhooks, p)));
        if (url.pathname === "/v1/agent/developer-token")
          // Phase 15 D1: a token made (its text returned this once) or revoked.
          return json(await tenant(env.connect, workspace, (db) => changeDeveloperTokens(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/report-flow")
          // Phase 14 R3: how the period's new conversations were handled (the Reports overview).
          return json(await reportFlow(env.connect, env.analytics, workspace, principal, p));
        if (url.pathname === "/v1/agent/outbound-message")
          // Phase 13 O2: a message created, saved, sized, published (now or later), paused, resumed or archived.
          return json(await tenant(env.connect, workspace, (db) => changeOutboundMessage(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/outbound-series")
          // Phase 13 O9a: a series created, saved, sized, published, paused, resumed or archived, or an email of it sent as a test.
          return json(await tenant(env.connect, workspace, (db) => changeSeries(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/outbound-builder")
          // Phase 13 O8b: a link to build a tour or a tooltip on a page of an allowed website.
          return json(await tenant(env.connect, workspace, (db) => startBuilding(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/outbound-settings")
          // Phase 13 O2: the cap across all outbound, quiet hours and the timezone.
          return json(await tenant(env.connect, workspace, (db) => changeOutboundSettings(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/outbound-list")
          // Phase 13 O4b: a CSV uploaded as a message's list (matched to people; never creating anyone).
          return json(await tenant(env.connect, workspace, (db) => uploadList(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/survey-export")
          // Phase 13 O6b: a survey's responses as CSV (recorded in the audit log).
          return json(await tenant(env.connect, workspace, (db) => exportSurvey(db, workspace, principal, String(p.id ?? ""))));
        if (url.pathname === "/v1/agent/outbound-email")
          // Phase 13 O4a: a brand's postal address and default template, or the domains clicks aren't tracked on.
          return json(await tenant(env.connect, workspace, (db) => changeOutboundEmail(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/companies")
          // Phase 01 P1b: a customer joins or leaves a company, or their role there changes.
          return json(await tenant(env.connect, workspace, (db) => changeCompanies(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/people-settings")
          // Phase 01 P1b: whether the messenger may set a verified user's companies.
          return json(await tenant(env.connect, workspace, (db) => changePeopleSettings(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/content-tags")
          // Phase 01 P4c: a tag put on or taken off an article or an outbound message.
          return json(await tenant(env.connect, workspace, (db) => changeContentTags(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/attribute-edit")
          // Phase 01 P4b1: a customer's or company's attribute, set inline where the inbox may write it.
          return json(await tenant(env.connect, workspace, (db) => editAttribute(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/contact-block")
          // Phase 01 P4a: a person blocked (their open conversations closed) or unblocked.
          return json(await tenant(env.connect, workspace, (db) => changeBlock(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/recognition") {
          // Phase 13 O4d: a visitor who came from an email is that person, isn't, or is separated again.
          const result = await tenant(env.connect, workspace, (db) => decideRecognition(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p));
          await env.notify?.(workspace, String(p.conversationId ?? ""));
          return json(result);
        }
        if (url.pathname === "/v1/agent/object-types")
          // Phase 01 P3: a custom object type, or one of its fields, made, changed or archived.
          return json(await tenant(env.connect, workspace, (db) => changeObjectTypes(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/people-tags")
          // Phase 01 P1c: a tag put on, or taken off, a customer or one of their companies.
          return json(await tenant(env.connect, workspace, (db) => changePeopleTags(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/people")
          // Phase 13 O1: a segment's or draft rules' people, one person, saving or archiving a segment.
          return json(await tenant(env.connect, workspace, (db) => changePeople(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/events-settings")
          // Phase 13 O1: an event described, archived or tracked again.
          return json(await tenant(env.connect, workspace, (db) => changeEvents(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/subscription-settings")
          // Phase 13 O1: a subscription type created, renamed or archived.
          return json(await tenant(env.connect, workspace, (db) => changeSubscriptionTypes(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)));
        if (url.pathname === "/v1/agent/voice-settings")
          // Phase 12 E9: calls: settings, numbers taking calls, buying a number, teammates' phones.
          return json(await tenant(env.connect, workspace, (db) => changeVoice(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, url.origin)));
        if (url.pathname === "/v1/agent/community-settings")
          // Phase 12 E8: a Slack workspace or Discord server connected, checked or disconnected.
          return json(
            await tenant(env.connect, workspace, (db) => changeCommunity(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, url.origin, env.connectors?.key)),
          );
        if (url.pathname === "/v1/agent/meta-settings")
          // Phase 12 E7: a Facebook Page (and its Instagram account) connected, checked or disconnected.
          return json(
            await tenant(env.connect, workspace, (db) => changeMeta(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, url.origin, env.connectors?.key)),
          );
        if (url.pathname === "/v1/agent/sms-settings")
          // Phase 12 E6: the Twilio account, numbers, prices, the HELP reply, consent.
          return json(
            await tenant(env.connect, workspace, (db) => changeSms(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, url.origin, env.connectors?.key)),
          );
        if (url.pathname === "/v1/agent/whatsapp-settings")
          // Phase 12 E5: a WhatsApp number connected, checked or disconnected; templates; opt-ins.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeWhatsApp(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p, url.origin, env.connectors?.key),
            ),
          );
        if (url.pathname === "/v1/agent/side-conversation")
          // Phase 12 E4: a side conversation started, or replied in.
          return json(
            await tenant(env.connect, workspace, (db) => changeSideConversation(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p)),
          );
        if (url.pathname === "/v1/agent/workflow-simulate")
          // Phase 11 W3: a workflow run against a real conversation, read-only (it changes nothing).
          return json(
            await tenant(env.connect, workspace, (db) =>
              simulateWorkflow(db, workspace, principal, p as Parameters<typeof simulateWorkflow>[3]),
            ),
          );
        if (url.pathname === "/v1/agent/workflow-run")
          // Phase 11 W1: a teammate runs a manual workflow on a conversation.
          return json(
            await tenant(env.connect, workspace, (db) =>
              runManually(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
            ),
          );
        if (url.pathname === "/v1/agent/ai-approval")
          // Phase 09 D3: a teammate approves or denies a write Zoe asked to run.
          return json(
            await tenant(env.connect, workspace, (db) =>
              decideApproval(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-procedure")
          // Phase 09 D2: a procedure created, saved, published or archived; or the verification rules.
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeProcedure(db, workspace, principal, req.headers.get("idempotency-key") ?? "", p),
            ),
          );
        if (url.pathname === "/v1/agent/zoe-guidance")
          // Phase 08 Z2: her voice and answer guidance, saved as the next version (or restored).
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeGuidance(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/copilot") {
          // Phase 10 K1: copilot, streamed as it writes. Nothing in the conversation is written.
          return await askCopilot(env.connect, env.ai, workspace, principal, p, req.signal);
        }
        if (url.pathname === "/v1/agent/copilot-settings")
          return json(await tenant(env.connect, workspace, (db) => changeCopilotSettings(db, workspace, principal, p)));
        // Phase 10 K3: reading a conversation translated, and a translation's rating.
        if (url.pathname === "/v1/agent/copilot-translating")
          return json(await tenant(env.connect, workspace, (db) => changeCopilotTranslating(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/copilot-translation-rating")
          return json(await tenant(env.connect, workspace, (db) => rateCopilotTranslation(db, workspace, principal, p)));
        if (url.pathname === "/v1/agent/zoe-playground") {
          // Phase 08 Z1: what Zoe would reply, without a conversation. Nothing is written.
          assert(
            env.ai,
            "AI_AGENT_UNAVAILABLE",
            "The AI agent isn't configured here.",
            503,
          );
          return json(
            await previewAiReply(env.connect, env.ai, workspace, principal, p),
          );
        }
        if (url.pathname === "/v1/agent/ai-settings")
          return json(
            await tenant(env.connect, workspace, (db) =>
              changeAiSettings(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            ),
          );
        if (url.pathname === "/v1/agent/messenger-assets") {
          // Messenger M5: uploading the Home logo, launcher logo and Home background.
          assert(
            env.attachments,
            "ATTACHMENTS_UNAVAILABLE",
            "Image uploads are unavailable.",
            503,
          );
          const storage = env.attachments;
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "messenger-assets:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              (): Promise<Record<string, unknown>> =>
                p.op === "prepare"
                  ? prepareBrandAsset(db, workspace, principal, storage, p)
                  : p.op === "complete"
                    ? completeBrandAsset(db, workspace, principal, p)
                    : Promise.reject(
                        new DomainError(
                          "INVALID_ASSET",
                          "Choose prepare or complete.",
                          400,
                        ),
                      ),
            ),
          );
          // Tidied uploads' objects go only after their rows' removal committed; keys stay here.
          const { removedKeys, ...reply } = result;
          await deleteAssetObjects(storage, removedKeys);
          if ("jobId" in reply) await env.dispatchJobs?.(workspace);
          return json(reply, "jobId" in reply ? 202 : 200);
        }
        if (url.pathname === "/v1/agent/messenger")
          // Messenger settings (M1): the draft, publishing and earlier versions.
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "messenger:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => changeMessenger(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/brands")
          // Settings (S3b): brands, their messenger and identity verification.
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "brands:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => saveBrand(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/sla-policies") {
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              "sla-policies:" + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () => savePolicy(db, workspace, principal, p),
            ),
          );
          await env.dispatchJobs?.(workspace);
          return json(result);
        }
        if (url.pathname === "/v1/agent/calendars")
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "calendars:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                (): Promise<Record<string, unknown>> =>
                  p.op === "assign"
                    ? assignCalendar(db, workspace, principal, p)
                    : publishCalendar(db, workspace, principal, p),
              ),
            ),
          );
        if (url.pathname === "/v1/agent/tickets") {
          const key = req.headers.get("idempotency-key") ?? "";
          const result = await tenant(
            env.connect,
            workspace,
            (db): Promise<unknown> =>
              p.op === "create"
                ? createInternalTicket(db, workspace, principal, key, p)
                : p.op === "broadcast-prepare"
                  ? prepareBroadcast(db, workspace, principal, p)
                  : p.op === "broadcast-commit"
                    ? commitBroadcast(db, workspace, principal, key, p)
                    : Promise.reject(
                        new DomainError(
                          "INVALID_TICKET_OPERATION",
                          "Choose create, broadcast-prepare or broadcast-commit.",
                        ),
                      ),
          );
          if (p.op === "broadcast-commit") await env.dispatchJobs?.(workspace);
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (url.pathname === "/v1/agent/ticket-types")
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                "ticket-types:" + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () => saveTicketType(db, workspace, principal, p),
              ),
            ),
          );
        if (
          url.pathname === "/v1/agent/teammates" ||
          url.pathname === "/v1/agent/roles"
        ) {
          // Settings (S3a): a teammate's role, and the roles themselves.
          const teammates = url.pathname === "/v1/agent/teammates";
          const result = await tenant(env.connect, workspace, (db) =>
            once(
              db,
              workspace,
              (teammates ? "teammates:" : "roles:") + principal,
              req.headers.get("idempotency-key") ?? "",
              p,
              () =>
                teammates
                  ? setTeammateRole(db, workspace, principal, p)
                  : saveRole(db, workspace, principal, p),
            ),
          );
          // Permissions changed: open inboxes re-read what each teammate may do.
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (
          url.pathname === "/v1/agent/tags" ||
          url.pathname === "/v1/agent/attributes"
        ) {
          // Settings (S2b): tags and conversation attributes, archived and never deleted.
          const tags = url.pathname === "/v1/agent/tags";
          return json(
            await tenant(env.connect, workspace, (db) =>
              once(
                db,
                workspace,
                (tags ? "tags:" : "attributes:") + principal,
                req.headers.get("idempotency-key") ?? "",
                p,
                () =>
                  tags
                    ? saveTag(db, workspace, principal, p)
                    : saveAttribute(db, workspace, principal, p),
              ),
            ),
          );
        }
        if (url.pathname === "/v1/agent/bulk") {
          const key = req.headers.get("idempotency-key") ?? "";
          const result = await tenant(
            env.connect,
            workspace,
            (db): Promise<unknown> =>
              p.op === "prepare"
                ? prepareBulk(db, workspace, principal, p)
                : p.op === "commit"
                  ? commitBulk(db, workspace, principal, key, {
                      ...p,
                      timezone: actor.originTimezone ?? "UTC",
                    })
                  : p.op === "undo"
                    ? undoBulk(db, workspace, principal, key, p)
                    : Promise.reject(
                        new DomainError(
                          "INVALID_BULK",
                          "Choose prepare, commit or undo.",
                        ),
                      ),
          );
          if (p.op !== "prepare") await env.dispatchJobs?.(workspace);
          return json(result, p.op === "prepare" ? 200 : 202);
        }
        if (url.pathname === "/v1/agent/macros") {
          if (p.action === "apply") {
            const result = await tenant(env.connect, workspace, (db) =>
              applyMacro(
                db,
                workspace,
                principal,
                req.headers.get("idempotency-key") ?? "",
                p,
              ),
            );
            // Published only after the actions' transaction has committed.
            await env.notify?.(workspace, String(p.conversationId ?? ""));
            return json(result);
          }
          return json(
            await tenant(env.connect, workspace, (db) =>
              saveMacro(db, workspace, principal, p),
            ),
          );
        }
        if (url.pathname === "/v1/agent/notifications") {
          const result = await tenant(env.connect, workspace, (db) =>
            markNotifications(db, workspace, principal, p),
          );
          await env.notify?.(workspace, "");
          return json(result);
        }
        if (url.pathname === "/v1/agent/drafts") {
          const result = await tenant(env.connect, workspace, (db) =>
            saveDraft(db, workspace, principal, p),
          );
          return result.conflict
            ? json(
                {
                  error: {
                    code: "DRAFT_CONFLICT",
                    message: "This draft changed in another tab or device.",
                  },
                  draft: result.draft,
                },
                409,
              )
            : json({ version: result.version });
        }
        if (url.pathname === "/v1/agent/views") {
          const result = await tenant(env.connect, workspace, (db) =>
            mutateView(
              db,
              workspace,
              principal,
              req.headers.get("idempotency-key") ?? "",
              p,
            ),
          );
          await env.dispatchJobs?.(workspace);
          await env.notify?.(workspace, "");
          return json(result, "jobId" in result ? 202 : 200);
        }
        if (url.pathname === "/v1/agent/attachment/prepare") {
          assert(
            env.attachments,
            "ATTACHMENTS_UNAVAILABLE",
            "File uploads are unavailable.",
            503,
          );
          const attachment = await tenant(env.connect, workspace, (db) =>
            prepareAttachment(
              db,
              workspace,
              actor,
              req.headers.get("idempotency-key") ?? "",
              p,
            ),
          );
          return json({
            attachmentId: attachment.id,
            ...(await env.attachments.signUpload(
              attachment.objectKey,
              attachment.type,
              attachment.size,
            )),
          });
        }
        if (url.pathname === "/v1/agent/attachment/complete") {
          assert(
            env.attachments,
            "ATTACHMENTS_UNAVAILABLE",
            "File uploads are unavailable.",
            503,
          );
          const result = await tenant(env.connect, workspace, (db) =>
            completeAttachment(
              db,
              workspace,
              actor,
              req.headers.get("idempotency-key") ?? "",
              p,
            ),
          );
          await env.dispatchJobs?.(workspace);
          return json(result, 202);
        }
        if (url.pathname === "/v1/agent/search/reindex") {
          const jobId = await tenant(env.connect, workspace, async (db) => {
            const t = await authorize(
              db,
              workspace,
              principal,
              "workspace.manage",
            );
            return once(
              db,
              workspace,
              "search.reindex:" + t.id,
              req.headers.get("idempotency-key") ?? "",
              {},
              () =>
                enqueueJob(
                  db,
                  workspace,
                  "search.reindex",
                  {},
                  { teammateId: t.id },
                ),
            );
          });
          await env.dispatchJobs?.(workspace);
          return json({ jobId }, 202);
        }
        if (url.pathname === "/v1/agent/unread/rebuild") {
          const jobId = await tenant(env.connect, workspace, async (db) => {
            const t = await authorize(
              db,
              workspace,
              principal,
              "workspace.manage",
            );
            return once(
              db,
              workspace,
              "unread.rebuild:" + t.id,
              req.headers.get("idempotency-key") ?? "",
              {},
              () =>
                enqueueJob(
                  db,
                  workspace,
                  "customer.unread.rebuild",
                  {},
                  { teammateId: t.id },
                ),
            );
          });
          await env.dispatchJobs?.(workspace);
          return json({ jobId }, 202);
        }
        const result = await tenant(env.connect, workspace, (db) =>
          command(
            db,
            workspace,
            actor,
            req.headers.get("idempotency-key") ?? "",
            p,
          ),
        );
        await env.notify?.(
          workspace,
          "aliases" in result
            ? ""
            : "conversationId" in result
              ? String(result.conversationId)
              : "",
        );
        if ("metricsJobId" in result) await env.dispatchJobs?.(workspace);
        return json(result);
      }
      assert(
        c.method === "GET" && c.path === url.pathname && c.query === url.search,
        "FORBIDDEN",
        "Request signature does not match.",
        401,
      );
      if (url.pathname === "/v1/agent/messenger-asset") {
        // Messenger M5: an uploaded image for Settings' preview, drafts included.
        assert(
          env.attachments?.readClean,
          "ATTACHMENTS_UNAVAILABLE",
          "Images are unavailable.",
          503,
        );
        const file = await tenant(env.connect, workspace, (db) =>
          teammateAsset(db, workspace, principal, url.searchParams.get("id") ?? ""),
        );
        return fileResponse(env.attachments, file, {
          download: false,
          cache: "private, max-age=300",
        });
      }
      if (url.pathname === "/v1/agent/knowledge-file") {
        assert(
          env.attachments?.readClean,
          "ATTACHMENTS_UNAVAILABLE",
          "File downloads are unavailable.",
          503,
        );
        const file = await tenant(env.connect, workspace, (db) =>
          teammateFile(
            db,
            workspace,
            principal,
            url.searchParams.get("id") ?? "",
          ),
        );
        return fileResponse(env.attachments, file, {
          download: !file.image || url.searchParams.get("download") === "1",
          cache: "private, max-age=300",
        });
      }
      if (url.pathname === "/v1/agent/attachment/content") {
        assert(
          env.attachments?.readClean,
          "ATTACHMENTS_UNAVAILABLE",
          "File downloads are unavailable.",
          503,
        );
        const preview = url.searchParams.get("preview") === "true";
        const key = await tenant(env.connect, workspace, (db) =>
          downloadAttachment(
            db,
            workspace,
            actor,
            url.searchParams.get("id") ?? "",
            preview,
          ),
        );
        const file = await env.attachments.readClean(key);
        const headers = new Headers({
          "cache-control": "private, no-store",
          "content-type":
            file.headers.get("content-type") ?? "application/octet-stream",
          "content-disposition": preview ? "inline" : "attachment",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        });
        return new Response(file.body, { status: file.status, headers });
      }
      if (url.pathname === "/v1/agent/zoe") {
        // Phase 08 Z1: Zoe's pages (Overview, Performance, Knowledge gaps, Content, Deploy), and
        // Z2's Guidance (with one saved version, to look at before restoring it).
        const view = url.searchParams.get("view") ?? "overview";
        const version = Number(url.searchParams.get("version") ?? "");
        const read: (
          db: Sql,
          w: string,
          principal: string,
        ) => Promise<unknown> =
          view === "specialists"
            ? readSpecialists
            : view === "review"
            ? readReview
            : view === "monitors"
            ? readMonitors
            : view === "connectors"
            ? readConnectors
            : view === "connector"
            ? (db, w, principal) => readConnector(db, w, principal, url.searchParams.get("id") ?? "")
            : view === "procedures"
            ? readProcedures
            : view === "procedure"
            ? (db, w, principal) => readProcedure(db, w, principal, url.searchParams.get("id") ?? "")
            : view === "incidents"
            ? readIncidents
            : view === "guidance"
            ? url.searchParams.has("version")
              ? (db, w, principal) => readGuidanceVersion(db, w, principal, version)
              : readGuidance
            : view === "performance"
            ? zoePerformance
            : view === "gaps"
              ? zoeGaps
              : view === "content"
                ? zoeContent
                : view === "deploy"
                  ? zoeDeploy
                  : zoeOverview;
        return json(
          await tenant(env.connect, workspace, (db) =>
            read(db, workspace, principal),
          ),
        );
      }
      // Phase 10 K1: what copilot the signed-in teammate may use, and its settings.
      if (url.pathname === "/v1/agent/copilot-access")
        return json(await tenant(env.connect, workspace, (db) => readCopilotAccess(db, workspace, principal)));
      if (url.pathname === "/v1/agent/copilot-settings")
        return json(await tenant(env.connect, workspace, (db) => readCopilotSettings(db, workspace, principal)));
      // Phase 10 K3: translation in one conversation, for the signed-in teammate.
      if (url.pathname === "/v1/agent/copilot-translations")
        return json(await tenant(env.connect, workspace, (db) => readCopilotTranslations(db, workspace, principal, url.searchParams.get("conversation") ?? "")));
      // Phase 10 K4: the conversation's title and topic as copilot set them, and similar resolved ones.
      if (url.pathname === "/v1/agent/copilot-triage")
        return json(await tenant(env.connect, workspace, (db) => readCopilotTriage(db, workspace, principal, url.searchParams.get("conversation") ?? "")));
      if (url.pathname === "/v1/agent/copilot-similar")
        return json(await findSimilarConversations(env.connect, env.ai, workspace, principal, url.searchParams.get("conversation") ?? ""));
      if (url.pathname === "/v1/agent/ai-settings")
        // Phase 08 A2a: the AI agent's handover choices.
        return json(
          await tenant(env.connect, workspace, (db) =>
            readAiSettings(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/workflows")
        // Phase 11 W1: the workflows by trigger, or one (?id=).
        return json(
          await tenant(env.connect, workspace, async (db): Promise<unknown> => {
            const id = url.searchParams.get("id");
            if (!id) return readWorkflows(db, workspace, principal);
            // W4: its webhook's full address, on this API's origin.
            const d = await readWorkflow(db, workspace, principal, id);
            return { ...d, workflow: { ...d.workflow, hook: { ...d.workflow.hook, url: new URL(d.workflow.hook.path, url.origin).href } } };
          }),
        );
      if (url.pathname === "/v1/agent/workflow-estimate")
        // Phase 11 W2: how many recent conversations "who it runs for" lets through (?when=).
        return json(
          await tenant(env.connect, workspace, (db) =>
            estimateWorkflow(db, workspace, principal, url.searchParams.get("when") ?? ""),
          ),
        );
      if (url.pathname === "/v1/agent/email-message")
        // Phase 12 E2: the whole of an email behind a part.
        return json(await tenant(env.connect, workspace, (db) => readEmailMessage(db, workspace, principal, url.searchParams.get("part") ?? "")));
      if (url.pathname === "/v1/agent/email-settings")
        // Phase 12 E2: each brand's inbound address, support address and forwarding.
        return json(await tenant(env.connect, workspace, (db) => readEmailSettings(db, workspace, principal, env.emailDomain ?? "inbound.relay.localhost", env.emailSending)));
      if (url.pathname === "/v1/agent/suppressions")
        // Phase 12 E1: the suppression list (Settings).
        return json(await tenant(env.connect, workspace, (db) => readSuppressions(db, workspace, principal)));
      if (url.pathname === "/v1/agent/deliveries")
        // Phase 12 E1: how a conversation's replies were delivered on its channel.
        return json(
          await tenant(env.connect, workspace, (db) => readDeliveries(db, workspace, principal, url.searchParams.get("conversation") ?? "")),
        );
      if (url.pathname === "/v1/agent/reporting-status")
        // Phase 14 R1: how current reporting's store is, and the metric dictionary.
        return json(await readReportingStatus(env.connect, env.analytics, workspace, principal));
      if (url.pathname === "/v1/agent/developer-settings")
        // Phase 15 D1: personal access tokens and the API's usage (the base URL is this server's own).
        return json(await tenant(env.connect, workspace, (db) => readDeveloperSettings(db, workspace, principal, url.origin + "/rest")));
      // Phase 15 D4: Settings › Developers › Apps, and what an app asks for on the consent screen.
      if (url.pathname === "/v1/agent/developer-apps") {
        const apps = await tenant(env.connect, workspace, (db) => readApps(db, workspace, principal));
        // D5: each installation's placements and error rate, and your apps' rates across workspaces.
        // T3a: what each installation runs, and what waits for a manager's approval.
        return json({
          ...apps,
          canvas: await canvasOverview(env.connect, workspace),
          versions: await readInstallations(env.connect, workspace),
          // T3b: your apps as the directory knows them: listings, reviews and suspensions.
          directory: await directoryStateFor(env.connect, workspace),
        });
      }
      if (url.pathname === "/v1/agent/app-directory") {
        // T3b: Settings › Apps › Directory: what's listed, and which are installed here.
        return json(await readDirectory(env.connect, workspace, principal));
      }
      // Phase 16 C3a: your sign-in and devices; everyone's sessions and their limits; open invitations.
      if (url.pathname === "/v1/agent/account") return json(await tenant(env.connect, workspace, (db) => readAccount(db, workspace, principal, sessionId)));
      if (url.pathname === "/v1/agent/security-sessions") return json(await tenant(env.connect, workspace, (db) => readSessions(db, workspace, principal, sessionId)));
      if (url.pathname === "/v1/agent/security-access") return json(await tenant(env.connect, workspace, (db) => readAccess(db, workspace, principal, client)));
      if (url.pathname === "/v1/agent/retention") return json(await tenant(env.connect, workspace, (db) => readRetention(db, workspace, principal)));
      // Phase 16 C9a: each meter's usage this period or the last, and its units traced to conversations.
      if (url.pathname === "/v1/agent/usage")
        // C9b: with each meter's limit, the spend cap, and what's paused.
        return json(
          await tenant(env.connect, workspace, async (db) => ({ ...(await readUsage(db, workspace, principal, url.searchParams.get("period"))), limits: await readLimits(db, workspace) })),
        );
      if (url.pathname === "/v1/agent/usage-units") return json(await tenant(env.connect, workspace, (db) => readUsageUnits(db, workspace, principal, url.searchParams)));
      // Phase 16 C10a: billing details, the card, the upcoming invoice and those issued; one invoice, its units, its PDF.
      if (url.pathname === "/v1/agent/invoices") return json(await tenant(env.connect, workspace, (db) => readBilling(db, workspace, principal, env.billing ?? {})));
      if (url.pathname === "/v1/agent/invoice") return json(await tenant(env.connect, workspace, (db) => readInvoice(db, workspace, principal, url.searchParams.get("id") ?? "")));
      if (url.pathname === "/v1/agent/invoice-units") return json(await tenant(env.connect, workspace, (db) => readInvoiceUnits(db, workspace, principal, url.searchParams)));
      if (url.pathname === "/v1/agent/invoice-pdf") {
        const data = await tenant(env.connect, workspace, (db) => readInvoice(db, workspace, principal, url.searchParams.get("id") ?? ""));
        // A copy of the bytes, so the response carries a buffer of its own.
        const pdf = (await invoicePdf(data)).slice().buffer as ArrayBuffer;
        return new Response(pdf, {
          headers: {
            "content-type": "application/pdf",
            "content-disposition": `attachment; filename="${data.invoice.number}.pdf"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      // Phase 16 C9d: the workspace's own AI providers (never their keys), and Relay's AI.
      // Phase 17 I1: Settings › Import, the connection (never its token) and the latest runs.
      if (url.pathname === "/v1/agent/import") return json(await tenant(env.connect, workspace, (db) => readImport(db, workspace, principal)));
      if (url.pathname === "/v1/agent/ai-providers") return json(await tenant(env.connect, workspace, (db) => readProviders(db, workspace, principal, relayAi(env))));
      // Phase 16 C8b: who occupies each seat, and this period's seats.
      if (url.pathname === "/v1/agent/seats") return json(await tenant(env.connect, workspace, (db) => readSeats(db, workspace, principal)));
      // Phase 16 C8a: the plan, what each tier includes, and usage of its limits.
      if (url.pathname === "/v1/agent/plan") return json(await tenant(env.connect, workspace, (db) => readPlan(db, workspace, principal)));
      // Phase 17 L1b: the first run (while due) and this teammate's "Get set up" steps.
      if (url.pathname === "/v1/agent/onboarding") return json(await tenant(env.connect, workspace, (db) => readOnboarding(db, workspace, principal)));
      // The paired test workspace: which workspace you are in, and the pair you may switch between.
      if (url.pathname === "/v1/agent/workspaces")
        return json(await tenant(env.connect, workspace, (db) => pairOf(db, workspace)));
      if (url.pathname === "/v1/agent/test-deliveries")
        return json(await tenant(env.connect, workspace, (db) => readTestDeliveries(db, workspace, principal)));
      // T2a: from a test workspace, what it could promote into production and what stands in the
      // way of each (judged in production, where it would land, not in this one).
      if (url.pathname === "/v1/agent/promotable") return json(await readPromotable(env.connect, workspace, principal, env.attachments));
      // T2a: what has been promoted into this workspace, which is its own record of where it came from.
      if (url.pathname === "/v1/agent/promotions") return json(await tenant(env.connect, workspace, (db) => readPromotions(db, workspace, principal)));
      // Phase 16 C7c: the security health check, computed from the settings on each visit.
      if (url.pathname === "/v1/agent/health-check") return json(await tenant(env.connect, workspace, (db) => readHealthCheck(db, workspace, principal, { lookup: !!env.linkReputation })));
      if (url.pathname === "/v1/agent/support-access") return json(await tenant(env.connect, workspace, (db) => readSupport(db, workspace, principal, !!env.support)));
      if (url.pathname === "/v1/agent/links") return json(await tenant(env.connect, workspace, (db) => readLinks(db, workspace, principal, env.linkReputation?.name ?? null)));
      if (url.pathname === "/v1/agent/link-verdict")
        return json(
          await tenant(env.connect, workspace, (db) => linkVerdict(db, workspace, principal, { partId: url.searchParams.get("part"), url: url.searchParams.get("url") })),
        );
      if (url.pathname === "/v1/agent/data-protection") return json(await tenant(env.connect, workspace, (db) => readDataProtection(db, workspace, principal)));
      if (url.pathname === "/v1/agent/data-requests") return json(await tenant(env.connect, workspace, (db) => readDataRequests(db, workspace, principal)));
      if (url.pathname === "/v1/agent/sso-settings") return json(await tenant(env.connect, workspace, (db) => readSso(db, workspace, principal, client)));
      if (url.pathname === "/v1/agent/invitations") return json(await tenant(env.connect, workspace, (db) => readInvitations(db, workspace, principal)));
      if (url.pathname === "/v1/agent/audit") {
        // Phase 16 C1: a page of the audit log, filtered; retention; this teammate's recent exports.
        const q = Object.fromEntries(url.searchParams);
        return json(await tenant(env.connect, workspace, (db) => readAudit(db, workspace, principal, q, env.attachments, url.origin)));
      }
      if (url.pathname === "/v1/agent/canvas-apps")
        // Phase 15 D5: the Canvas apps installed here that draw in a placement.
        return json(await listCanvasApps(env.connect, workspace, principal, url.searchParams.get("placement") ?? "", url.searchParams.get("conversation") ?? undefined));
      if (url.pathname === "/v1/agent/oauth-consent")
        return json(await readConsent(env.connect, workspace, principal, Object.fromEntries(url.searchParams) as AuthorizeQuery));
      // Phase 15 D3: Settings › Developers › Webhooks: the subscriptions, a log page, one delivery.
      if (url.pathname === "/v1/agent/developer-webhooks")
        return json(await tenant(env.connect, workspace, async (db) => ({ webhooks: await listWebhooks(db, workspace, principal), topics: TOPICS })));
      if (url.pathname === "/v1/agent/developer-webhook-deliveries") {
        const after = url.searchParams.get("after");
        return json(
          await tenant(env.connect, workspace, (db) =>
            listDeliveries(db, workspace, principal, url.searchParams.get("id") ?? "", { perPage: 25, after: after ? (JSON.parse(after) as [string, string]) : null }),
          ),
        );
      }
      if (url.pathname === "/v1/agent/developer-webhook-delivery")
        return json(await tenant(env.connect, workspace, (db) => getDelivery(db, workspace, principal, url.searchParams.get("id") ?? "", url.searchParams.get("delivery") ?? "")));
      if (url.pathname === "/v1/agent/live-dashboard")
        // Phase 14 R4: what's happening now, from the live conversations only.
        return json(await tenant(env.connect, workspace, (db) => liveDashboard(db, workspace, principal, { team: url.searchParams.get("team") })));
      if (url.pathname === "/v1/agent/outbound")
        // Phase 13 O2: the messages with their numbers, and the workspace's limits.
        return json(await tenant(env.connect, workspace, (db) => readOutbound(db, workspace, principal)));
      if (url.pathname === "/v1/agent/outbound-message")
        // Phase 13 O2: one message: its draft and what stops it, versions, numbers and latest entries.
        return json(await tenant(env.connect, workspace, (db) => readOutboundMessage(db, workspace, principal, url.searchParams.get("id") ?? "")));
      if (url.pathname === "/v1/agent/outbound-series")
        // Phase 13 O9a: the series with their numbers, or one of them (its draft, problems, versions and numbers).
        return json(await tenant(env.connect, workspace, (db): Promise<unknown> => (url.searchParams.get("id") ? readSeries(db, workspace, principal, url.searchParams.get("id")!) : readSeriesList(db, workspace, principal))));
      if (url.pathname === "/v1/agent/outbound-series-people")
        // Phase 13 O9a: who is in a series and where, or one person's way through it.
        return json(
          await tenant(env.connect, workspace, (db) => {
            const q = (k: string) => url.searchParams.get(k);
            return readSeriesPeople(db, workspace, principal, { id: q("id") ?? "", status: q("status"), block: q("block"), before: q("before"), member: q("member") });
          }),
        );
      if (url.pathname === "/v1/agent/survey-words")
        // Phase 13 O6b: what people wrote for one of a survey's questions.
        return json(
          await tenant(env.connect, workspace, (db) =>
            surveyWords(db, workspace, principal, url.searchParams.get("id") ?? "", url.searchParams.get("question") ?? "", url.searchParams.get("before") ?? undefined),
          ),
        );
      if (url.pathname === "/v1/agent/outbound-email")
        // Phase 13 O4a: Settings › Outbound's email part.
        return json(await tenant(env.connect, workspace, (db) => readOutboundEmail(db, workspace, principal)));
      if (url.pathname === "/v1/agent/companies")
        // Phase 01 P1b: companies for the sidebar's picker.
        return json(await tenant(env.connect, workspace, (db) => findCompanies(db, workspace, principal, url.searchParams.get("q") ?? "")));
      if (url.pathname === "/v1/agent/people-settings")
        // Phase 01 P1b: whether the messenger may set a verified user's companies.
        return json(await tenant(env.connect, workspace, (db) => changePeopleSettings(db, workspace, principal)));
      if (url.pathname === "/v1/agent/object-types")
        // Phase 01 P3: the custom object types, their fields and how many records each has.
        return json(await tenant(env.connect, workspace, (db) => readObjectTypes(db, workspace, principal)));
      if (url.pathname === "/v1/agent/people-tags")
        // Phase 01 P1c: the tags a teammate can put on a customer or company.
        return json(await tenant(env.connect, workspace, (db) => readPeopleTags(db, workspace, principal)));
      if (url.pathname === "/v1/agent/people")
        // Phase 13 O1: segments with their counts, and what rules can name.
        return json(await tenant(env.connect, workspace, (db) => readPeople(db, workspace, principal)));
      if (url.pathname === "/v1/agent/events-settings")
        // Phase 13 O1: the events tracked, and the limit.
        return json(await tenant(env.connect, workspace, (db) => readEvents(db, workspace, principal)));
      if (url.pathname === "/v1/agent/subscription-settings")
        // Phase 13 O1: subscription types and how many chose each way.
        return json(await tenant(env.connect, workspace, (db) => readSubscriptionTypes(db, workspace, principal)));
      if (url.pathname === "/v1/agent/voice-settings")
        // Phase 12 E9: the workspace's call settings, numbers, teammates' phones and recent calls.
        return json(await tenant(env.connect, workspace, (db) => readVoice(db, workspace, principal)));
      if (url.pathname === "/v1/agent/community-settings")
        // Phase 12 E8: the workspace's Slack and Discord connections.
        return json(await tenant(env.connect, workspace, (db) => readCommunity(db, workspace, principal, url.origin)));
      if (url.pathname === "/v1/agent/meta-settings")
        // Phase 12 E7: the workspace's Facebook Pages and linked Instagram accounts.
        return json(await tenant(env.connect, workspace, (db) => readMeta(db, workspace, principal, url.origin)));
      if (url.pathname === "/v1/agent/sms-settings")
        // Phase 12 E6: the workspace's Twilio account, numbers, prices and consents.
        return json(await tenant(env.connect, workspace, (db) => readSms(db, workspace, principal, url.origin)));
      if (url.pathname === "/v1/agent/whatsapp-settings")
        // Phase 12 E5: the workspace's WhatsApp numbers, templates and opt-ins.
        return json(await tenant(env.connect, workspace, (db) => readWhatsApp(db, workspace, principal, url.origin)));
      if (url.pathname === "/v1/agent/side-conversations")
        // Phase 12 E4: a conversation's side conversations.
        return json(
          await tenant(env.connect, workspace, (db) => readSideConversations(db, workspace, principal, url.searchParams.get("conversation") ?? "")),
        );
      if (url.pathname === "/v1/agent/reply-target")
        // Phase 12 E3: where a reply on this conversation goes (the composer says so).
        return json(
          await tenant(env.connect, workspace, (db) => readReplyTarget(db, workspace, principal, url.searchParams.get("conversation") ?? "")),
        );
      if (url.pathname === "/v1/agent/workflow-conversations")
        // Phase 11 W3: conversations to simulate a workflow against (?q=).
        return json(
          await tenant(env.connect, workspace, (db) =>
            simulationConversations(db, workspace, principal, url.searchParams.get("q") ?? ""),
          ),
        );
      if (url.pathname === "/v1/agent/workflow-runs")
        // Phase 11 W1: the run log (filtered), or one run with its steps (?id=).
        return json(
          await tenant(env.connect, workspace, (db): Promise<unknown> => {
            const id = url.searchParams.get("id");
            return id
              ? readRun(db, workspace, principal, id)
              : readRuns(db, workspace, principal, {
                  workflowId: url.searchParams.get("workflow") ?? undefined,
                  conversationId: url.searchParams.get("conversation") ?? undefined,
                  status: url.searchParams.get("status") ?? undefined,
                  trigger: url.searchParams.get("trigger") ?? undefined,
                  before: url.searchParams.get("before") ?? undefined,
                });
          }),
        );
      if (url.pathname === "/v1/agent/trace")
        // Phase 17 O1: one conversation's traces, rebuilt from its records (who manages the workspace, and Relay support).
        return json(await tenant(env.connect, workspace, (db) => readTrace(db, workspace, principal, url.searchParams.get("conversation") ?? "")));
      if (url.pathname === "/v1/agent/trace-lookup")
        // Phase 17 O1: the conversations behind the reference a customer quotes.
        return json(await tenant(env.connect, workspace, (db) => findTrace(db, workspace, principal, url.searchParams.get("code") ?? "")));
      if (url.pathname === "/v1/agent/ai-audit")
        // Phase 09 D4: Zoe's actions in one conversation, in time order (and as text).
        return json(
          await tenant(env.connect, workspace, async (db) => {
            const audit = await readAiAudit(db, workspace, principal, url.searchParams.get("conversation") ?? "");
            return { ...audit, text: auditText(audit) };
          }),
        );
      if (url.pathname === "/v1/agent/ai-approval")
        // Phase 09 D3: one approval, for its card in the conversation.
        return json(
          await tenant(env.connect, workspace, (db) =>
            readApproval(db, workspace, principal, url.searchParams.get("id") ?? ""),
          ),
        );
      if (url.pathname === "/v1/agent/ai-answers")
        // Phase 08: what the AI agent did with each customer message, and why.
        return json(
          await tenant(env.connect, workspace, (db) =>
            aiAnswers(
              db,
              workspace,
              principal,
              url.searchParams.get("conversation") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/context")
        return json(
          await tenant(env.connect, workspace, (db) =>
            conversationContext(
              db,
              workspace,
              principal,
              url.searchParams.get("conversation") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/ticket-types")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listTicketTypes(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/messenger")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readMessenger(
              db,
              workspace,
              principal,
              url.searchParams.get("brand"),
            ),
          ),
        );
      if (url.pathname === "/v1/agent/brands")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listBrands(db, workspace, principal, url.origin),
          ),
        );
      if (url.pathname === "/v1/agent/teammates")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listTeammates(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/roles")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listRoles(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/tags")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listTags(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/attributes")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listAttributes(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/calendars")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listCalendars(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/portal-settings")
        return json(
          await tenant(env.connect, workspace, (db) =>
            portalSettings(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/teams")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listTeams(db, workspace, principal),
          ),
        );
      // Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md).
      if (url.pathname === "/v1/agent/assignment-settings")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readAssignmentSettings(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/knowledge")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listKnowledge(db, workspace, principal, url.searchParams),
          ),
        );
      if (url.pathname === "/v1/agent/help-centers")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listHelpCenters(db, workspace, principal),
          ),
        );
      // The editor's live preview: a page of the help center, framed by the agent app.
      if (url.pathname === "/v1/agent/help-preview") {
        try {
          const draft = await tenant(env.connect, workspace, (db) =>
            previewDraft(db, workspace, principal, url.searchParams),
          );
          return await tenant(env.connect, workspace, (db) =>
            previewPage(
              db,
              workspace,
              url.origin,
              draft.center,
              draft.page,
              draft.locale,
              (id) => "/api/agent/knowledge-file?id=" + encodeURIComponent(id),
            ),
          );
        } catch (e) {
          // A draft that isn't valid yet is the editor's own message, not an error page.
          if (e instanceof DomainError && e.status === 400)
            return previewMessage(e.message);
          throw e;
        }
      }
      if (url.pathname === "/v1/agent/help-insights")
        return json(
          await tenant(env.connect, workspace, (db) =>
            helpInsights(
              db,
              workspace,
              principal,
              url.searchParams.get("centerId") ?? "",
              Number(url.searchParams.get("days") ?? 30),
            ),
          ),
        );
      if (url.pathname === "/v1/agent/help-center")
        return json({
          ...(await tenant(env.connect, workspace, (db) =>
            readHelpCenter(
              db,
              workspace,
              principal,
              url.searchParams.get("id") ?? "",
            ),
          )),
          // Where the help center is served from: the editor's link to the live pages.
          origin: url.origin,
          workspace,
        });
      if (url.pathname === "/v1/agent/knowledge-sources")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listSources(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/settings") {
        const section = url.searchParams.get("section") ?? "overview";
        return json(
          await tenant(
            env.connect,
            workspace,
            (db): Promise<Record<string, unknown>> =>
              section === "overview"
                ? settingsOverview(db, workspace, principal)
                : readSettings(db, workspace, principal, section),
          ),
        );
      }
      if (url.pathname === "/v1/agent/knowledge-index")
        return json(
          await tenant(env.connect, workspace, (db) =>
            indexStatus(db, workspace, principal, env.knowledgeIndex),
          ),
        );
      if (url.pathname === "/v1/agent/knowledge-health")
        return json(
          await tenant(env.connect, workspace, async (db) =>
            // C2a: answers reviewers rated as missing content, while Zoe's review queue is on.
            knowledgeHealth(db, workspace, principal, await gapsForHealth(db, workspace)),
          ),
        );
      if (url.pathname === "/v1/agent/knowledge-retrieve")
        return json(
          await tryRetrieval(
            env.connect,
            env.knowledgeIndex,
            workspace,
            principal,
            url.searchParams.get("q") ?? "",
            url.searchParams.get("purpose") ?? "ai",
          ),
        );
      if (url.pathname === "/v1/agent/knowledge-source")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readSource(
              db,
              workspace,
              principal,
              url.searchParams.get("id") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/knowledge-record")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readKnowledge(
              db,
              workspace,
              principal,
              url.searchParams.get("id") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/workload")
        return json(
          await tenant(env.connect, workspace, (db) =>
            myWorkload(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/sla-policies")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listPolicies(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/calendar-resolve")
        return json(
          await tenant(env.connect, workspace, async (db) =>
            conversationCalendar(
              db,
              workspace,
              principal,
              await conversation(
                db,
                workspace,
                url.searchParams.get("conversation") ?? "",
              ),
            ),
          ),
        );
      if (url.pathname === "/v1/agent/tickets")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listTrackers(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/ticket-broadcast")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readBroadcast(
              db,
              workspace,
              principal,
              url.searchParams.get("id") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/ticket-preview")
        return json(
          await tenant(env.connect, workspace, async (db) => {
            await authorize(db, workspace, principal, "conversations.manage");
            let mapping: unknown = {};
            try {
              mapping = JSON.parse(url.searchParams.get("mapping") || "{}");
            } catch {
              throw new DomainError("TICKET_MAPPING", "Invalid field mapping.");
            }
            return previewTypeChange(
              db,
              workspace,
              await conversation(
                db,
                workspace,
                url.searchParams.get("conversation") ?? "",
              ),
              {
                typeId: url.searchParams.get("type") ?? "",
                stateId: url.searchParams.get("state") ?? undefined,
                mapping,
              },
            );
          }),
        );
      if (url.pathname === "/v1/agent/bulk")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readBulk(
              db,
              workspace,
              principal,
              url.searchParams.get("id") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/macros")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listMacros(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/notifications")
        return json(
          await tenant(env.connect, workspace, (db) =>
            listNotifications(db, workspace, principal),
          ),
        );
      if (url.pathname === "/v1/agent/drafts")
        return json(
          await tenant(env.connect, workspace, (db) =>
            readDrafts(
              db,
              workspace,
              principal,
              url.searchParams.get("conversation") ?? "",
            ),
          ),
        );
      if (url.pathname === "/v1/agent/history") {
        const id = url.searchParams.get("conversation") ?? "",
          before = url.searchParams.get("before");
        // Without `before`: the first screen, as the socket would send it, for prefetching.
        // Its cursor resumes live replay on subscribe; `older` pages back from it.
        return json(
          before === null
            ? await agentHistoryPage(
                env,
                {
                  kind: "agent",
                  inbox: true,
                  workspace,
                  principal,
                  teammateId: "",
                  expiresAt: Date.now() / 1000 + 60,
                },
                id,
              )
            : await agentOlderPage(env, workspace, principal, id, before),
        );
      }
      return json(
        await tenant(env.connect, workspace, async (db) => {
          const t = await authorize(
            db,
            workspace,
            principal,
            "conversations.read",
          );
          if (
            ["/v1/agent/views", "/v1/agent/view-page"].includes(url.pathname)
          ) {
            await viewsEnabled(db, workspace);
            return url.pathname.endsWith("view-page")
              ? viewPage(db, workspace, t, principal, url.searchParams)
              : viewSnapshot(db, workspace, t);
          }
          if (url.pathname === "/v1/agent/search")
            return searchConversations(db, workspace, url.searchParams, t);
          if (url.pathname === "/v1/agent/job")
            return readJob(db, workspace, url.searchParams.get("id") ?? "", {
              teammateId: t.id,
            });
          const personalData = await can(
            db,
            workspace,
            principal,
            "contacts.personal_data",
          );
          const id = url.searchParams.get("conversation");
          if (id) {
            const data = await timeline(db, workspace, id, actor);
            return {
              ...data,
              conversation: agentConversation(data.conversation, personalData),
            };
          }
          // Phase 16 C2: a restricted role lists only its own and its teams' conversations.
          const scoped: unknown[] = [workspace];
          const scope = scopeSql(t, "c", scoped);
          const listed = (
            await db.query<Conversation & { activity_at: string }>(
              `SELECT c.*,COALESCE(GREATEST(c.last_contact_reply_at,c.last_teammate_reply_at),c.created_at) AS activity_at
               FROM conversations c WHERE c.workspace_id=$1 AND c.merged_into_id IS NULL AND ${scope} ORDER BY c.updated_at DESC,c.id LIMIT 100`,
              scoped,
            )
          ).rows;
          const previews = await listPreviews(
            db,
            workspace,
            listed.map((c) => c.id),
          );
          const conversations = listed.map((c) => ({
            ...agentConversation(c, personalData),
            activity_at: c.activity_at,
            preview: previews.get(c.id) ?? null,
          }));
          // A restricted role's counters are only its own and its teams' (no workspace-wide totals).
          const counters = (
            await db.query<{ view: string }>(
              "SELECT view,count::int,version FROM inbox_counters WHERE workspace_id=$1 AND teammate_id=$2",
              [workspace, t.id],
            )
          ).rows.filter((r) => !t.limited && (!t.restricted || r.view === "mine" || r.view.startsWith("team:")));
          // Workspace directory for names in the timeline and targets in the command palette.
          const directory = async (table: "teammates" | "teams") =>
            (
              await db.query<{ id: string; name: string }>(
                `SELECT id,name FROM ${table} WHERE workspace_id=$1 ORDER BY name,id LIMIT 500`,
                [workspace],
              )
            ).rows;
          // Archived tags keep their names in history; pickers leave them out.
          const tags = (
            await db.query<{ id: string; name: string; archived: boolean }>(
              "SELECT id,name,archived_at IS NOT NULL AS archived FROM tags WHERE workspace_id=$1 ORDER BY name,id LIMIT 500",
              [workspace],
            )
          ).rows.map((t) => (t.archived ? t : { id: t.id, name: t.name }));
          // The account menu: the teammate's role and the workspace's name.
          const account = (
            await db.query<{ role: string; workspace_name: string }>(
              `SELECT r.name AS role,w.brand AS workspace_name FROM teammates t
              JOIN roles r ON r.workspace_id=t.workspace_id AND r.id=t.role_id
              JOIN workspace w ON w.id=t.workspace_id
              WHERE t.workspace_id=$1 AND t.id=$2`,
              [workspace, t.id],
            )
          ).rows[0];
          return {
            conversations,
            counters,
            teammate: t,
            account: {
              role: account?.role ?? t.role_id,
              // Phase 16 C3a: signed in with a Relay session (its sign-out is Relay's).
              relaySession: !!sessionId,
              // Phase 16 C7b: Relay support, read-only.
              readOnly: isSupport(principal),
              // Phase 16 C8b: a limited seat opens conversations by link (it has no lists).
              limitedSeat: !!t.limited,
              // Phase 17 L3b: Help (Relay's own messenger), and support access offered beside it.
              ...(await helpCapabilities(db, workspace, principal, env.help)),
              workspace: {
                id: workspace,
                name: account?.workspace_name ?? workspace,
              },
            },
            teammates: await directory("teammates"),
            teams: await directory("teams"),
            tags,
            storage: {
              engine: "postgresql",
              transport: env.storageTransport ?? "hyperdrive",
              workspaceId: workspace,
            },
            capabilities: {
              views: !!(
                await db.query(
                  "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='agent_inbox_views_v1' AND enabled",
                  [workspace],
                )
              ).rows.length,
              reply: await can(db, workspace, principal, "conversations.reply"),
              note: await can(db, workspace, principal, "conversations.note"),
              manage: await can(
                db,
                workspace,
                principal,
                "conversations.manage",
              ),
              macros: await can(db, workspace, principal, "macros.use"),
              // Assignments › General: whether teammates see who else is viewing or replying.
              presence: (await assignmentSettings(db, workspace)).showPresence,
              // Phase 17 L2a: may set the workspace up, so an empty state offers what fills it (the
              // messenger, an import) only to a teammate whose Settings page will open.
              setup: await can(db, workspace, principal, "workspace.manage"),
              // Phase 07: the Knowledge section, when the workspace has it.
              knowledge: !!(
                await db.query(
                  "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='knowledge_v1' AND enabled",
                  [workspace],
                )
              ).rows.length,
              attachments: !!env.attachments,
              // Settings (S1), when the workspace has it.
              settings: await settingsEnabled(db, workspace),
              // Phase 08 Z1: Zoe's own area, for managers while the AI agent is on.
              zoe:
                (await aiEnabled(db, workspace)) &&
                (await can(db, workspace, principal, "workspace.manage")),
              // Phase 11 W2: the Workflows area, for managers while workflows are on.
              workflows:
                (await workflowsEnabled(db, workspace)) &&
                (await can(db, workspace, principal, "workspace.manage")),
              // Phase 13 O3: the Outbound area, for managers while outbound is on.
              outbound:
                (await outboundOn(db, workspace)) &&
                (await can(db, workspace, principal, "workspace.manage")),
              // Phase 14 R3: the Reports area, for who may view reports, while reporting is on and its store connected.
              reports:
                !!env.analytics &&
                (await reportsOn(db, workspace)) &&
                (await can(db, workspace, principal, "reports.view")),
              // Phase 14 R4: the live dashboard reads the inbox's live conversations, so it needs no store.
              live: (await reportsOn(db, workspace)) && (await can(db, workspace, principal, "reports.view")),
              // Phase 13 O1: the People area, for who may see people's details while segments are on.
              people:
                (await segmentsOn(db, workspace)) &&
                (await can(db, workspace, principal, "contacts.personal_data")),
            },
            // Zoe's name, for her replies and views in the inbox (null while the agent is off).
            ai: (await aiEnabled(db, workspace))
              ? {
                  name: (await agentRow(db, workspace)).name,
                  enabled: (await agentRow(db, workspace)).enabled,
                  // Z3a: her specialists by name (removed ones too), for labels in the inbox.
                  specialists: await specialistNames(db, workspace),
                }
              : null,
            // Your own preferences: the signature added to replies, and how you're notified.
            profile: (
              await db.query<{
                signature: string;
                notification_prefs: unknown;
              }>(
                "SELECT signature,notification_prefs FROM teammates WHERE workspace_id=$1 AND id=$2",
                [workspace, t.id],
              )
            ).rows.map((r) => ({
              signature: r.signature,
              notifications: {
                desktop:
                  (r.notification_prefs as { desktop?: boolean })?.desktop ===
                  true,
                sound:
                  (r.notification_prefs as { sound?: boolean })?.sound === true,
              },
            }))[0],
          };
        }),
      );
    }
    if (url.pathname === "/v1/messenger/command" && req.method === "POST") {
      const s = await sessionClaims(req, env);
      const p = await readBody(req);
      const result = await tenant(env.connect, s.workspace, async (db) => {
        await validateSession(db, s);
        const b = await brand(db, s.workspace, s.brandId);
        if (origin) {
          if (origin !== url.origin) allowedOrigin(b, origin);
          corsOrigin = origin;
        }
        // Help context is never taken from the client: it is rebuilt from a verified search
        // receipt and an article this customer may read (phase 07, B2).
        const started = p as Command & {
          searchReceipt?: unknown;
          helpArticleId?: unknown;
          helpFeedbackId?: unknown;
        };
        delete started.helpContext;
        if (started.action === "start") {
          const scope = helpScope(s);
          const searched = await verifyReceipt(
            env.sessionSecret,
            started.searchReceipt,
            {
              workspace: s.workspace,
              brand: s.brandId,
              identity: s.identityId,
            },
          );
          const article = await helpContextArticle(
            db,
            scope,
            started.helpArticleId,
          );
          if (searched || article)
            started.helpContext = {
              ...(searched ? { searched } : {}),
              ...(article
                ? {
                    article,
                    ...(started.helpFeedbackId
                      ? { feedback: "not_helpful" as const }
                      : {}),
                  }
                : {}),
            };
        }
        const result = await command(
          db,
          s.workspace,
          {
            type: "contact",
            identityId: s.identityId,
            brandId: s.brandId,
            verified: s.verified,
            originTimezone: s.originTimezone,
          },
          req.headers.get("idempotency-key") ?? "",
          started,
        );
        if (
          started.action === "start" &&
          typeof started.helpFeedbackId === "string" &&
          "conversationId" in result
        )
          await linkFeedback(
            db,
            s.workspace,
            started.helpFeedbackId,
            String(result.conversationId),
            s.identityId,
          );
        return result;
      });
      await env.notify?.(
        s.workspace,
        "conversationId" in result ? String(result.conversationId) : "",
      );
      return json(result);
    }
    if (url.pathname === "/v1/messenger/brand-asset" && req.method === "GET") {
      // Messenger M5: an uploaded image, only while its brand's published messenger uses it. The
      // launcher shows it on the customer's own site, so it is public like the logo it replaces.
      const w = url.searchParams.get("w") ?? "",
        id = url.searchParams.get("id") ?? "";
      if (!w || !/^[0-9a-f-]{36}$/.test(id) || !env.attachments?.readClean)
        return new Response("Not found", { status: 404 });
      const file = await tenant(env.connect, w, (db) => liveAsset(db, w, id));
      if (!file) return new Response("Not found", { status: 404 });
      const response = await fileResponse(env.attachments, file, {
        download: false,
        cache: "public, max-age=3600",
      });
      response.headers.set("cross-origin-resource-policy", "cross-origin");
      return response;
    }
    if (url.pathname === "/v1/messenger/help/file" && req.method === "GET") {
      // An image in a help article. An <img> cannot send the session token, so the article
      // response hands out short-lived signed addresses instead (phase 07 C1a).
      const signed = await verifyFileUrl(env.sessionSecret, url.searchParams);
      if (!signed || !env.attachments?.readClean)
        return new Response("Not found", { status: 404 });
      const file = await tenant(env.connect, signed.workspace, (db) =>
        articleImage(db, signed.workspace, signed.id),
      );
      if (!file) return new Response("Not found", { status: 404 });
      return fileResponse(env.attachments, file, {
        download: false,
        cache: "private, max-age=3600",
      });
    }
    const s = await requireSession(req, env);
    await tenant(env.connect, s.workspace, async (db) => {
      const b = await brand(db, s.workspace, s.brandId);
      if (origin) {
        if (origin !== url.origin) allowedOrigin(b, origin);
        corsOrigin = origin;
      }
    });
    const actor: Actor = {
      type: "contact",
      identityId: s.identityId,
      brandId: s.brandId,
      verified: s.verified,
      originTimezone: s.originTimezone,
    };
    if (url.pathname === "/v1/messenger/job" && req.method === "GET")
      return json(
        await tenant(env.connect, s.workspace, (db) =>
          readJob(db, s.workspace, url.searchParams.get("id") ?? "", {
            identityId: s.identityId,
          }),
        ),
      );
    if (url.pathname === "/v1/messenger/attachment" && req.method === "GET") {
      assert(
        env.attachments,
        "ATTACHMENTS_UNAVAILABLE",
        "File uploads are unavailable.",
        503,
      );
      const preview = url.searchParams.get("preview") === "true";
      const key = await tenant(env.connect, s.workspace, (db) =>
        downloadAttachment(
          db,
          s.workspace,
          actor,
          url.searchParams.get("id") ?? "",
          preview,
        ),
      );
      return json(await env.attachments.signDownload(key, preview));
    }
    if (url.pathname.startsWith("/v1/messenger/help") && req.method === "GET") {
      const scope = helpScope(s);
      const route = url.pathname.slice("/v1/messenger/help".length);
      return json(
        await tenant(env.connect, s.workspace, async (db) => {
          if (route === "") return messengerHelp(db, scope);
          if (route === "/collection")
            return messengerCollection(
              db,
              scope,
              url.searchParams.get("id") ?? "",
            );
          if (route === "/article")
            return messengerArticle(
              db,
              scope,
              url.searchParams.get("id") ?? "",
              url.searchParams.get("query"),
              env.sessionSecret,
            );
          if (route === "/search")
            return messengerSearch(
              db,
              scope,
              url.searchParams.get("q") ?? "",
              env.sessionSecret,
            );
          throw new DomainError("NOT_FOUND", "Route not found.", 404);
        }),
      );
    }
    if (url.pathname === "/v1/messenger/unread" && req.method === "GET")
      return json(await unreadSnapshot(env, s));
    if (url.pathname === "/v1/messenger/posts" && req.method === "GET")
      // Phase 13 O4b: the posts shown to this person and not dismissed, for Home.
      return json({ posts: await tenant(env.connect, s.workspace, (db) => postsFor(db, s.workspace, s)) });
    if (url.pathname === "/v1/messenger/news" && req.method === "GET")
      // Phase 13 O6a: the News space: the items this person's audience can read, and how many are unread.
      return json(await tenant(env.connect, s.workspace, (db) => newsFor(db, s.workspace, s)));
    if (url.pathname === "/v1/messenger/survey" && req.method === "GET")
      // Phase 13 O6b: the survey about a closed conversation of theirs, if there's one.
      return json({
        survey: await tenant(env.connect, s.workspace, async (db) => {
          const c = await conversation(db, s.workspace, url.searchParams.get("conversation") ?? "");
          await access(db, s.workspace, c, actor);
          return surveyAfterClose(db, s.workspace, s, c);
        }),
      });
    if (url.pathname === "/v1/messenger/history" && req.method === "GET")
      return json(
        await historyPage(
          env,
          s,
          url.searchParams.get("conversation") ?? "",
          url.searchParams.get("cursor") ?? undefined,
        ),
      );
    if (
      url.pathname === "/v1/messenger/conversations" &&
      req.method === "GET"
    ) {
      return json(
        await tenant(env.connect, s.workspace, async (db) => {
          const audience = await customerAudience(
            db,
            s.workspace,
            s.identityId,
            s.verified,
          );
          const rows = (
            await db.query<{
              id: string;
              title: string;
              updated_at: string;
              status: string;
              unread: boolean;
            }>(
              // The customer's own conversations and those they take part in, each found by its index
              // (phase 17 S3a, docs/SCALE.md): an OR of the two scanned the whole workspace.
              `WITH RECURSIVE related AS (
     SELECT id FROM contacts WHERE workspace_id=$1 AND id=$5 AND $4::boolean
     UNION ALL SELECT c.id FROM contacts c JOIN related r ON c.merged_into_contact_id=r.id WHERE c.workspace_id=$1
    ), eligible AS (SELECT $2::text AS id UNION SELECT identity_id FROM identity_contact_mappings WHERE workspace_id=$1 AND $4::boolean AND contact_id IN(SELECT id FROM related))
    SELECT c.id,c.title,c.updated_at,c.status,EXISTS(SELECT 1 FROM customer_unread_threads u WHERE u.workspace_id=$1 AND u.audience_type=$6 AND u.audience_id=$5 AND u.conversation_id=c.id) AS unread
    FROM conversations c WHERE c.workspace_id=$1 AND c.brand_id=$3 AND c.merged_into_id IS NULL AND c.visibility='customer' AND c.id IN(SELECT x.id FROM conversations x WHERE x.workspace_id=$1 AND x.primary_identity_id IN(SELECT id FROM eligible) UNION SELECT cp.conversation_id FROM conversation_participants cp WHERE cp.workspace_id=$1 AND cp.identity_id IN(SELECT id FROM eligible))
    ORDER BY c.updated_at DESC,c.id LIMIT 100`,
              [
                s.workspace,
                s.identityId,
                s.brandId,
                s.verified,
                audience.id,
                audience.type,
              ],
            )
          ).rows;
          return { conversations: rows };
        }),
      );
    }
    if (req.method === "POST") {
      const p = await readBody(req),
        key = req.headers.get("idempotency-key") ?? "";
      if (url.pathname === "/v1/messenger/help/feedback")
        return json(
          await tenant(env.connect, s.workspace, (db) =>
            once(db, s.workspace, "help-feedback:" + s.identityId, key, p, () =>
              messengerFeedback(db, helpScope(s), p),
            ),
          ),
        );
      if (url.pathname === "/v1/messenger/attachment/prepare") {
        assert(
          env.attachments,
          "ATTACHMENTS_UNAVAILABLE",
          "File uploads are unavailable.",
          503,
        );
        const a = await tenant(env.connect, s.workspace, (db) =>
          prepareAttachment(db, s.workspace, actor, key, p),
        );
        return json({
          attachmentId: a.id,
          ...(await env.attachments.signUpload(a.objectKey, a.type, a.size)),
        });
      }
      if (url.pathname === "/v1/messenger/attachment/complete") {
        assert(
          env.attachments,
          "ATTACHMENTS_UNAVAILABLE",
          "File uploads are unavailable.",
          503,
        );
        const result = await tenant(env.connect, s.workspace, (db) =>
          completeAttachment(db, s.workspace, actor, key, p),
        );
        await env.dispatchJobs?.(s.workspace);
        return json(result, 202);
      }
      if (url.pathname === "/v1/messenger/read") {
        const result = await tenant(env.connect, s.workspace, (db) =>
          once(db, s.workspace, "read:" + s.sessionId, key, p, async () => {
            const c = await conversation(
              db,
              s.workspace,
              p.conversationId,
              true,
            );
            await access(db, s.workspace, c, actor);
            await customerRead(
              db,
              s.workspace,
              s.identityId,
              s.brandId,
              p.conversationId,
              p.partId,
              s.verified,
            );
            // Phase 13 O2: an outbound chat, seen.
            await outboundSeen(db, s.workspace, p.conversationId);
            return { ok: true };
          }),
        );
        await env.notify?.(s.workspace, "");
        return json(result);
      }
      if (url.pathname === "/v1/messenger/due") {
        // Phase 13 O2: what outbound has for this person on this page (a chat, at most one).
        const result = await tenant(env.connect, s.workspace, async (db) => {
          const locale = (await db.query<{ locale: string | null }>("SELECT locale FROM messenger_sessions WHERE workspace_id=$1 AND id=$2", [s.workspace, s.sessionId])).rows[0]?.locale ?? "";
          const ctx = { pageUrl: pageUrl(p.pageUrl) ?? "", device: deviceOf(req.headers.get("user-agent") ?? ""), locale };
          // O3: a banner for this page too (at most one), shown until they close it.
          const outbound = await dueInApp(db, s.workspace, s, ctx);
          // O4b: a new post (at most one), unless a chat is opening.
          const posts = outbound.length ? [] : await duePost(db, s.workspace, s, ctx);
          // O6a: news items pushed to them (counted on the News tab; the messenger doesn't open).
          const news = await dueNews(db, s.workspace, s, ctx);
          // O6b: a survey's card (at most one); no new one while a chat, a post or the messenger is open.
          const surveys = await dueSurvey(db, s.workspace, s, ctx, !outbound.length && !posts.length && p.open !== true);
          // O7a: the tooltips for this page's elements (the loader finds them, or says it couldn't).
          // O8a: tours that would start here by themselves, unless something else is opening or they're in one.
          const tours = p.tour === true || p.open === true || outbound.length || posts.length || surveys.length ? [] : await dueTours(db, s.workspace, s, ctx);
          // Phase 11 W4 and phase 13 O9b: page-visit workflows, on every page. One may start a conversation: the messenger asks again in a moment (`again`), to open on it.
          const opening = !p.again && (await pageVisited(db, s.workspace, s, pageUrl(p.pageUrl)));
          return { ...(opening && !outbound.length ? { again: true } : {}), outbound, banners: await dueBanner(db, s.workspace, s, ctx), posts, news, surveys, tooltips: await dueTooltips(db, s.workspace, s, ctx), tours };
        });
        if (result.outbound.length) await env.notify?.(s.workspace, "");
        return json(result);
      }
      if (url.pathname === "/v1/messenger/post-reply") {
        // Phase 13 O4b: a reply to a post, which makes its conversation the first time.
        const result = await tenant(env.connect, s.workspace, (db) =>
          postReply(db, s.workspace, { type: "contact", identityId: s.identityId, brandId: s.brandId, verified: s.verified, originTimezone: s.originTimezone }, key, String(p.entryId ?? ""), String(p.text ?? "")),
        );
        await env.notify?.(s.workspace, result.conversationId);
        return json(result);
      }
      if (url.pathname === "/v1/messenger/news-read")
        // Phase 13 O6a: a news item opened (read once; a pushed one is then seen).
        return json({ item: await tenant(env.connect, s.workspace, (db) => readNews(db, s.workspace, s, String(p.id ?? ""))) });
      if (url.pathname === "/v1/messenger/news-react")
        // Phase 13 O6a: a reaction to a news item, or one taken back (`reaction: null`).
        return json({ item: await tenant(env.connect, s.workspace, (db) => reactToNews(db, s.workspace, s, String(p.id ?? ""), p.reaction ?? null)) });
      if (url.pathname === "/v1/messenger/survey-answer") {
        // Phase 13 O6b: one answer (null: skipped); the first after a close is the conversation's rating.
        const r = await tenant(env.connect, s.workspace, (db) =>
          answerSurvey(db, s.workspace, s, { entryId: String(p.entryId ?? ""), questionId: String(p.questionId ?? ""), answer: p.answer ?? null }),
        );
        if (r.rated) await env.notify?.(s.workspace, r.rated);
        return json({ survey: r.survey });
      }
      if (url.pathname === "/v1/messenger/survey-dismiss")
        // Phase 13 O6b: a survey closed without finishing.
        return json(await tenant(env.connect, s.workspace, (db) => dismissSurvey(db, s.workspace, s, String(p.entryId ?? ""))));
      if (url.pathname === "/v1/messenger/outbound")
        // Phase 13 O3: an in-app message's action clicked, or the banner closed. O7a: a tooltip
        // opened, or whether the page has its element.
        return json(await tenant(env.connect, s.workspace, (db) => (TOOLTIP_ACTIONS as readonly unknown[]).includes(p.action)
          ? tooltipAction(db, s.workspace, s.identityId, { entryId: String(p.entryId ?? ""), action: String(p.action), version: p.version, page: p.pageUrl ? pageUrl(p.pageUrl) : null })
          : outboundAction(db, s.workspace, s.identityId, String(p.entryId ?? ""), String(p.action ?? ""))));
      if (url.pathname === "/v1/messenger/tour") {
        // Phase 13 O8a: a tour started (by itself, or asked for), taken up again on the next page, or
        // not started because the page hasn't its first element; else what the person did in it.
        const result = await tenant(env.connect, s.workspace, async (db) => {
          const page = p.pageUrl ? pageUrl(p.pageUrl) : null;
          const ctx = async () => ({
            pageUrl: page ?? "",
            device: deviceOf(req.headers.get("user-agent") ?? ""),
            locale: (await db.query<{ locale: string | null }>("SELECT locale FROM messenger_sessions WHERE workspace_id=$1 AND id=$2", [s.workspace, s.sessionId])).rows[0]?.locale ?? "",
          });
          if (p.action === "start") return { tour: await startTour(db, s.workspace, s, { id: String(p.id ?? ""), asked: p.asked === true }, await ctx()) };
          if (p.action === "resume") return { tour: await resumeTour(db, s.workspace, s, String(p.entryId ?? "")) };
          if (p.action === "absent") return tourAbsent(db, s.workspace, s, { id: String(p.id ?? ""), version: p.version }, await ctx(), page);
          return tourAction(db, s.workspace, s, { entryId: String(p.entryId ?? ""), action: String(p.action ?? ""), stepId: String(p.stepId ?? ""), version: p.version, choice: p.choice, page });
        });
        return json(result);
      }
      if (url.pathname === "/v1/messenger/checklists")
        // Phase 13 O7b: the checklists on this person's Home; with an action, one opened, hidden, or
        // a task of it marked as done, first.
        return json({
          checklists: await tenant(env.connect, s.workspace, async (db) => {
            if (p.action !== undefined) await checklistAction(db, s.workspace, s.identityId, { entryId: String(p.entryId ?? ""), action: String(p.action), taskId: String(p.taskId ?? "") });
            return checklistsFor(db, helpScope(s));
          }),
        });
      if (url.pathname === "/v1/messenger/events")
        // Phase 13 O1: `Relay("track")`, for a signed-in user.
        return json(await tenant(env.connect, s.workspace, (db) => messengerEvent(db, s.workspace, s, key, p)));
      if (url.pathname === "/v1/messenger/context")
        return json(
          await tenant(env.connect, s.workspace, (db) =>
            once(
              db,
              s.workspace,
              "session:" + s.sessionId,
              key,
              p,
              async () => {
                await db.query(
                  "UPDATE messenger_sessions SET page_url=$3,version=version+1 WHERE workspace_id=$1 AND id=$2",
                  [s.workspace, s.sessionId, pageUrl(p.pageUrl)],
                );
                return { ok: true };
              },
            ),
          ),
        );
      if (url.pathname === "/v1/messenger/logout") {
        const result = await tenant(env.connect, s.workspace, (db) =>
          once(db, s.workspace, "logout:" + s.sessionId, key, {}, async () => {
            await db.query(
              "UPDATE messenger_sessions SET revoked_at=now() WHERE workspace_id=$1 AND id=$2",
              [s.workspace, s.sessionId],
            );
            return { ok: true };
          }),
        );
        await env.notify?.(s.workspace, "");
        return json(result);
      }
      if (url.pathname === "/v1/messenger/portal-handoff")
        return json(
          await tenant(env.connect, s.workspace, (db) =>
            createHandoff(db, s, url.origin),
          ),
        );
      if (url.pathname === "/v1/messenger/realtime-ticket")
        return json({
          ticket: await sign(
            { sessionToken: req.headers.get("authorization")!.slice(7) },
            env,
            Math.floor(Date.now() / 1000) + 60,
            "realtime",
          ),
          url: env.realtimeUrl,
        });
    }
    throw new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
  } catch (error) {
    if (error instanceof DomainError)
      return json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
        },
        error.status,
      );
    console.error("Relay API failed", errorFingerprint(error));
    return json(
      {
        error: {
          code: "UNAVAILABLE",
          message: "Support is temporarily unavailable. Please try again.",
        },
      },
      503,
    );
  }
}

/** The messenger session as a help center visitor (phase 07, B2). */
const helpScope = (s: Session): MessengerScope => ({
  workspace: s.workspace,
  brand: s.brandId,
  identity: s.identityId,
  verified: s.verified,
  locale: s.locale ?? "en",
});
