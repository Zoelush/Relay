import { addressedSince, assignAddress } from "../server/workspaces";
import { logSpan, setSpanSink } from "../server/trace";
import {
  rebuildViews,
  projectionJob,
  scheduleInboxProjection,
  mutateView,
} from "../server/inbox-views";
/** Loopback-only development fixture. Never imported by the deployed Worker. */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { WebSocketServer } from "ws";
import { SignJWT, jwtVerify } from "jose";
import { bodyLimit, bridgeAgentRequest, bridgeAuthRequest, bridgeSsoRequest, sessionCookie } from "../server/agent-bridge";
import { secureResponse } from "../lib/security-headers";
import { LOCAL_IDP_CLIENT, LOCAL_SUPPORT_STAFF, startLocalIdp } from "./local-idp";
import { checkSsoDomainJob } from "../server/sso";
import {
  attachmentScan,
  purgeInlineImages,
  type AttachmentStorage,
} from "../server/attachments";
import { localDatabase } from "./local-db";
import {
  localAttachmentStorage,
  LOCAL_STORAGE_PATH,
  LOCAL_UPLOAD_LIMIT,
} from "./local-storage";
import { getIdentity, seedFoundation } from "../server/people";
import { HELP_ATTRIBUTES, helpParent } from "../server/help";
import { saveAttribute } from "../server/workspace-data";
import { hashPassword } from "../server/passwords";
import { tenant, digest, type Connect, type Sql } from "../server/db";
import { normalizeDoc, plainText, type RichDoc } from "../lib/rich-doc";
import { seedHelpArticles } from "./help-articles/seed";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setContactAttributes } from "../server/contact-attributes";
import { attachCompany, upsertCompany } from "../server/companies";
import { tagCompany, tagContact } from "../server/people-tags";
import { changeObjectTypes, typeByKey, upsertRecord } from "../server/custom-objects";
import { notifyUninstalled } from "../server/canvas";
import { RealtimeClient, fanOutSignal, admitCustomer, liveCustomerCap } from "../server/realtime";
import { messengerAsset, portalAsset } from "../server/assets";
import { helpSite } from "../server/help-site";
import { runBrandImport } from "../server/help-brand";
import { standInPayments } from "../server/payments";
import type { BillingEnvironment } from "../server/invoices";
import { issueDueInvoices, runInvoiceCharge } from "../server/invoices";
import { applyPlanChanges } from "../server/plans";
import { runDunning } from "../server/dunning";
import { identityIssuer, unwrapIdentityKey } from "../server/identity";
import { notifyWorkspace } from "../server/realtime-batch";
import { runBulkApply, runBulkUndo } from "../server/bulk";
import { runBroadcast } from "../server/ticket-links";
import { checkDueSlas, reevaluateJob } from "../server/sla";
import { drainAll } from "../server/routing";
import { saveTicketType } from "../server/tickets";
import { CoalescedPublisher } from "../server/publication";
import { processKnowledgeFile } from "../server/knowledge-files";
import { processBrandAsset } from "../server/brand-assets";
import { resolveQuiet } from "../server/ai-resolutions";
import { sampleForReview } from "../server/zoe-review";
import { checkMonitors } from "../server/zoe-monitors";
import { afterCheck, checkOperations, OPS_TENANT, rollupWorkspace } from "../server/ops";
import { startLocalStatus } from "./local-status";
import { pruneSignups, SIGNUP_LIMITS, SIGNUPS, standInHumanCheck } from "../server/signup";
import { runConnectorTest } from "../server/connectors";
import { runProviderTest } from "../server/ai-providers";
import { runImport } from "../server/importer";
import { seedStandIn, startIntercomStandIn } from "./local-intercom";
import type { IntercomPolicy } from "../server/intercom";
import { expireApprovals } from "../server/procedures";
import { resumeDueWorkflows, resumeWorkflow, startWorkflows } from "../server/workflow-engine";
import { runDefaultAssignment } from "../server/assignment-settings";
import { changeWorkflow } from "../server/workflows";
import { checkTimedWorkflows, runTimedWorkflows } from "../server/workflow-triggers";
import { registerChannel, releaseDeferred, runDelivery, type ChannelAdapter } from "../server/channels";
import { checkAwayEmails, checkDomainJob, domainRecords, ensureDomain, queueDomainCheck, scheduleDomainChecks, sendAlert, type EmailOutEnvironment } from "../server/email-out";
import { localEmailProvider, localSns } from "./local-email";
import { LOCAL_WHATSAPP, localWhatsApp } from "./local-whatsapp";
import { checkWhatsAppNumberJob, receiveWhatsAppJob, receiveWhatsAppWebhook, submitTemplateJob, syncTemplatesJob, type WhatsAppEnvironment } from "../server/whatsapp";
import { seal } from "../server/connectors";
import { LOCAL_TWILIO, localSms } from "./local-sms";
import { checkSmsAccountJob, connectSmsNumberJob, receiveSmsJob, receiveSmsWebhook, type SmsEnvironment } from "../server/sms";
import { callingCode } from "../lib/sms";
import { LOCAL_META, localMeta } from "./local-meta";
import { checkMetaPageJob, receiveMetaJob, receiveMetaWebhook, type MetaEnvironment } from "../server/meta-messaging";
import { LOCAL_DISCORD, LOCAL_SLACK, localCommunity } from "./local-community";
import { checkCommunityJob, ingestDiscordMessage, receiveCommunityJob, receiveSlackWebhook, type CommunityEnvironment } from "../server/community";
import { buyNumberJob, configureVoiceNumberJob, readRecordingJob, searchNumbersJob, startRecordingJob, type VoiceEnvironment } from "../server/voice";
import type { TranscriptionPort } from "../server/voice-transcribe";
import { checkEvent, recordEvent } from "../server/events";
import { launchJob, outboundSweep } from "../server/outbound";
import { projectJob, scheduleProjection } from "../server/analytics";
import { exportJob } from "../server/rest-more";
import { runWebhooks, scheduleWebhooks } from "../server/webhooks";
import { auditExportJob, pruneAudit } from "../server/audit";
import { dataDeleteJob, dataExportJob, expireDataExports } from "../server/data-requests";
import { retentionJob, scheduleRetention } from "../server/retention";
import { checkUsageAlerts } from "../server/usage-alerts";
import { linksJob } from "../server/links";
import { standInReputation } from "../server/link-reputation";
import { preferenceToken } from "../server/subscriptions";
import { acceptEmail, receiveEmailJob, type EmailEnvironment } from "../server/email-in";
/** Phase 12 E2: local inbound addresses (`<workspace>+<token>@` this), and the receiver believed. */
export const LOCAL_EMAIL_DOMAIN = "inbound.relay.localhost";
export const LOCAL_AUTHSERV = "relay.localhost";
/** Relay's own sending domain locally (phase 12 E3): the same as the inbound one. */
export const LOCAL_SENDING_DOMAIN = LOCAL_EMAIL_DOMAIN;
export const LOCAL_SES_REGION = "eu-west-2";
/** Phase 15 D5: where the example order-lookup app listens (`npm run example:orders`). */
export const EXAMPLE_APP_PORT = 8830;
import type { FetchPolicy } from "../server/safe-fetch";
import { purgeModelCalls } from "../server/ai-privacy";
import {
  runIndex,
  scheduleIndex,
  type IndexEnvironment,
} from "../server/knowledge-index";
import {
  runDuplicates,
  scheduleDuplicateCheck,
} from "../server/knowledge-health";
import { runAiReply, runProcedureResume } from "../server/ai-agent";
import { runCopilotSummary, runCopilotTriage } from "../server/copilot";
import {
  claudeAnswerModel,
  claudeClassifier,
  standInAnswerModel,
  standInClassifier,
  standInReranker,
  type AnswerModel,
  type ClassifierPort,
  type RerankPort,
} from "../server/ai-model";
import { claudeCopilotModel, standInCopilotModel, type CopilotModel } from "../server/copilot-model";
import { localIndex } from "./local-vectors";
import {
  runSync,
  scheduleDueSyncs,
  type SyncEnvironment,
} from "../server/knowledge-sync";
import { runJob, waitingJobs, type JobHandler } from "../server/jobs";
import { turnOrder, type Waiting } from "../server/job-lanes";
import { reindexSearch } from "../server/search";
import { rebuildCustomerUnread } from "../server/unread";
import { computeResponseMetrics } from "../server/business-time";
import {
  drainConversationOutbox,
  drainJobStatusOutbox,
  pruneOutbox,
} from "../server/outbox";
import { command, wakeConversation } from "../server/conversations";
import { purgeDrafts } from "../server/drafts";
import { purgeHelpSearches, reindexKnowledge } from "../server/help-search";

/** Phase 17 L3b: Relay's own workspace locally. Its team is the fixture's own owner, so a demo (or a spec) can answer Help. */
export const HELP_WORKSPACE = "relay";
export const HELP_STAFF = "local-owner";
export async function startLocalRelay(
  options: {
    /** Phase 17 S3b: the live customer cap (server/realtime.ts), lowered by the tests that reach it. */
    liveCustomerCap?: string;
    apiPort?: number;
    hostPort?: number;
    directory?: string;
    /** Storage for uploads; defaults to in-memory loopback storage. */
    attachments?: AttachmentStorage;
    agentInbox?: boolean;
    inboxViews?: boolean;
    /**
     * The help articles about Relay itself, with their illustrations, in the demo workspace's
     * help center (docs/HELP_ARTICLES.md). The dev command turns them on; tests leave them off.
     */
    helpArticles?: boolean;
    /** Tickets are on locally unless turned off; deployed workspaces default to off. */
    tickets?: boolean;
    /** Business hours and SLAs, likewise on locally unless turned off. */
    sla?: boolean;
    /** The customer portal, likewise. */
    portal?: boolean;
    /** Routing and workload, likewise. */
    routing?: boolean;
    knowledge?: boolean;
    helpCenter?: boolean;
    /** Website sync, likewise. */
    knowledgeSync?: boolean;
    /** The Settings area, likewise on locally unless turned off. */
    settings?: boolean;
    /** The AI index (phase 07, C2a), likewise on locally unless turned off. */
    knowledgeIndex?: boolean;
    /** The content health report (phase 07, C2b). */
    knowledgeHealth?: boolean;
    /** Zoe's review queue (phase 08, C2a). */
    zoeReview?: boolean;
    /** Zoe's monitors and incidents (phase 08, C2b). */
    zoeMonitors?: boolean;
    /** Data connectors (phase 09, D1): on unless turned off; tests pass a fetch with recorded responses. */
    aiActions?: boolean;
    connectors?: { policy?: FetchPolicy; sleep?: (ms: number) => Promise<void> };
    /** Phase 15 D3: tests let webhooks reach their local receiver (`allowHosts`); never set when deployed. */
    webhooks?: { policy?: FetchPolicy };
    /** Phase 15 D5: Canvas apps' fetch policy (tests allow their own app) and time limit. */
    canvas?: { policy?: FetchPolicy; timeoutMs?: number };
    /** Workflows (phase 11), likewise on unless turned off. */
    workflows?: boolean;
    /** Its model and vector store; by default the test embedder and a local store. */
    index?: IndexEnvironment;
    /** The AI agent's models (phase 08); stand-ins by default. */
    ai?: { model?: AnswerModel; rerank?: RerankPort; classify?: ClassifierPort; copilot?: CopilotModel };
    /**
     * Phase 16 C9d: how workspaces' own AI providers are reached (tests pass a stub `fetch`; by
     * default, the real providers, with the key a manager enters), and their page's flag (on).
     */
    aiProviders?: { policy?: FetchPolicy };
    aiProvidersFlag?: boolean;
    /** Phase 10 K1: the agent copilot (on unless false). */
    copilotFlag?: boolean;
    /**
     * Phase 17 I1: importing from Intercom (its page's flag, on). Tests pass their own stand-in;
     * otherwise the local relay starts one with made-up data (token `local-intercom-token-00000000`),
     * so nothing local ever reaches a real Intercom.
     */
    intercom?: IntercomPolicy;
    importFlag?: boolean;
    /**
     * Invoices (phase 16 C10a): the page and issuing, on unless turned off. Payments are the
     * stand-in (no network, no money); tests pass their own prices, since the plan policy's are
     * placeholders and an invoice without a price is issued unpriced.
     */
    billingFlag?: boolean;
    billing?: BillingEnvironment;
    /** The AI agent (phase 08), likewise on locally unless turned off. */
    aiAgent?: boolean;
    /** Phase 16 C4a: a stand-in OpenID Connect provider on this loopback port, for single sign-on. */
    idpPort?: number;
    /**
     * Phase 17 O2: operations alerts' on-call address (the stand-in email keeps what's sent), the
     * rules' minimum volume, and how often rollups and the check run (a minute unless a test asks).
     */
    ops?: { oncall?: string; pager?: string; minimumVolume?: number; everyMs?: number };
    /**
     * Phase 17 L3a: the status page. A port starts a local status server for this relay; a status
     * server a test started (`startLocalStatus`) is used as it is, so it outlives the relay.
     */
    status?: { port: number; staleAfterMs?: number } | { origin: string; secret: string };
    /**
     * Phase 17 L3b: Relay's own workspace (`relay`, with every feature and the two attributes Help
     * writes), so Help in the agent app opens its messenger. Off unless asked, so other specs' menus
     * stay as they were.
     */
    help?: boolean;
    /** Phase 17 L1b: self-serve sign-up (on locally unless `false`), and its daily cap (tests lower it). */
    signup?: false | { enabled?: boolean; dailyCap?: number };
    /** Messenger drafts (messenger settings M1), likewise on locally unless turned off. */
    messengerV3?: boolean;
    /** Website sync's fetch policy and renderer (tests reach a local test site this way). */
    sync?: SyncEnvironment;
    longTimeline?: boolean;
    /** Phase 12: channels besides the messenger (tests register stand-ins; each step adds its own). */
    channels?: ChannelAdapter[];
    /** Channels (phase 12), likewise on unless turned off. */
    channelsFlag?: boolean;
    /** Email in (phase 12 E2), likewise on unless turned off. */
    emailFlag?: boolean;
    /** WhatsApp (phase 12 E5), likewise on unless turned off. */
    whatsappFlag?: boolean;
    /** Development seed (phase 12 E5): the demo brand's WhatsApp number, connected, and an approved template. */
    exampleWhatsApp?: boolean;
    /** SMS (phase 12 E6), likewise on unless turned off. */
    smsFlag?: boolean;
    /** Development seed (phase 12 E6): the demo's Twilio account and the default brand's UK number, connected. */
    exampleSms?: boolean;
    /** Instagram and Facebook Messenger (phase 12 E7), likewise on unless turned off. */
    metaFlag?: boolean;
    /** Development seed (phase 12 E7): the default brand's Facebook Page and its Instagram account, connected. */
    exampleMeta?: boolean;
    /** Slack and Discord (phase 12 E8), likewise on unless turned off. */
    communityFlag?: boolean;
    /** Development seed (phase 12 E8): a Slack workspace and a Discord server, connected for the default brand. */
    exampleCommunity?: boolean;
    /** Voice (phase 12 E9), likewise on unless turned off. */
    voiceFlag?: boolean;
    /** Events, subscriptions and segments (phase 13 O1), on unless turned off. */
    segmentsFlag?: boolean;
    /** Phase 01 P3: custom objects (on unless false). */
    customObjectsFlag?: boolean;
    /** Development seed (phase 13 O1): people with attributes and events, subscription types, a segment. */
    examplePeople?: boolean;
    /** Outbound (phase 13 O2), on unless turned off. */
    outboundFlag?: boolean;
    /** Email campaigns (phase 13 O4a), on unless turned off (production's flag is off by default). */
    outboundEmailFlag?: boolean;
    /** Posts and lists (phase 13 O4b), on unless turned off (production's flag is off by default). */
    outboundPostFlag?: boolean;
    /** Texts and WhatsApp broadcasts (phase 13 O4c), on unless turned off (production's flag is off by default). */
    outboundBroadcastFlag?: boolean;
    /** Phase 13 O5: A/B tests (on unless false). */
    outboundAbFlag?: boolean;
    /** Phase 13 O5: seed a banner draft with an A/B test (the dev server, and the O5 spec). */
    exampleAbTest?: boolean;
    /** Phase 13 O6a: news items (on unless false). */
    outboundNewsFlag?: boolean;
    /** Phase 13 O6a: seed a live news item pushed to signed-in users, and a draft (the dev server, and the O6a spec). */
    exampleNews?: boolean;
    /** Phase 13 O6b: surveys (on unless false). */
    outboundSurveyFlag?: boolean;
    /** Phase 13 O6b: seed a live NPS survey for signed-in users on the pricing page, and a live one after a conversation closes (the dev server, and the O6b spec). */
    exampleSurveys?: boolean;
    /** Surveys by email (phase 13 O6c), on unless turned off; the example is a draft of one after a conversation by email closes. */
    outboundSurveyEmailFlag?: boolean;
    /** Phase 13 O7a: tooltips (on unless false). */
    outboundTooltipFlag?: boolean;
    /** Phase 13 O7a: seed a live tooltip for signed-in users on pages with "tooltips" in the address, and a draft (the dev server, and the O7a spec). */
    exampleTooltips?: boolean;
    /** Phase 13 O7b: checklists (on unless false). */
    outboundChecklistFlag?: boolean;
    /** Product tours (phase 13 O8a), on unless turned off. */
    outboundTourFlag?: boolean;
    /** Building tours and tooltips on the site (phase 13 O8b), on unless turned off. */
    outboundBuilderFlag?: boolean;
    /** Series (phase 13 O9a), on unless turned off. */
    outboundSeriesFlag?: boolean;
    /** Outbound's links to workflows (phase 13 O9b), on unless turned off. */
    outboundWorkflowsFlag?: boolean;
    /** Phase 13 O4d: recognising someone who comes from a campaign email. */
    outboundRecogniseFlag?: boolean;
    /** With `exampleOutbound`: a campaign draft to leads whose link opens the demo site (phase 13 O4d). */
    exampleRecognise?: boolean;
    /** Phase 13 O9a: seed a live series with people at different points in it, and a draft (the dev server, and the O9a spec). */
    exampleSeries?: boolean;
    /** Phase 13 O8a: seed a live tour of the demo page for signed-in users, and a draft (the dev server, and the O8a spec). */
    exampleTours?: boolean;
    /** Phase 13 O7b: seed a live checklist for signed-in users, and a draft (the dev server, and the O7b spec). */
    exampleChecklists?: boolean;
    /** Reporting (phase 14 R1), on unless turned off. */
    reportsFlag?: boolean;
    developerFlag?: boolean;
    /** Settings › Security (phase 16 C1), on unless turned off. */
    securityFlag?: boolean;
    /** Development seed (phase 13 O2, O3, O4a): a live in-app chat welcoming pro users, an in-app subscription, a banner draft and an email campaign draft. */
    exampleOutbound?: boolean;
    /** Development seed (phase 12 E9): the demo's UK number takes calls, Zoe answers, the owner's phone is rung. */
    exampleVoice?: boolean;
    /** Transcription for calls (phase 12 E9): tests pass their own; a stand-in otherwise. */
    transcriber?: TranscriptionPort;
    /** Development seed (phase 12 E2): two example emails in the demo workspace. */
    exampleEmail?: boolean;
    /** Development seed (phase 11 W2): a draft workflow to open in the builder. */
    exampleWorkflow?: boolean;
  } = {},
) {
  // Phase 17 O1: span lines on the console only when asked for (the Worker always writes them).
  if (process.env.RELAY_TRACE_LOG) setSpanSink(logSpan);
  const db = await localDatabase(
      options.directory ? resolve(options.directory, "postgres") : undefined,
    ),
    // Phase 14 R1: reporting's analytical store, a separate database.
    analyticsDb = await localDatabase(options.directory ? resolve(options.directory, "analytics") : undefined, "db/analytics"),
    apiPort = options.apiPort ?? 8788,
    hostPort = options.hostPort ?? 8789;
  const localFiles = localAttachmentStorage();
  const apiOrigin = `http://127.0.0.1:${apiPort}`,
    hostOrigin = `http://127.0.0.1:${hostPort}`,
    // Phase 17 L1a: workspace addresses locally, <address>.relay.localhost (browsers send *.localhost to loopback).
    appDomain = `relay.localhost:${hostPort}`,
    clients = new Set<RealtimeClient>(),
    sockets = new Map<import("ws").WebSocket, RealtimeClient>();
  const secret = () => crypto.randomUUID() + crypto.randomUUID();
  // Phase 17 L3a: a status server of this relay's own (closed with it), or one a test started.
  const ownStatus = options.status && "port" in options.status ? await startLocalStatus({ port: options.status.port, secret: secret(), staleAfterMs: options.status.staleAfterMs }) : null;
  const statusServer = ownStatus ?? (options.status && "origin" in options.status ? options.status : null);
  let keys = { session: secret(), identity: secret(), bridge: secret(), connector: secret() };
  if (options.directory) {
    await mkdir(options.directory, { recursive: true });
    const path = resolve(options.directory, "local-secrets.json");
    try {
      keys = JSON.parse(await readFile(path, "utf8"));
      // Data connectors (phase 09 D1) arrived later: add their key to an older file, once.
      if (!keys.connector) {
        keys.connector = secret();
        await writeFile(path, JSON.stringify(keys), { mode: 0o600 });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await writeFile(path, JSON.stringify(keys), { mode: 0o600, flag: "wx" });
    }
  }
  /** Signs a demo customer's identity token with the demo workspace's stored key. */
  const demoIdentity = async (userId: string) => {
    const wrapped = await tenant(
      db.connect,
      "demo",
      async (sql) =>
        (
          await sql.query<{ wrapped_key: string }>(
            "SELECT wrapped_key FROM identity_keys WHERE workspace_id='demo' AND kid='initial'",
          )
        ).rows[0].wrapped_key,
    );
    const key = await unwrapIdentityKey(
      wrapped,
      keys.identity,
      "demo",
      "initial",
    );
    return new SignJWT({
      email: userId + "@example.test",
      workspace_id: "demo",
    })
      .setProtectedHeader({ alg: "HS256", kid: "initial" })
      .setSubject(userId)
      .setIssuer(identityIssuer("demo"))
      .setAudience("relay-messenger")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(key);
  };
  const publishers = new Map<string, CoalescedPublisher>(),
    background = new Set<Promise<void>>();
  const publishBatch = (w: string, ids: string[]) => {
    let publisher = publishers.get(w);
    if (!publisher) {
      publisher = new CoalescedPublisher((ids) =>
        drainConversationOutbox(
          db.connect,
          w,
          (all) => notifyWorkspace(db.connect, w, clients, all),
          ids,
        ).then(() => {}),
      );
      publishers.set(w, publisher);
    }
    return Promise.all(ids.map((id) => publisher!.publish(id))).then(() => {});
  };
  // Phase 16 C10a: the payment provider's stand-in — the same steps, no network and no money.
  const payments = standInPayments();
  const publish = (w: string, id: string) => {
    const task = scheduleInboxProjection(db.connect, w)
      .then(() => publishBatch(w, [id]))
      .catch(() => {})
      .finally(() => background.delete(task));
    background.add(task);
    return Promise.resolve();
  };
  const signupOn = options.signup !== false && options.signup?.enabled !== false;
  const signupCap = options.signup ? options.signup.dailyCap : undefined;
  const env: ApiEnvironment = {
    connect: db.connect,
    storageTransport: "local-pglite",
    attachments: options.attachments ?? localFiles.storage,
    sessionSecret: keys.session,
    identityMaster: keys.identity,
    bridgeSecret: keys.bridge,
    realtimeUrl: apiOrigin.replace("http", "ws") + "/realtime",
    notify: publish,
    sync: options.sync ?? {},
    knowledgeIndex: options.index ?? localIndex(options.directory),
    // Phase 16 C7a: link reputation's stand-in (malware.test and phishing.test are flagged).
    linkReputation: standInReputation(),
    // Phase 16 C10a: invoices are charged with the stand-in provider, which takes no money.
    billing: { payments: payments.port, ...options.billing },
    // Data connectors (phase 09 D1): a local key; calls go only where the policy allows.
    connectors: { key: keys.connector, ...options.connectors },
    // Webhooks (phase 15 D3): secrets sealed with the same key; deliveries go only where the policy allows.
    webhooks: { key: keys.connector, policy: options.webhooks?.policy ?? {} },
    // Phase 15 D5: Canvas apps; locally the example order-lookup app (`npm run example:orders`) is allowed.
    canvas: { key: keys.connector, policy: options.canvas?.policy ?? { allowHosts: [`127.0.0.1:${EXAMPLE_APP_PORT}`] }, timeoutMs: options.canvas?.timeoutMs },
    emailDomain: LOCAL_EMAIL_DOMAIN,
    emailSending: { sendingDomain: LOCAL_SENDING_DOMAIN, region: LOCAL_SES_REGION },
    // Phase 16 C4a: single sign-on reaches only the local stand-in provider.
    sso: { policy: { allowHosts: options.idpPort ? [`127.0.0.1:${options.idpPort}`] : [] } },
    // Phase 17 O2: operations alerts go to the stand-in email's on-call address.
    ops: {
      oncall: options.ops?.oncall ?? "oncall@relay-staff.test",
      // Phase 17 L4c: a stand-in pager, so urgent alerts can be seen paging locally.
      pager: options.ops?.pager ?? "pager@relay-staff.test",
      minimumVolume: options.ops?.minimumVolume,
      flushEveryMs: options.ops?.everyMs,
      signupCap: signupOn ? (signupCap ?? SIGNUP_LIMITS.dailyCap) : undefined,
      // Phase 17 L3a: the status page this relay pushes to, when there is one.
      status: statusServer ? { origin: statusServer.origin, secret: statusServer.secret } : undefined,
    },
    // Phase 17 L1b: self-serve sign-up at relay.localhost/signup, on locally unless a test turns it off; the bot check is the stand-in.
    signup: { enabled: signupOn, humanCheck: standInHumanCheck, appDomain, dailyCap: signupCap },
    // Phase 16 C7b: Relay support signs in with the same stand-in provider (its staff list: Rae).
    support: options.idpPort
      ? {
          issuer: `http://127.0.0.1:${options.idpPort}`,
          clientId: LOCAL_IDP_CLIENT.id,
          clientSecret: LOCAL_IDP_CLIENT.secret,
          staff: LOCAL_SUPPORT_STAFF,
          policy: { allowHosts: [`127.0.0.1:${options.idpPort}`] },
        }
      : undefined,
  };
  const emailEnv: EmailEnvironment = { storage: env.attachments, domain: LOCAL_EMAIL_DOMAIN, trustedAuthServ: [LOCAL_AUTHSERV] };
  // Email out (phase 12 E3): stand-in providers; nothing leaves the machine. SNS reports are
  // signed by a local key and checked by the real route.
  const email = localEmailProvider();
  const sns = await localSns();
  env.sesReports = sns.environment;
  // WhatsApp (phase 12 E5): Meta's stand-in; webhook calls are signed and checked as Meta's are.
  const whatsapp = localWhatsApp();
  env.whatsapp = { api: whatsapp.api };
  const whatsappEnv: WhatsAppEnvironment = { api: whatsapp.api, key: keys.connector, storage: env.attachments };
  // SMS (phase 12 E6): Twilio's stand-in; its calls are signed and checked as Twilio's are.
  const sms = localSms();
  const smsEnv: SmsEnvironment = { api: sms.api, key: keys.connector, storage: env.attachments, hookOrigin: apiOrigin };
  // Instagram and Facebook Messenger (phase 12 E7): Meta's stand-in; calls signed and checked as Meta's are.
  const meta = localMeta();
  const metaEnv: MetaEnvironment = { api: meta.api, key: keys.connector, storage: env.attachments };
  // Slack and Discord (phase 12 E8): stand-ins; Slack's calls signed and checked as Slack's are.
  const community = localCommunity();
  const communityEnv: CommunityEnvironment = { slack: community.slack, discord: community.discord, key: keys.connector, storage: env.attachments };
  // Voice (phase 12 E9): Twilio's stand-in (SMS's), and a transcriber that says it's a stand-in.
  const transcriber: TranscriptionPort = options.transcriber ?? {
    async transcribe(audio) {
      return { text: `(Stand-in transcript of ${audio.length} bytes.)`, segments: [{ start: 0, end: 1, text: `(Stand-in transcript of ${audio.length} bytes.)` }] };
    },
  };
  const voiceEnv: VoiceEnvironment = { api: sms.api, key: keys.connector, storage: env.attachments, transcriber };
  env.voice = { api: sms.api };
  const emailOut: EmailOutEnvironment = {
    sender: email.sender,
    dns: email.dns,
    storage: env.attachments,
    inboundDomain: LOCAL_EMAIL_DOMAIN,
    sendingDomain: LOCAL_SENDING_DOMAIN,
    region: LOCAL_SES_REGION,
    key: keys.connector,
    // Phase 13 O4a: an outbound email's links come back to this API.
    apiOrigin,
  };
  // The AI agent (phase 08): offline stand-ins locally, unless a test passes its own.
  env.ai = {
    model: options.ai?.model ?? standInAnswerModel(),
    rerank: options.ai?.rerank ?? standInReranker(),
    classify: options.ai?.classify ?? standInClassifier(),
    // Phase 10 K1: copilot streams from the stand-in, unless given Claude (`npm run dev:relay` with a key).
    copilot: options.ai?.copilot ?? standInCopilotModel(),
    index: env.knowledgeIndex!,
    // Procedures (phase 09 D2) call connectors from the reply job.
    connectors: env.connectors,
    // Phase 16 C9d: workspaces' own AI providers, their keys sealed with the same local key.
    providers: { key: keys.connector, policy: options.aiProviders?.policy ?? {} },
  };
  // Phase 17 I1: the importer reads the tests' stand-in, or one of its own (never a real Intercom).
  const intercomStandIn = options.intercom ? null : await startIntercomStandIn({ token: "local-intercom-token-00000000", data: seedStandIn({ contacts: 60, companies: 8, conversations: 12, tickets: true, helpCenter: true }) });
  const intercom: IntercomPolicy = options.intercom ?? { baseUrl: intercomStandIn!.baseUrl, policy: { allowHosts: [intercomStandIn!.host] } };
  // I2b: re-hosted attachments go to the inbox's storage; downloads may reach the stand-in only.
  env.importer = { key: keys.connector, intercom, storage: env.attachments, downloads: intercom.policy };
  for (const w of ["demo", "other"])
    await tenant(db.connect, w, (sql) =>
      seedFoundation(sql, w, "local-owner", {
        origins: [hostOrigin],
        master: env.identityMaster,
        identitySecret: new TextEncoder().encode(secret()),
        enable: true,
      }),
    );
  // Phase 17 L1a: the demo workspace is also at its address, demo.relay.localhost.
  await assignAddress(db.connect, "demo", "demo", "local relay");
  // Phase 17 L3b: Relay's own workspace, where Relay's team answers Help. Its two attributes are
  // defined with the messenger allowed to write them, as a deployment's operator sets them up.
  if (options.help) {
    await tenant(db.connect, HELP_WORKSPACE, async (sql) => {
      await seedFoundation(sql, HELP_WORKSPACE, HELP_STAFF, {
        origins: [hostOrigin],
        master: env.identityMaster,
        identitySecret: new TextEncoder().encode(secret()),
        allFeatures: true,
      });
      for (const name of Object.values(HELP_ATTRIBUTES)) {
        const known = (await sql.query<{ id: string }>("SELECT id FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='contact' AND name=$2", [HELP_WORKSPACE, name])).rows[0];
        const { id } = known ?? (await saveAttribute(sql, HELP_WORKSPACE, HELP_STAFF, { owner: "contact", name, valueType: "string" }));
        await saveAttribute(sql, HELP_WORKSPACE, HELP_STAFF, { id, action: "protect", messenger: true });
      }
    });
    env.help = { workspace: HELP_WORKSPACE, brand: "default" };
  }
  // Directory seed: a team and two tags per workspace, for assignment and tagging locally.
  for (const w of ["demo", "other"])
    await tenant(db.connect, w, async (sql) => {
      await sql.query(
        "INSERT INTO teams(workspace_id,id,name) VALUES($1,'billing','Billing') ON CONFLICT DO NOTHING",
        [w],
      );
      // Conversation attributes for the details sidebar.
      await sql.query(
        `INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type,options) VALUES
        ($1,'order_number','Order number','conversation','string',NULL),
        ($1,'plan','Plan','conversation','options','["Free","Pro","Enterprise"]'),
        ($1,'refund_approved','Refund approved','conversation','boolean',NULL)
        ON CONFLICT DO NOTHING`,
        [w],
      );
      // A second teammate, in Billing, so mentions and notifications can be tried locally.
      await sql.query(
        "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES($1,'grace','local-grace','Grace','agent') ON CONFLICT DO NOTHING",
        [w],
      );
      await sql.query(
        "INSERT INTO teammate_teams(workspace_id,teammate_id,team_id) VALUES($1,'grace','billing') ON CONFLICT DO NOTHING",
        [w],
      );
      // Two sample macros: shared (variable plus actions) and the owner's personal one.
      const p = (...content: unknown[]) => ({
        type: "doc",
        content: [{ type: "paragraph", content }],
      });
      await sql.query(
        `INSERT INTO macros(workspace_id,id,owner_id,shared,name,mode,body,actions) VALUES
        ($1,'refund-approved','owner',true,'Refund approved','reply',$2,$3),
        ($1,'ask-order','owner',false,'Ask for order number','reply',$4,'[]')
        ON CONFLICT DO NOTHING`,
        [
          w,
          JSON.stringify(
            p(
              { type: "text", text: "Hi " },
              {
                type: "variable",
                attrs: { name: "contact.first_name", fallback: "there" },
              },
              {
                type: "text",
                text: ", your refund is approved and should arrive within 5 working days.",
              },
            ),
          ),
          JSON.stringify([
            { type: "tag_add", tagId: "refund" },
            { type: "close" },
          ]),
          JSON.stringify(
            p({
              type: "text",
              text: "Could you share your order number so I can look into this?",
            }),
          ),
        ],
      );
      await sql.query(
        "INSERT INTO tags(workspace_id,id,name) VALUES($1,'vip','VIP'),($1,'refund','Refund') ON CONFLICT DO NOTHING",
        [w],
      );
      // A custom role (Settings S3a), held by nobody yet.
      await sql.query(
        "INSERT INTO roles(workspace_id,id,name) VALUES($1,'team_lead','Team lead') ON CONFLICT DO NOTHING",
        [w],
      );
      await sql.query(
        `INSERT INTO role_capabilities(workspace_id,role_id,capability)
        SELECT $1,'team_lead',c FROM unnest(ARRAY['conversations.read','conversations.reply','conversations.note','conversations.manage','conversations.assign','contacts.personal_data','macros.use','macros.create','macros.edit','tickets.manage']) c
        ON CONFLICT DO NOTHING`,
        [w],
      );
      // An archived tag (Settings S2b): kept for history, left out of pickers.
      await sql.query(
        "INSERT INTO tags(workspace_id,id,name,archived_at) VALUES($1,'legacy','Legacy',now()) ON CONFLICT DO NOTHING",
        [w],
      );
      // Two sample customer ticket types, with their own fields (kept out of the general
      // attributes above, which stay usable on any conversation).
      await sql.query(
        `INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type,options) VALUES
        ($1,'severity','Severity','conversation','options','["Low","Medium","High"]'),
        ($1,'affected_version','Affected version','conversation','string',NULL),
        ($1,'refund_amount','Refund amount','conversation','float',NULL),
        ($1,'refund_reason','Refund reason','conversation','string',NULL)
        ON CONFLICT DO NOTHING`,
        [w],
      );
      await sql.query(
        "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name='tickets_v1'",
        [w],
      );
      const seeded = (
        await sql.query("SELECT 1 FROM ticket_types WHERE workspace_id=$1", [w])
      ).rows.length;
      if (!seeded) {
        await saveTicketType(sql, w, "local-owner", {
          name: "Bug report",
          icon: "bug",
          category: "customer",
          states: [
            {
              key: "new",
              name: "New",
              customerLabel: "Received",
              kind: "submitted",
            },
            {
              key: "investigating",
              name: "Investigating",
              customerLabel: "In progress",
              kind: "in_progress",
            },
            {
              key: "waiting",
              name: "Waiting on customer",
              customerLabel: "Waiting for you",
              kind: "waiting_on_customer",
            },
            {
              key: "fixed",
              name: "Fixed",
              customerLabel: "Resolved",
              kind: "resolved",
            },
          ],
          transitions: [
            ["new", "investigating"],
            ["investigating", "waiting"],
            ["waiting", "investigating"],
            ["investigating", "fixed"],
            ["fixed", "investigating"],
          ],
          fields: [
            { attributeId: "severity", requiredToClose: true },
            { attributeId: "affected_version", requiredToClose: false },
          ],
        });
        await saveTicketType(sql, w, "local-owner", {
          name: "Refund request",
          icon: "coins",
          category: "customer",
          states: [
            { key: "submitted", name: "Submitted", kind: "submitted" },
            { key: "reviewing", name: "Reviewing", kind: "in_progress" },
            { key: "refunded", name: "Refunded", kind: "resolved" },
          ],
          transitions: [
            ["submitted", "reviewing"],
            ["reviewing", "refunded"],
          ],
          fields: [
            { attributeId: "refund_amount", requiredToClose: true },
            { attributeId: "refund_reason", requiredToClose: false },
          ],
        });
        // Back-office: finance approves refunds without talking to the customer.
        await saveTicketType(sql, w, "local-owner", {
          name: "Refund approval",
          icon: "wallet",
          category: "back_office",
          states: [
            { key: "pending", name: "Pending finance", kind: "submitted" },
            { key: "approved", name: "Approved", kind: "resolved" },
            { key: "declined", name: "Declined", kind: "resolved" },
          ],
          transitions: [
            ["pending", "approved"],
            ["pending", "declined"],
          ],
          fields: [],
        });
        // Tracker: one incident, many affected customers.
        await saveTicketType(sql, w, "local-owner", {
          name: "Incident",
          icon: "siren",
          category: "tracker",
          states: [
            {
              key: "investigating",
              name: "Investigating",
              kind: "in_progress",
            },
            { key: "monitoring", name: "Monitoring", kind: "in_progress" },
            { key: "resolved", name: "Resolved", kind: "resolved" },
          ],
          transitions: [
            ["investigating", "monitoring"],
            ["monitoring", "resolved"],
            ["investigating", "resolved"],
          ],
          fields: [],
        });
      }
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='sla_v1'",
        [w, options.sla !== false],
      );
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='portal_v1'",
        [w, options.portal !== false],
      );
      // Routing: Billing is a balanced team inbox (limit 20) with the owner (5) and Grace (3).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='routing_v1'",
        [w, options.routing !== false],
      );
      // Settings › Assignments › General: on locally. With nothing chosen it changes nothing.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='assignments_general_v1'",
        [w, options.routing !== false],
      );
      await sql.query(
        "UPDATE teams SET method='balanced',conversation_limit=20 WHERE workspace_id=$1 AND id='billing' AND method='manual' AND conversation_limit IS NULL",
        [w],
      );
      await sql.query(
        "INSERT INTO teammate_teams(workspace_id,teammate_id,team_id) VALUES($1,'owner','billing') ON CONFLICT DO NOTHING",
        [w],
      );
      await sql.query(
        "UPDATE teammates SET conversation_limit=CASE id WHEN 'owner' THEN 5 ELSE 3 END WHERE workspace_id=$1 AND id IN ('owner','grace') AND conversation_limit IS NULL",
        [w],
      );
      // A sample SLA policy on the seeded office hours (Mon–Fri 09:00–17:00 UTC).
      await sql.query(
        `INSERT INTO sla_policies(workspace_id,id,name,position,conditions,targets,hours,pause)
        VALUES($1,'standard','Standard support',10,NULL,$2,'business','{"snoozed":true,"waiting_on_customer":true}')
        ON CONFLICT DO NOTHING`,
        [
          w,
          JSON.stringify({
            first_response: 60 * 60_000,
            next_response: 2 * 60 * 60_000,
            time_to_close: 8 * 60 * 60_000,
            time_to_resolve: 24 * 60 * 60_000,
          }),
        ],
      );
      // Knowledge (phase 07): a published public article and an internal draft to try editing.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='knowledge_v1'",
        [w, options.knowledge !== false],
      );
      // The public help center (phase 07, B1): /help/{workspace}/relay-help.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='help_center_v1'",
        [w, options.helpCenter !== false],
      );
      // Website sync (phase 07, C1b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='knowledge_sync_v1'",
        [w, options.knowledgeSync !== false],
      );
      // The Settings area (S1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='settings_v1'",
        [w, options.settings !== false],
      );
      // The AI index (phase 07, C2a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='knowledge_index_v1'",
        [w, options.knowledgeIndex !== false],
      );
      // Messenger drafts (messenger settings M1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='messenger_v3'",
        [w, options.messengerV3 !== false],
      );
      // The AI agent (phase 08).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='ai_agent_v1'",
        [w, options.aiAgent !== false],
      );
      // Content health (phase 07, C2b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='knowledge_health_v1'",
        [w, options.knowledgeHealth !== false],
      );
      // Zoe's review queue (phase 08, C2a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='zoe_review_v1'",
        [w, options.zoeReview !== false],
      );
      // Zoe's monitors and incidents (phase 08, C2b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='zoe_monitors_v1'",
        [w, options.zoeMonitors !== false],
      );
      // Data connectors (phase 09, D1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='ai_actions_v1'",
        [w, options.aiActions !== false],
      );
      // Workflows (phase 11, W1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='workflows_v1'",
        [w, options.workflows !== false],
      );
      // Channels (phase 12, E1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='channels_v1'",
        [w, options.channelsFlag !== false],
      );
      // Email in (phase 12, E2): each brand an inbound address; the demo's default brand's is fixed,
      // `demo+support@inbound.relay.localhost`, to send to locally.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='channel_email_v1'",
        [w, options.emailFlag !== false],
      );
      await sql.query(
        "INSERT INTO email_settings(workspace_id,brand_id,token) VALUES($1,'default',$2) ON CONFLICT DO NOTHING",
        [w, "support"],
      );
      // WhatsApp (phase 12, E5).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='channel_whatsapp_v1'",
        [w, options.whatsappFlag !== false],
      );
      // SMS (phase 12, E6).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='channel_sms_v1'",
        [w, options.smsFlag !== false],
      );
      // Instagram and Facebook Messenger (phase 12, E7).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name IN ('channel_facebook_v1','channel_instagram_v1')",
        [w, options.metaFlag !== false],
      );
      // The developer platform (phase 15, D1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='developer_api_v1'",
        [w, options.developerFlag !== false],
      );
      // Security, compliance and admin (phase 16, C1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='security_v1'",
        [w, options.securityFlag !== false],
      );
      // Phase 17 I1: importing from Intercom.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='import_v1'",
        [w, options.importFlag !== false],
      );
      // Phase 10 K1: the agent copilot.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='copilot_v1'",
        [w, options.copilotFlag !== false],
      );
      // Phase 16 C9d: the workspace's own AI providers.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='ai_providers_v1'",
        [w, options.aiProvidersFlag !== false],
      );
      // Phase 16 C10a: invoices and billing details.
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='billing_v1'",
        [w, options.billingFlag !== false],
      );
      // Reporting (phase 14, R1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='reports_v1'",
        [w, options.reportsFlag !== false],
      );
      // Outbound (phase 13, O2).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_v1'",
        [w, options.outboundFlag !== false],
      );
      // Email campaigns (phase 13, O4a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_email_v1'",
        [w, options.outboundEmailFlag !== false],
      );
      // Posts and lists (phase 13, O4b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_post_v1'",
        [w, options.outboundPostFlag !== false],
      );
      // Texts and WhatsApp broadcasts (phase 13, O4c).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_broadcast_v1'",
        [w, options.outboundBroadcastFlag !== false],
      );
      // A/B tests (phase 13, O5).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_ab_v1'",
        [w, options.outboundAbFlag !== false],
      );
      // News items (phase 13, O6a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_news_v1'",
        [w, options.outboundNewsFlag !== false],
      );
      // Surveys (phase 13, O6b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_survey_v1'",
        [w, options.outboundSurveyFlag !== false],
      );
      // Surveys by email (phase 13, O6c).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_survey_email_v1'",
        [w, options.outboundSurveyEmailFlag !== false],
      );
      // Checklists (phase 13, O7b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_checklist_v1'",
        [w, options.outboundChecklistFlag !== false],
      );
      // Product tours (phase 13, O8a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_tour_v1'",
        [w, options.outboundTourFlag !== false],
      );
      // Building on the site (phase 13, O8b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_builder_v1'",
        [w, options.outboundBuilderFlag !== false],
      );
      // Series (phase 13, O9a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_series_v1'",
        [w, options.outboundSeriesFlag !== false],
      );
      // Outbound's links to workflows (phase 13, O9b).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_workflows_v1'",
        [w, options.outboundWorkflowsFlag !== false],
      );
      // Recognising someone who comes from an email (phase 13, O4d).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_recognise_v1'",
        [w, options.outboundRecogniseFlag !== false],
      );
      // Tooltips (phase 13, O7a).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='outbound_tooltip_v1'",
        [w, options.outboundTooltipFlag !== false],
      );
      // Events, subscriptions and segments (phase 13, O1).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='segments_v1'",
        [w, options.segmentsFlag !== false],
      );
      // Custom objects (phase 01, P3).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='custom_objects_v1'",
        [w, options.customObjectsFlag !== false],
      );
      // Voice (phase 12, E9).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='channel_voice_v1'",
        [w, options.voiceFlag !== false],
      );
      // Slack and Discord (phase 12, E8).
      await sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name IN ('channel_slack_v1','channel_discord_v1')",
        [w, options.communityFlag !== false],
      );
      await seedKnowledge(sql, w);
      await seedKnowledgeFile(
        sql,
        w,
        options.attachments ?? localFiles.storage,
      );
      if (options.helpArticles && w === "demo")
        await seedHelpArticles(sql, w, options.attachments ?? localFiles.storage);
      // Seeded articles bypass publishing, so they are indexed for search here.
      await reindexKnowledge(sql, w);
      if (options.tickets === false)
        await sql.query(
          "UPDATE workspace_features SET enabled=false WHERE workspace_id=$1 AND name='tickets_v1'",
          [w],
        );
    });
  // Explicit local seed opt-in. Deployed flags remain off by default.
  for (const w of ["demo", "other"])
    await tenant(db.connect, w, (sql) =>
      sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='agent_inbox_v1'",
        [w, options.agentInbox !== false],
      ),
    );
  for (const w of ["demo", "other"])
    await tenant(db.connect, w, (sql) =>
      sql.query(
        "UPDATE workspace_features SET enabled=$2 WHERE workspace_id=$1 AND name='agent_inbox_views_v1'",
        [w, options.inboxViews === true],
      ),
    );
  // Development seed: one 200-part conversation per workspace, to try scrolling back.
  // Fixed idempotency keys make this a no-op on restart.
  if (options.longTimeline)
    for (const w of ["demo", "other"])
      await tenant(db.connect, w, async (sql) => {
        const identity = await getIdentity(sql, w, "anonymous", "long-history");
        const { conversationId } = (await command(
          sql,
          w,
          {
            type: "contact",
            identityId: identity.identityId,
            brandId: "default",
          },
          "local-seed-long-start",
          { action: "start", text: "Long history demo" },
        )) as { conversationId: string };
        for (let i = 1; i <= 200; i++)
          await command(
            sql,
            w,
            { type: "teammate", principal: "local-owner" },
            "local-seed-long-" + i,
            {
              action: i % 10 === 0 ? "note" : "reply",
              conversationId,
              text: (i % 10 === 0 ? "Team note " : "Reply ") + i,
            },
          );
        // The same customer, with details and two earlier conversations, for the sidebar.
        await sql.query(
          `UPDATE contacts SET name='Jo Bloggs',role='lead',origin_timezone='Europe/London'
          WHERE workspace_id=$1 AND id=(SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2)`,
          [w, identity.identityId],
        );
        await sql.query(
          `INSERT INTO contact_emails(workspace_id,contact_id,email,verified)
          SELECT $1,contact_id,'jo@example.test',true FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2
          ON CONFLICT DO NOTHING`,
          [w, identity.identityId],
        );
        for (const text of ["Where is my order?", "Change my plan"])
          await command(
            sql,
            w,
            {
              type: "contact",
              identityId: identity.identityId,
              brandId: "default",
            },
            "local-seed-earlier-" + text,
            { action: "start", text },
          );
      });
  // Development seed (phase 11 W2): a draft workflow in the demo workspace, to open in the builder.
  // Its fixed idempotency key makes this a no-op on restart, even after it's renamed or archived.
  if (options.exampleWorkflow && options.workflows !== false)
    await tenant(db.connect, "demo", (sql) =>
      changeWorkflow(sql, "demo", "local-owner", "local-seed-workflow", {
        action: "create",
        name: "Example: route refund requests",
        definition: {
          trigger: { type: "first_message", options: {} },
          when: { match: "all", items: [] },
          paths: [
            {
              id: "A",
              label: "Start",
              steps: [],
              next: {
                type: "branch",
                branches: [
                  {
                    label: "Asks for a refund",
                    when: { match: "any", items: [{ field: "message.text", op: "contains", value: "refund" }] },
                    path: "B",
                  },
                ],
                else: "C",
              },
            },
            {
              id: "B",
              label: "Refunds",
              steps: [
                { id: "seed-tag", type: "tag_add", options: { tagId: "refund" } },
                { id: "seed-assign", type: "assign", options: { teamId: "billing" } },
                { id: "seed-priority", type: "priority", options: { value: true } },
              ],
              next: { type: "end" },
            },
            {
              id: "C",
              label: "Everyone else",
              steps: [{ id: "seed-note", type: "note", options: { text: "Not a refund: triage as usual." } }],
              next: { type: "end" },
            },
          ],
        },
      }),
    );
  // W3: a draft that talks to the customer (reply buttons), to test against a conversation.
  if (options.exampleWorkflow && options.workflows !== false)
    await tenant(db.connect, "demo", (sql) =>
      changeWorkflow(sql, "demo", "local-owner", "local-seed-workflow-buttons", {
        action: "create",
        name: "Example: ask what they need",
        definition: {
          trigger: { type: "first_message", options: {} },
          when: { match: "all", items: [] },
          paths: [
            {
              id: "A",
              label: "Start",
              steps: [{ id: "seed-hello", type: "message", options: { text: "Hi! Let's get you to the right place." } }],
              next: {
                type: "buttons",
                text: "What can we help with?",
                buttons: [
                  { label: "Billing", path: "B" },
                  { label: "Something else", path: "C" },
                ],
                other: "C",
                timeoutSeconds: 86_400,
                timedOut: "C",
              },
            },
            {
              id: "B",
              label: "Billing",
              steps: [
                { id: "seed-billing-tag", type: "tag_add", options: { tagId: "refund" } },
                { id: "seed-billing-team", type: "assign", options: { teamId: "billing" } },
                { id: "seed-reply-time", type: "reply_time", options: {} },
              ],
              next: { type: "end" },
            },
            { id: "C", label: "Zoe", steps: [], next: { type: "zoe", resolved: "D", handedOver: "D", timeoutSeconds: 86_400, timedOut: "D" } },
            { id: "D", label: "Done", steps: [], next: { type: "end" } },
          ],
        },
      }),
    );
  // Two-workspace views seed: the owner's default views plus one shared view each. Fixed
  // idempotency keys make this a no-op on restart; queued rebuilds run in the loop below.
  if (options.inboxViews)
    for (const w of ["demo", "other"])
      await tenant(db.connect, w, async (sql) => {
        await mutateView(sql, w, "local-owner", "local-seed-views-init", {
          action: "initialize",
        });
        await mutateView(sql, w, "local-owner", "local-seed-views-shared", {
          action: "save",
          name: "Open priority (shared)",
          shared: true,
          filter: {
            and: [
              { field: "state", op: "eq", value: "open" },
              { field: "priority", op: "eq", value: true },
            ],
          },
        });
      });
  // Loopback substitutes for Queues/Cron/alarms. Status is persisted and pushed, never polled by the browser.
  const handlers: Record<string, JobHandler> = {
    "inbox.views.rebuild": (job) => rebuildViews(db.connect, job),
    "inbox.views.project": (job) =>
      projectionJob(db.connect, job, (w) => publishBatch(w, [""])),
    "search.reindex": (job) => reindexSearch(db.connect, job),
    "customer.unread.rebuild": (job) => rebuildCustomerUnread(db.connect, job),
    "conversation.metrics": (job) => computeResponseMetrics(db.connect, job),
    "bulk.apply": (job) => runBulkApply(db.connect, job),
    "bulk.undo": (job) => runBulkUndo(db.connect, job),
    "ticket.broadcast": (job) => runBroadcast(db.connect, job),
    "sla.reevaluate": (job) => reevaluateJob(db.connect, job),
  };
  // Phase 15 D3: webhook events fanned out, and deliveries sent.
  handlers["webhooks.run"] = (job) => runWebhooks(db.connect, env.webhooks!, job);
  // Phase 15 D2: the API's data exports, in parts.
  if (env.attachments) handlers["api.export"] = (job) => exportJob(db.connect, env.attachments!, job);
  if (env.attachments) handlers["audit.export"] = (job) => auditExportJob(db.connect, env.attachments!, job);
  // Phase 16 C5a: a person's data exported, or deleted with a signed certificate.
  handlers["dsr.export"] = (job) => dataExportJob(db.connect, { storage: env.attachments, key: keys.connector }, job);
  // C5b: and from the analytical store and the Twilio stand-in.
  // Phase 16 C6a: retention policies applied (the same later stages as a deletion).
  handlers["links.check"] = (job) => linksJob(db.connect, { reputation: env.linkReputation }, job);
  handlers["retention.apply"] = (job) => retentionJob(db.connect, { storage: env.attachments, key: keys.connector, analytics: env.analytics, sms: sms.api }, job);
  handlers["dsr.delete"] = (job) => dataDeleteJob(db.connect, { storage: env.attachments, key: keys.connector, analytics: env.analytics, sms: sms.api }, job);
  if (env.attachments)
    handlers["attachment.scan"] = (job) =>
      attachmentScan(db.connect, env.attachments!, job);
  if (env.attachments)
    handlers["knowledge.file.process"] = (job) =>
      processKnowledgeFile(db.connect, env.attachments!, job);
    handlers["messenger.asset.process"] = (job) =>
      processBrandAsset(db.connect, env.attachments!, job);
  // The help center's "Import your brand": the same fetch policy as website sync.
  handlers["help.brand.import"] = (job) => runBrandImport(env.sync?.policy ?? {}, job);
  // Invoices (phase 16 C10a): charged with the stand-in provider, which takes no money.
  handlers["invoice.charge"] = (job) => runInvoiceCharge(db.connect, env.billing ?? {}, job);
  // T3b: an uninstalled app is told, so it can delete what it holds (signed, a few tries at most).
  handlers["app.uninstalled"] = (job) => notifyUninstalled(db.connect, env.canvas, job);
  handlers["knowledge.sync.run"] = (job) =>
    runSync(db.connect, env.sync ?? {}, job);
  handlers["knowledge.index"] = (job) =>
    runIndex(db.connect, env.knowledgeIndex!, job);
  handlers["knowledge.duplicates"] = (job) =>
    runDuplicates(db.connect, env.knowledgeIndex!, job);
  handlers["ai.reply"] = (job) => runAiReply(db.connect, env.ai!, job);
  // Phase 10 K2: copilot's summary when a conversation is reassigned or handed over.
  handlers["copilot.summary"] = (job) => runCopilotSummary(db.connect, env.ai!, job);
  handlers["copilot.triage"] = (job) => runCopilotTriage(db.connect, env.ai!, job);
  handlers["connector.test"] = (job) => runConnectorTest(db.connect, env.connectors!, job);
  // Phase 16 C9d: Save and test on Settings › AI providers.
  handlers["ai.provider.test"] = (job) => runProviderTest(db.connect, env.ai!.providers!, job);
  // Phase 17 I1: a step of an import from Intercom (the stand-in's, locally).
  handlers["import.run"] = (job) => runImport(db.connect, env.importer!, job);
  handlers["procedure.resume"] = (job) => runProcedureResume(db.connect, env.ai!, job);
  // Phase 11: workflows triggered, and waiting runs resumed.
  // W3: workflows call read connectors with the same key and fetch policy as Zoe.
  handlers["workflow.start"] = (job) => startWorkflows(db.connect, job, { connectors: env.connectors });
  handlers["assignment.default"] = (job) => runDefaultAssignment(db.connect, job);
  handlers["workflow.resume"] = (job) => resumeWorkflow(db.connect, job, { connectors: env.connectors });
  handlers["workflow.timed"] = (job) => runTimedWorkflows(db.connect, job);
  // Phase 12: replies delivered on their conversation's channel.
  const unregister = (options.channels ?? []).map(registerChannel);
  handlers["channel.deliver"] = (job) => runDelivery(db.connect, { providers: { email: emailOut, whatsapp: whatsappEnv, sms: smsEnv, meta: metaEnv, community: communityEnv } }, job);
  handlers["community.receive"] = (job) => receiveCommunityJob(db.connect, communityEnv, job);
  handlers["voice.record"] = (job) => startRecordingJob(db.connect, voiceEnv, job);
  handlers["voice.recording"] = (job) => readRecordingJob(db.connect, voiceEnv, job);
  handlers["voice.number"] = (job) => configureVoiceNumberJob(db.connect, voiceEnv, job);
  handlers["voice.search"] = (job) => searchNumbersJob(db.connect, voiceEnv, job);
  handlers["voice.buy"] = (job) => buyNumberJob(db.connect, voiceEnv, job);
  handlers["outbound.launch"] = (job) => launchJob(db.connect, job);
  handlers["analytics.project"] = (job) => projectJob(db.connect, { connect: analyticsDb.connect }, job);
  env.analytics = { connect: analyticsDb.connect };
  // Discord's gateway runs only deployed (a Durable Object); locally, messages come by /dev/discord.
  handlers["community.check"] = (job) => checkCommunityJob(db.connect, communityEnv, job);
  // Development seed (phase 12 E8): a Slack workspace and a Discord server for the default brand.
  if (options.exampleCommunity && options.communityFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM community_connections WHERE workspace_id='demo'")).rows.length) return;
      await q.query(
        `INSERT INTO community_connections(workspace_id,id,platform,brand_id,external_id,name,bot_user_id,token_sealed,token_hint,secret_sealed,status,created_by,checked_at)
         VALUES('demo','demo-slack','slack','default',$1,$2,$3,$4,$5,$6,'connected','owner',now())`,
        [
          LOCAL_SLACK.teamId,
          LOCAL_SLACK.team,
          LOCAL_SLACK.botUserId,
          await seal(keys.connector, "demo", "community:demo-slack", "token", LOCAL_SLACK.token),
          LOCAL_SLACK.token.slice(-4),
          await seal(keys.connector, "demo", "community:demo-slack", "secret", LOCAL_SLACK.signingSecret),
        ],
      );
      await q.query(
        `INSERT INTO community_connections(workspace_id,id,platform,brand_id,external_id,name,bot_user_id,token_sealed,token_hint,status,gateway_state,created_by,checked_at)
         VALUES('demo','demo-discord','discord','default',$1,$2,$1,$3,$4,'connected','local: messages by /dev/discord','owner',now())`,
        [LOCAL_DISCORD.botId, LOCAL_DISCORD.username, await seal(keys.connector, "demo", "community:demo-discord", "token", LOCAL_DISCORD.token), LOCAL_DISCORD.token.slice(-4)],
      );
    });
  handlers["meta.receive"] = (job) => receiveMetaJob(db.connect, metaEnv, job);
  handlers["meta.check"] = (job) => checkMetaPageJob(db.connect, metaEnv, job);
  // Development seed (phase 12 E7): the default brand's Page and its Instagram account, connected.
  if (options.exampleMeta && options.metaFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM meta_pages WHERE workspace_id='demo'")).rows.length) return;
      const id = "demo-meta";
      await q.query(
        `INSERT INTO meta_pages(workspace_id,id,brand_id,page_id,page_name,ig_account_id,ig_username,token_sealed,token_hint,app_secret_sealed,verify_token,status,created_by,checked_at)
         VALUES('demo',$1,'default',$2,'Relay Demo',$3,'relay.demo',$4,$5,$6,'local-meta-verify-token','connected','owner',now())`,
        [
          id,
          LOCAL_META.pageId,
          LOCAL_META.igAccountId,
          await seal(keys.connector, "demo", `meta:${id}`, "token", LOCAL_META.token),
          LOCAL_META.token.slice(-4),
          await seal(keys.connector, "demo", `meta:${id}`, "app_secret", LOCAL_META.appSecret),
        ],
      );
    });
  handlers["sms.receive"] = (job) => receiveSmsJob(db.connect, smsEnv, job);
  handlers["sms.check"] = (job) => checkSmsAccountJob(db.connect, smsEnv, job);
  handlers["sms.number"] = (job) => connectSmsNumberJob(db.connect, smsEnv, job);
  // Development seed (phase 12 E6): the demo's Twilio account (the stand-in's credentials) and the
  // default brand's UK number, connected.
  if (options.exampleSms && options.smsFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM sms_accounts WHERE workspace_id='demo'")).rows.length) return;
      await q.query(
        "INSERT INTO sms_accounts(workspace_id,account_sid,token_sealed,token_hint,friendly_name,status,created_by,checked_at) VALUES('demo',$1,$2,$3,'Relay Demo','connected','owner',now())",
        [LOCAL_TWILIO.sid, await seal(keys.connector, "demo", "sms:account", "token", LOCAL_TWILIO.token), LOCAL_TWILIO.token.slice(-4)],
      );
      await q.query(
        "INSERT INTO sms_numbers(workspace_id,id,brand_id,phone,calling_code,number_sid,is_default,status,created_by) VALUES('demo','demo-sms','default',$1,$2,'PN447700900100',true,'connected','owner')",
        [LOCAL_TWILIO.numbers[0], callingCode(LOCAL_TWILIO.numbers[0])],
      );
    });
  // Development seed (phase 12 E9): the demo's UK number (E6's seed) takes calls; Zoe answers with
  // consent asked; the owner's phone is rung for a transfer.
  if (options.exampleVoice && options.exampleSms && options.voiceFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      await q.query("UPDATE sms_numbers SET voice=true WHERE workspace_id='demo' AND id='demo-sms'");
      await q.query("INSERT INTO voice_settings(workspace_id,zoe) VALUES('demo',true) ON CONFLICT DO NOTHING");
      await q.query("INSERT INTO voice_agents(workspace_id,teammate_id,phone) VALUES('demo','owner','+447700900999') ON CONFLICT DO NOTHING");
    });
  // Development seed (phase 13 O1): three people (a user who upgraded, a user who didn't, a lead),
  // with attributes and events; two subscription types; a saved segment ("Pro users").
  if (options.examplePeople && options.segmentsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM subscription_types WHERE workspace_id='demo'")).rows.length) return;
      const day = 86_400_000;
      const people = [
        { id: "ada-demo", name: "Ada Lovelace", email: "ada@example.com", profile: { plan: "pro", seats: 12 }, signedUp: 3, seen: 0, events: [["upgraded plan", 2], ["exported report", 1], ["exported report", 5]] },
        { id: "grace-demo", name: "Grace Hopper", email: "grace@example.com", profile: { plan: "free", seats: 1 }, signedUp: 40, seen: 12, events: [["exported report", 20]] },
      ] as const;
      for (const p of people) {
        const { contactId } = await getIdentity(q, "demo", "user", p.id, { name: p.name, email: p.email });
        // P1a: their custom data through the one writer, as typed values.
        await setContactAttributes(q, "demo", contactId, p.profile, { define: true });
        // P1b: Ada runs Analytical Engines Ltd; Grace is at the Navy Computing Lab.
        const company =
          p.id === "ada-demo"
            ? { company_id: "aeng", name: "Analytical Engines Ltd", plan: "Pro", seats: 12, monthly_spend: 480, custom_attributes: { region: "EMEA" } }
            : { company_id: "ncl", name: "Navy Computing Lab", plan: "Free", seats: 1, monthly_spend: 0, custom_attributes: { region: "AMER" } };
        const { id: companyId } = await upsertCompany(q, "demo", company);
        await attachCompany(q, "demo", contactId, companyId, p.id === "ada-demo" ? "Founder" : "Engineer", "api");
        // P1c: Ada and her company are tagged VIP.
        if (p.id === "ada-demo") {
          await q.query("INSERT INTO tags(workspace_id,id,name) VALUES('demo','vip','VIP') ON CONFLICT DO NOTHING");
          await tagContact(q, "demo", contactId, "vip", "api");
          await tagCompany(q, "demo", companyId, "vip", "api");
        }
        await q.query("UPDATE contacts SET signed_up_at=$2,last_seen_at=$3 WHERE workspace_id='demo' AND id=$1", [
          contactId,
          new Date(Date.now() - p.signedUp * day).toISOString(),
          new Date(Date.now() - p.seen * day).toISOString(),
        ]);
        for (const [i, [name, ago]] of p.events.entries())
          await q.query("INSERT INTO contact_events(workspace_id,id,contact_id,name,metadata,source,dedupe_key,occurred_at) VALUES('demo',$1,$2,$3,'{}','api',$4,$5)", [
            crypto.randomUUID(),
            contactId,
            name,
            `seed:${p.id}:${i}`,
            new Date(Date.now() - ago * day).toISOString(),
          ]);
      }
      await getIdentity(q, "demo", "anonymous", "lead-demo", { name: "Linus Lead", email: "linus@example.com" });
      // P3: an Order type (status, total, placed) referring to its customer, and two of Ada's orders.
      if (options.customObjectsFlag !== false) {
        const made = (await changeObjectTypes(q, "demo", "local-owner", "seed-order-type", { action: "create_type", key: "order", name: "Order", description: "Orders from the shop" })).types;
        const order = made.find((t) => t.key === "order")!;
        await changeObjectTypes(q, "demo", "local-owner", "seed-order-status", { action: "add_field", typeId: order.id, name: "status", valueType: "options", options: ["placed", "shipped", "delivered", "refunded"] });
        await changeObjectTypes(q, "demo", "local-owner", "seed-order-total", { action: "add_field", typeId: order.id, name: "total", valueType: "float" });
        await changeObjectTypes(q, "demo", "local-owner", "seed-order-placed", { action: "add_field", typeId: order.id, name: "placed", valueType: "date" });
        await changeObjectTypes(q, "demo", "local-owner", "seed-order-customer", { action: "add_reference", typeId: order.id, name: "customer", target: "contact", cardinality: "one" });
        const type = await typeByKey(q, "demo", "order", true);
        const ada = (await q.query<{ id: string }>("SELECT id FROM contacts WHERE workspace_id='demo' AND external_id='ada-demo'")).rows[0].id;
        await upsertRecord(q, "demo", type, { external_id: "ORD-1042", attributes: { status: "shipped", total: 129.5, placed: new Date(Date.now() - 4 * day).toISOString() }, references: { customer: ada } });
        await upsertRecord(q, "demo", type, { external_id: "ORD-0977", attributes: { status: "delivered", total: 48, placed: new Date(Date.now() - 30 * day).toISOString() }, references: { customer: ada } });
      }
      await q.query(
        `INSERT INTO event_definitions(workspace_id,name,description,count,first_seen_at,last_seen_at)
         SELECT 'demo',name,'',count(*),min(occurred_at),max(occurred_at) FROM contact_events WHERE workspace_id='demo' GROUP BY name ON CONFLICT DO NOTHING`,
      );
      await q.query("INSERT INTO subscription_types(workspace_id,id,name,description,consent,channel,created_by) VALUES('demo','product-updates','Product updates','New features, once a month','opt_out','email','owner'),('demo','offers-sms','Offers by SMS','Discounts and offers','opt_in','sms','owner')");
      await q.query("INSERT INTO segments(workspace_id,id,name,definition,created_by,updated_by) VALUES('demo','pro-users','Pro users',$1,'owner','owner')", [
        JSON.stringify({ match: "all", rules: [{ field: "role", op: "is", value: "user" }, { field: "attribute", key: "plan", op: "is", value: "pro" }] }),
      ]);
    });
  // Development seed (phase 13 O2): "Product tips" (in-app, opt-out), and a live chat to pro users,
  // once, from the owner: Ada (the demo's pro user) gets it when she next visits.
  if (options.exampleOutbound && options.examplePeople && options.outboundFlag !== false && options.segmentsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM outbound_messages WHERE workspace_id='demo'")).rows.length) return;
      await q.query("INSERT INTO subscription_types(workspace_id,id,name,description,consent,channel,created_by) VALUES('demo','product-tips','Product tips','Tips in the messenger','opt_out','in_app','owner') ON CONFLICT DO NOTHING");
      const def = {
        type: "chat",
        content: { text: "Hi! Thanks for upgrading to Pro. Want a quick tour of what's new?", senderId: "owner" },
        subscriptionTypeId: "product-tips",
        audience: { segmentId: "pro-users", rules: { match: "all", rules: [] }, sendTime: [] },
        delivery: { mode: "ongoing" },
        reentry: { mode: "once" },
        cap: null,
        quietHours: false,
        goal: { event: "exported report", days: 14 },
        holdoutPercent: 0,
        startAt: null,
        stopAt: null,
      };
      await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','welcome-pro','chat','Welcome to Pro','live',$1,1,'owner','owner')", [JSON.stringify(def)]);
      await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','welcome-pro',1,$1,'owner')", [JSON.stringify(def)]);
      // O3: a banner draft to try in the Outbound area.
      const banner = {
        ...def,
        type: "banner",
        content: { text: "Scheduled maintenance tonight, 22:00 to 23:00 UTC.", position: "top", dismissible: true, action: { label: "Status page", url: "https://status.example.com" } },
        audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
        goal: null,
      };
      await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','maintenance','banner','Maintenance tonight','draft',$1,'owner','owner')", [JSON.stringify(banner)]);
      // O5: a banner draft with an A/B test: two wordings, decided by exporting a report within 14 days.
      if (options.exampleAbTest && options.outboundAbFlag !== false) {
        const action = { label: "Try it", url: "https://acme.example/reports" };
        const tested = {
          ...def,
          type: "banner",
          content: { text: "New: share any report with your team.", position: "top", dismissible: true, action },
          test: { content: { text: "Your team can now see your reports: share one in a click.", position: "top", dismissible: true, action }, expectedPercent: 10, minPoints: 5 },
          audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
          quietHours: false,
        };
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','reports-ab','banner','Shared reports: which wording?','draft',$1,'owner','owner')", [JSON.stringify(tested)]);
      }
      const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
      // O4b: a post draft for the beta testers, a small list uploaded for it (Ada and Grace; its
      // third row matched nobody, so it isn't kept).
      if (options.outboundPostFlag !== false) {
        const listId = "0b4b0000-0000-4000-8000-000000000001";
        const post = {
          ...def,
          type: "post",
          content: {
            text: "",
            senderId: "owner",
            title: "Shared reports are here",
            doc: {
              type: "doc",
              content: [
                paragraph({ type: "text", text: "Hi " }, { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } }, { type: "text", text: ", thanks for testing the beta." }),
                paragraph({ type: "text", text: "Reports can now be shared with anyone on your team. Tell us what you think: just reply here." }),
                paragraph({ type: "text", text: "See how it works", marks: [{ type: "link", attrs: { href: "https://acme.example/shared-reports" } }] }),
              ],
            },
          },
          audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [], listId },
          goal: null,
        };
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','beta-post','post','Beta: shared reports','draft',$1,'owner','owner')", [JSON.stringify(post)]);
        await q.query("INSERT INTO outbound_lists(workspace_id,id,message_id,file_name,row_count,matched,created_by) VALUES('demo',$1,'beta-post','beta-testers.csv',3,2,'owner')", [listId]);
        await q.query(
          "INSERT INTO outbound_list_members(workspace_id,list_id,contact_id) SELECT DISTINCT 'demo',$1,contact_id FROM contact_emails WHERE workspace_id='demo' AND lower(email) IN ('ada@example.com','grace@example.com') ON CONFLICT DO NOTHING",
          [listId],
        );
      }
      // O6a: a live news item for signed-in users, pushed to them (unread until read), and a draft.
      if (options.exampleNews && options.outboundNewsFlag !== false) {
        const item = (title: string, ...content: unknown[]) => ({
          ...def,
          type: "news",
          content: { text: "", senderId: "owner", title, doc: { type: "doc", content }, push: false },
          audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
          delivery: { mode: "ongoing" },
          goal: null,
        });
        const live = {
          ...item(
            "Shared reports are here",
            paragraph({ type: "text", text: "Hi " }, { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } }, { type: "text", text: ", reports can now be shared with anyone on your team." }),
            paragraph({ type: "text", text: "See how it works", marks: [{ type: "link", attrs: { href: "https://acme.example/shared-reports" } }] }),
          ),
          goal: { event: "exported report", days: 14 },
        };
        live.content.push = true;
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','news-shared-reports','news','News: shared reports','live',$1,1,'owner','owner')", [JSON.stringify(live)]);
        await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','news-shared-reports',1,$1,'owner')", [JSON.stringify(live)]);
        const draft = item("A faster inbox", paragraph({ type: "text", text: "The inbox now loads twice as fast, even with thousands of conversations." }));
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','news-faster-inbox','news','News: a faster inbox','draft',$1,'owner','owner')", [JSON.stringify(draft)]);
      }
      // O7a: a tooltip on the demo page's "Enable reply notifications", and a draft on "Open support".
      if (options.exampleTooltips && options.outboundTooltipFlag !== false) {
        const tooltip = (content: Record<string, unknown>) => ({
          ...def,
          type: "tooltip",
          content: { text: "", title: "", action: null, show: "hover", side: "auto", ...content },
          audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [{ field: "page_url", op: "contains", value: "tooltips" }] },
          delivery: { mode: "ongoing" },
          reentry: { mode: "once" },
          cap: null,
          quietHours: false,
          goal: null,
          holdoutPercent: 0,
        });
        const live = tooltip({
          title: "Never miss a reply",
          text: "Your browser tells you when we answer, even on another tab.",
          action: { label: "How alerts work", url: "https://acme.example/alerts" },
          targets: [{ by: "tag", value: "reply-alerts" }, { by: "text", value: "Enable reply notifications" }],
        });
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','tooltip-alerts','tooltip','Tooltip: reply alerts','live',$1,1,'owner','owner')", [JSON.stringify(live)]);
        await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','tooltip-alerts',1,$1,'owner')", [JSON.stringify(live)]);
        const draft = tooltip({ text: "Ask us anything: we usually answer within a few minutes.", targets: [{ by: "selector", value: "#open-support" }], show: "marker" });
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','tooltip-support','tooltip','Tooltip: asking for help','draft',$1,'owner','owner')", [JSON.stringify(draft)]);
      }
      // O8a: a tour of the demo page for signed-in users, on pages with "tours" in the address, then on
      // to another page and back; and a draft with choices.
      if (options.exampleTours && options.outboundTourFlag !== false) {
        const step = (id: string, x: Record<string, unknown>) => ({ id, title: "", text: "", targets: [], side: "auto", page: null, advance: "button", event: null, buttons: [], then: "next", ...x });
        const tour = (content: Record<string, unknown>) => ({
          ...def,
          type: "tour",
          content: { text: "", steps: [], autoStart: true, ...content },
          audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [{ field: "page_url", op: "contains", value: "tours" }] },
          delivery: { mode: "ongoing" },
          reentry: { mode: "once" },
          cap: null,
          quietHours: false,
          goal: null,
          holdoutPercent: 0,
        });
        const live = tour({
          steps: [
            step("help", { title: "Welcome to Acme", text: "Need a hand? This opens a conversation with us.", targets: [{ by: "selector", value: "#open-support" }] }),
            step("alerts", { title: "Turn on alerts", text: "Press this button, so you never miss a reply.", targets: [{ by: "tag", value: "reply-alerts" }], advance: "press" }),
            step("reports", { title: "Your reports", text: "Everything you export is on this page.", targets: [{ by: "text", value: "Open the local agent inbox" }], page: "/reports", then: "end" }),
          ],
        });
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','tour-welcome','tour','Tour: welcome','live',$1,1,'owner','owner')", [JSON.stringify(live)]);
        await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','tour-welcome',1,$1,'owner')", [JSON.stringify(live)]);
        const draft = tour({
          autoStart: false,
          steps: [
            step("what", { title: "What are you here for?", text: "Choose one, and we'll show you around.", buttons: [{ label: "Getting help", to: "help" }, { label: "Alerts", to: "alerts" }, { label: "Not now", to: "end" }] }),
            step("help", { title: "Getting help", text: "Open a conversation here.", targets: [{ by: "selector", value: "#open-support" }], then: "end" }),
            step("alerts", { title: "Alerts", text: "Turn them on here.", targets: [{ by: "tag", value: "reply-alerts" }], then: "end" }),
          ],
        });
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','tour-choices','tour','Tour: look around','draft',$1,'owner','owner')", [JSON.stringify(draft)]);
      }
      // O9a: a live series started by an event (so opening the demo sets nothing off), with Ada in its
      // wait, Grace gone at the goal and Linus in its control group; and a draft with a split.
      if (options.exampleSeries && options.outboundSeriesFlag !== false) {
        const { changeSeries } = await import("../server/outbound-series");
        const banner = (id: string, name: string, text: string, next: string) => ({ id, name, kind: "message", messageId: crypto.randomUUID(), type: "banner", content: { text, position: "top", dismissible: true, action: null }, subscriptionTypeId: "product-tips", sendTime: [], quietHours: false, giveUpDays: 7, next, notSeen: "" });
        const exit = { id: "exit", name: "Exit", kind: "exit" };
        const make = async (key: string, name: string, definition: Record<string, unknown>) => {
          const made = (await changeSeries(q, "demo", "local-owner", `seed-series-${key}`, { action: "create", name })) as { series: { id: string; revision: number } };
          await changeSeries(q, "demo", "local-owner", `seed-series-${key}-save`, { action: "save", id: made.series.id, revision: made.series.revision, definition });
          return made.series.id;
        };
        const hello = banner("hello", "Welcome to Pro", "Welcome to Pro! Your new reports are ready.", "days");
        const id = await make("live", "Welcome to Pro", {
          entry: { on: "event", event: "upgraded plan", segmentId: "all-users", rules: { match: "all", rules: [] } },
          leaveWhenNoMatch: true,
          repeatDays: null,
          goal: { event: "exported report", days: 14 },
          holdoutPercent: 10,
          start: "hello",
          blocks: [
            hello,
            { id: "days", name: "First days", kind: "wait", minutes: 2880, next: "clicked" },
            { id: "clicked", name: "Had a look?", kind: "condition", ways: [{ id: "yes", name: "Clicked it", check: { by: "message", block: "hello", did: "clicked" }, to: "exit" }], else: "help" },
            { ...banner("help", "Offer a hand", "", "exit"), type: "chat", content: { text: "Can I show you around your new reports?", senderId: "owner" } },
            exit,
          ],
        });
        await changeSeries(q, "demo", "local-owner", "seed-series-live-publish", { action: "publish", id });
        const contact = async (name: string) => (await q.query<{ id: string }>("SELECT id FROM contacts WHERE workspace_id='demo' AND name=$1", [name])).rows[0]?.id;
        const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
        const member = (contactId: string, m: string, x: { status: string; reason?: string; block?: string; arrived?: string; until?: string; steps: number; entered: string; ended?: string }) =>
          q.query("INSERT INTO outbound_series_members(workspace_id,id,series_id,version,contact_id,run,status,reason,block_id,arrived_at,deadline,due_at,steps,entered_at,ended_at) VALUES('demo',$1,$2,1,$3,1,$4,$5,$6,$7,$8,$8,$9,$10,$11)", [m, id, contactId, x.status, x.reason ?? "", x.block ?? null, x.arrived ?? null, x.until ?? null, x.steps, x.entered, x.ended ?? null]);
        const shown = async (contactId: string, m: string, entered: string, seen: string) => {
          await q.query("INSERT INTO outbound_series_steps(workspace_id,member_id,seq,series_id,block_id,way,why,arrived_at,left_at) VALUES('demo',$1,1,$2,'hello','next','{\"seen\":true}',$3,$4)", [m, id, entered, seen]);
          await q.query("INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,occurrence,variant,status,entered_at,seen_at,dismissed_at,series_member_id) VALUES('demo',$1,$2,1,$3,$4,$4,'message','sent',$5,$6,$6,$7)", [crypto.randomUUID(), hello.messageId, contactId, `series:${m}`, entered, seen, m]);
        };
        const [ada, grace, linus] = [await contact("Ada Lovelace"), await contact("Grace Hopper"), await contact("Linus Lead")];
        if (ada && grace && linus) {
          await member(ada, "series-ada", { status: "active", block: "days", arrived: at(11), until: at(-37), steps: 1, entered: at(12) });
          await shown(ada, "series-ada", at(12), at(11));
          await member(grace, "series-grace", { status: "left", reason: "Reached the goal.", steps: 1, entered: at(21 * 24), ended: at(20 * 24) });
          await shown(grace, "series-grace", at(21 * 24), at(20.5 * 24));
          await member(linus, "series-linus", { status: "control", reason: "In the control group.", steps: 0, entered: at(10 * 24), ended: at(10 * 24) });
        }
        await make("draft", "Win back quiet accounts", {
          entry: { on: "audience", event: null, segmentId: "all-users", rules: { match: "all", rules: [{ field: "last_seen", op: "more_than_days_ago", value: 30 }] } },
          leaveWhenNoMatch: true,
          repeatDays: null,
          goal: null,
          holdoutPercent: 0,
          start: "split",
          blocks: [
            { id: "split", name: "Two ways to say it", kind: "split", ways: [{ id: "a", name: "A", percent: 50, to: "news" }, { id: "b", name: "B", percent: 50, to: "ask" }] },
            banner("news", "What's new", "Here's what's new since you were last here.", "exit"),
            banner("ask", "Ask what's missing", "What would bring you back? Tell us.", "exit"),
            exit,
          ],
        });
        // O9b: two drafts that link workflows to it, so opening the demo sets nothing off: one starts a
        // conversation on the Reports page, one greets whoever joins "Pro users" and starts the series.
        if (options.exampleWorkflow && options.workflows !== false && options.outboundWorkflowsFlag !== false) {
          const once = { subscriptionTypeId: "product-tips", quietHours: true, repeatDays: null };
          const workflow = (key: string, name: string, trigger: Record<string, unknown>, steps: Record<string, unknown>[]) =>
            changeWorkflow(q, "demo", "local-owner", `local-seed-workflow-${key}`, { action: "create", name, definition: { trigger, when: { match: "all", items: [] }, paths: [{ id: "A", label: "Start", steps, next: { type: "end" } }] } });
          await workflow("reports", "Example: offer help on the Reports page", { type: "page_visit", options: { url: "/reports", open: { ...once, repeatDays: 30 } } }, [{ id: "seed-ask", type: "message", options: { text: "Looking for a report? Tell me what you need, and I'll point you to it." } }]);
          await workflow("pro", "Example: welcome new Pro users", { type: "segment_entered", options: { segmentId: "pro-users", open: once } }, [
            { id: "seed-hi", type: "message", options: { text: "Welcome to Pro! Reply here whenever you need us." } },
            { id: "seed-series", type: "series_start", options: { seriesId: id } },
          ]);
        }
      }
      // O7b: a checklist for signed-in users: a task done by its event, one with an article, one with a page.
      if (options.exampleChecklists && options.outboundChecklistFlag !== false) {
        const checklist = (content: Record<string, unknown>, segmentId: string) => ({
          ...def,
          type: "checklist",
          content: { text: "", title: "", tasks: [], thanks: "All done. Nice work!", dismissible: true, ...content },
          audience: { segmentId, rules: { match: "all", rules: [] }, sendTime: [] },
          delivery: { mode: "ongoing" },
          reentry: { mode: "once" },
          cap: null,
          quietHours: false,
          goal: null,
          holdoutPercent: 0,
        });
        const live = checklist(
          {
            title: "Get started with Acme",
            text: "Three quick steps to get the most out of your account.",
            tasks: [
              { id: "export", title: "Export your first report", text: "Open Reports and choose Export.", event: "exported report", action: { kind: "link", label: "Open Reports", url: "/reports" } },
              { id: "read", title: "Learn how to reach us", text: "", event: null, action: { kind: "article", label: "Read the guide", articleId: "00000000-0000-4000-8000-00000000a001" } },
              { id: "alerts", title: "Turn on reply notifications", text: "So you never miss an answer, even on another tab.", event: null, action: { kind: "link", label: "How alerts work", url: "https://acme.example/alerts" } },
            ],
          },
          "all-users",
        );
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','checklist-start','checklist','Checklist: get started','live',$1,1,'owner','owner')", [JSON.stringify(live)]);
        await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','checklist-start',1,$1,'owner')", [JSON.stringify(live)]);
        const draft = checklist({ title: "Make the most of Pro", tasks: [{ id: "invite", title: "Invite your team", text: "", event: null, action: { kind: "link", label: "Invite people", url: "/team" } }] }, "pro-users");
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','checklist-pro','checklist','Checklist: Pro features','draft',$1,'owner','owner')", [JSON.stringify(draft)]);
      }
      // O6b: an NPS survey for signed-in users, with a branch, and one after a conversation closes.
      if (options.exampleSurveys && options.outboundSurveyFlag !== false) {
        const surveys = [
          {
            id: "survey-nps",
            title: "Survey: would you recommend us?",
            definition: {
              ...def,
              type: "survey",
              content: {
                text: "",
                senderId: "owner",
                title: "How are we doing?",
                thanks: "Thanks for telling us. We read every answer.",
                questions: [
                  { id: "recommend", kind: "nps", text: "How likely are you to recommend us to a friend?", required: true, low: "Not likely", high: "Very likely", rules: [{ when: "at_least", value: 9, goTo: "love" }] },
                  {
                    id: "why",
                    kind: "choice",
                    text: "What should we improve?",
                    required: true,
                    multiple: true,
                    options: [
                      { id: "speed", label: "Speed" },
                      { id: "price", label: "Price" },
                      { id: "support", label: "Support" },
                    ],
                    rules: [{ when: "is", value: "support", goTo: "end" }],
                  },
                  { id: "love", kind: "text", text: "What do you like most?", required: false, rules: [] },
                ],
              },
              audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [{ field: "page_url", op: "contains", value: "survey" }] },
              delivery: { mode: "ongoing" },
              reentry: { mode: "once" },
              quietHours: false,
              goal: null,
            },
          },
          {
            id: "survey-csat",
            title: "Survey: after a conversation closes",
            definition: {
              ...def,
              type: "survey",
              content: {
                text: "",
                senderId: "owner",
                title: "How did we do?",
                thanks: "Thanks. That helps us get better.",
                questions: [
                  { id: "rate", kind: "rating", text: "How was the help you got?", required: true, low: "Very poor", high: "Excellent", rules: [{ when: "at_least", value: 4, goTo: "end" }] },
                  { id: "better", kind: "text", text: "What could we have done better?", required: false, rules: [] },
                ],
              },
              audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
              delivery: { mode: "close" },
              reentry: { mode: "every" },
              quietHours: false,
              goal: null,
            },
          },
        ];
        for (const s of surveys) {
          await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo',$1,'survey',$2,'live',$3,1,'owner','owner')", [s.id, s.title, JSON.stringify(s.definition)]);
          await q.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo',$1,1,$2,'owner')", [s.id, JSON.stringify(s.definition)]);
        }
        // O6c: a draft of the same by email, for conversations that are by email. It can go live once
        // the brand's domain is proven, as the email campaign below.
        if (options.outboundEmailFlag !== false && options.outboundSurveyEmailFlag !== false) {
          const byEmail = {
            ...surveys[1].definition,
            content: {
              ...surveys[1].definition.content,
              channel: "email",
              subject: "How did we do?",
              preheader: "One quick question about the help you got",
              brandId: "default",
              template: "default",
              doc: { type: "doc", content: [paragraph({ type: "text", text: "Hi " }, { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } }, { type: "text", text: ", thanks for getting in touch." })] },
            },
            subscriptionTypeId: "product-updates",
          };
          await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','survey-csat-email','survey','Survey by email: after a conversation closes','draft',$1,'owner','owner')", [JSON.stringify(byEmail)]);
        }
      }
      // O4a: an email campaign draft to pro users, and the demo brand's postal address for its
      // footer. It can go live once the brand's domain is proven (the example email seed does that).
      if (options.outboundEmailFlag === false) return;
      const email = {
        ...def,
        type: "email",
        content: {
          text: "",
          senderId: "owner",
          subject: "What's new in Pro this month",
          preheader: "Shared reports, and a faster inbox",
          brandId: "default",
          template: "default",
          doc: {
            type: "doc",
            content: [
              paragraph({ type: "text", text: "Hi " }, { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } }, { type: "text", text: "," }),
              paragraph({ type: "text", text: "Reports can now be shared with anyone at " }, { type: "variable", attrs: { name: "company.name", fallback: "your company" } }, { type: "text", text: ", and the inbox loads twice as fast." }),
              paragraph({ type: "text", text: "Read what's new", marks: [{ type: "link", attrs: { href: "https://acme.example/whats-new" } }] }),
            ],
          },
        },
        subscriptionTypeId: "product-updates",
        delivery: { mode: "once" },
        goal: null,
      };
      await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','pro-news','email','Pro news','draft',$1,'owner','owner')", [JSON.stringify(email)]);
      // O4d: and one to leads (Linus), whose link opens the demo site: write in the messenger there,
      // and the inbox says whose email the visitor came from.
      if (options.exampleRecognise) {
        const toLeads = {
          ...email,
          audience: { ...email.audience, segmentId: null, rules: { match: "all", rules: [{ field: "role", op: "is", value: "lead" }] } },
          content: {
            ...email.content,
            subject: "Your trial, and what to try first",
            preheader: "Three reports worth a look",
            doc: {
              type: "doc",
              content: [
                paragraph({ type: "text", text: "Hi " }, { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } }, { type: "text", text: "," }),
                paragraph({ type: "text", text: "The Reports page is the best place to start. " }, { type: "text", text: "Open Reports", marks: [{ type: "link", attrs: { href: hostOrigin + "/reports" } }] }),
              ],
            },
          },
        };
        await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','trial-tips','email','Trial tips','draft',$1,'owner','owner')", [JSON.stringify(toLeads)]);
      }
      await q.query("INSERT INTO outbound_email_brands(workspace_id,brand_id,postal_address,default_template,updated_by) VALUES('demo','default','1 Demo Street, London','personal','owner') ON CONFLICT DO NOTHING");
    });
  handlers["whatsapp.receive"] = (job) => receiveWhatsAppJob(db.connect, whatsappEnv, job);
  handlers["whatsapp.check"] = (job) => checkWhatsAppNumberJob(db.connect, whatsappEnv, job);
  handlers["whatsapp.template"] = (job) => submitTemplateJob(db.connect, whatsappEnv, job);
  handlers["whatsapp.sync"] = (job) => syncTemplatesJob(db.connect, whatsappEnv, job);
  // Development seed (phase 12 E5): the demo brand's number, connected with the stand-in's
  // credentials, and an approved template to send once the 24-hour window has closed.
  if (options.exampleWhatsApp && options.whatsappFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM whatsapp_numbers WHERE workspace_id='demo'")).rows.length) return;
      const id = "demo-whatsapp";
      await q.query(
        `INSERT INTO whatsapp_numbers(workspace_id,id,brand_id,phone_number_id,waba_id,display_number,verified_name,quality,status,token_sealed,token_hint,app_secret_sealed,verify_token,created_by,checked_at)
         VALUES('demo',$1,'default',$2,$3,'+44 7700 900123','Relay Demo','GREEN','connected',$4,$5,$6,'local-verify-token','owner',now())`,
        [
          id,
          LOCAL_WHATSAPP.phoneNumberId,
          LOCAL_WHATSAPP.wabaId,
          await seal(keys.connector, "demo", `whatsapp:${id}`, "token", LOCAL_WHATSAPP.token),
          LOCAL_WHATSAPP.token.slice(-4),
          await seal(keys.connector, "demo", `whatsapp:${id}`, "app_secret", LOCAL_WHATSAPP.appSecret),
        ],
      );
      await q.query(
        `INSERT INTO whatsapp_templates(workspace_id,id,number_id,name,language,category,body,examples,params,status,provider_id,created_by)
         VALUES('demo','demo-template',$1,'order_update','en','utility','Hi {{1}}, your order {{2}} has shipped. Reply here if you need anything.','["Ada","#4411"]',2,'approved','tpl-demo','owner')`,
        [id],
      );
    });
  // Development seed (phase 13 O4c): a text draft to pro users ("Offers by SMS", opt-in) and a
  // WhatsApp draft with the demo's approved template. Ada has a UK mobile, agreed to offers by text
  // and opted in to WhatsApp, so either can reach her once it's live.
  if (options.exampleOutbound && options.examplePeople && options.outboundFlag !== false && options.segmentsFlag !== false && options.outboundBroadcastFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      if ((await q.query("SELECT 1 FROM outbound_messages WHERE workspace_id='demo' AND id='pro-offer-text'")).rows.length) return;
      if (!(await q.query("SELECT 1 FROM subscription_types WHERE workspace_id='demo' AND id='offers-sms'")).rows.length) return;
      await q.query(
        "INSERT INTO subscription_types(workspace_id,id,name,description,consent,channel,created_by) VALUES('demo','updates-whatsapp','Updates on WhatsApp','Orders and account news','opt_out','whatsapp','owner') ON CONFLICT DO NOTHING",
      );
      const ada = (await q.query<{ contact_id: string }>("SELECT contact_id FROM contact_emails WHERE workspace_id='demo' AND lower(email)='ada@example.com' LIMIT 1")).rows[0]?.contact_id;
      if (ada) {
        await q.query("INSERT INTO contact_phones(workspace_id,contact_id,phone,verified) VALUES('demo',$1,'+447700900456',true) ON CONFLICT DO NOTHING", [ada]);
        await q.query("INSERT INTO contact_subscriptions(workspace_id,contact_id,subscription_type_id,state) VALUES('demo',$1,'offers-sms','opted_in') ON CONFLICT DO NOTHING", [ada]);
        await q.query("INSERT INTO whatsapp_opt_ins(workspace_id,id,phone,source,created_by) VALUES('demo',$1,'+447700900456','recorded','owner') ON CONFLICT DO NOTHING", [crypto.randomUUID()]);
      }
      const base = {
        subscriptionTypeId: "offers-sms",
        audience: { segmentId: "pro-users", rules: { match: "all", rules: [] }, sendTime: [] },
        delivery: { mode: "once" },
        reentry: { mode: "once" },
        cap: null,
        quietHours: false,
        goal: null,
        holdoutPercent: 0,
        startAt: null,
        stopAt: null,
      };
      const text = {
        ...base,
        type: "sms",
        content: {
          text: "",
          senderId: "owner",
          brandId: "default",
          doc: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Hi " },
                  { type: "variable", attrs: { name: "contact.first_name", fallback: "there" } },
                  { type: "text", text: ", Pro add-ons are 20% off this week with code PRO20." },
                ],
              },
            ],
          },
        },
      };
      await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','pro-offer-text','sms','Pro offer by text','draft',$1,'owner','owner')", [JSON.stringify(text)]);
      const whatsapp = {
        ...base,
        type: "whatsapp",
        subscriptionTypeId: "updates-whatsapp",
        content: { text: "", senderId: "owner", templateId: "demo-template", params: [{ variable: "contact.first_name", text: "there" }, { variable: null, text: "#4411" }] },
      };
      await q.query("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','order-whatsapp','whatsapp','Order update on WhatsApp','draft',$1,'owner','owner')", [JSON.stringify(whatsapp)]);
    });
  handlers["email.domain.check"] = (job) => checkDomainJob(db.connect, emailOut, job);
  handlers["email.alert"] = (job) => sendAlert(db.connect, emailOut, job);
  // Phase 16 C4a: an SSO domain's TXT record, through the local DNS stand-in (`/dev/dns`).
  handlers["sso.domain.check"] = (job) => checkSsoDomainJob(db.connect, { dns: email.dns }, job);
  // Phase 12 E2: emails received at inbound addresses, read into their conversations.
  handlers["email.receive"] = (job) => receiveEmailJob(db.connect, emailEnv, job);
  // Development seed (phase 12 E2): a Gmail reply with its quote, and one with attachments, sent to
  // the demo's inbound address once (their Message-IDs are checked first).
  if (options.exampleEmail && options.emailFlag !== false && options.channelsFlag !== false)
    for (const file of ["01-gmail-reply.eml", "47-attachments.eml"]) {
      const raw = new Uint8Array(await readFile(new URL(`../tests/fixtures/email/${file}`, import.meta.url)));
      const seen = await tenant(db.connect, "demo", async (q) =>
        (await q.query("SELECT 1 FROM email_inbound WHERE workspace_id='demo' AND envelope_from=$1", ["seed:" + file])).rows.length,
      );
      if (!seen) await acceptEmail(db.connect, emailEnv, { raw, to: `demo+support@${LOCAL_EMAIL_DOMAIN}`, from: "seed:" + file });
    }
  // Development seed (phase 12 E3): the demo brand's support address is help@acme.example, and
  // its records are in the stand-in DNS (kept in memory, so published at every start), so replies
  // go from it once the first check runs.
  if (options.exampleEmail && options.emailFlag !== false && options.channelsFlag !== false)
    await tenant(db.connect, "demo", async (q) => {
      await q.query("UPDATE email_settings SET support_address='help@acme.example' WHERE workspace_id='demo' AND brand_id='default' AND support_address IS NULL");
      const support = (await q.query<{ support_address: string | null }>("SELECT support_address FROM email_settings WHERE workspace_id='demo' AND brand_id='default'")).rows[0]
        ?.support_address;
      const domain = await ensureDomain(q, "demo", support ?? null);
      if (domain !== "acme.example") return;
      const d = (await q.query<{ ownership_token: string; status: string }>("SELECT ownership_token,status FROM email_domains WHERE workspace_id='demo' AND domain=$1", [domain])).rows[0];
      email.publishAll(domainRecords(domain, d.ownership_token, (await email.sender.identity(domain)).dkimTokens, LOCAL_SES_REGION));
      if (d.status !== "verified") await queueDomainCheck(q, "demo", domain);
    });
  const lastSyncCheck = new Map<string, number>();
  const lastPurge = new Map<string, number>();
  let maintenance: Promise<void> | undefined,
    stopped = false,
    held = false;
  let lastPrune = 0;
  /**
   * The database runs inside this process, so while the upkeep queries, no page is served. An idle
   * pass asks one question (`look`) instead of running every sweep: has anything been written since
   * the last sweeps, or come due? The sweeps themselves are the server's, unchanged. (Don't let
   * requests in between a pass's transactions: a page would then show a job's result before the
   * sweeps that follow from it, which specs don't expect, and the sweeps would finish later.)
   */
  /** Every transaction that writes takes the next number, however it was made (a trigger, a test's own SQL). */
  const WRITES = "pg_snapshot_xmax(pg_current_snapshot())::text::float8";
  /** Upkeep's own writes that give no sweep anything to do; counted, so they don't start another. */
  let quietWrites = 0;
  const quiet: Connect = async () => {
    const c = await db.connect();
    const writes = async () => (await c.query<{ n: number }>(`SELECT ${WRITES} AS n`)).rows[0].n;
    const before = await writes();
    return {
      query: c.query,
      close: async () => {
        try {
          quietWrites += (await writes()) - before;
        } finally {
          await c.close();
        }
      },
    };
  };
  const quietHandlers: Record<string, JobHandler> = {
    "analytics.project": (job) => projectJob(quiet, { connect: analyticsDb.connect }, job),
  };
  /**
   * What an idle pass asks, of all the workspaces at once (so as the database's owner, naming them):
   * writes so far, whether a job can run, and whether a time some sweep waits for has passed. A new
   * sweep that waits for a time seconds away adds it here; otherwise it runs within `SWEEP_EVERY_MS`.
   */
  const look = async (workspaces: string[]) => {
    const c = await db.connect();
    try {
      await c.query("RESET ROLE");
      const r = (
        await c.query<{ writes: number; jobs: boolean; due: boolean }>(
          `SELECT ${WRITES} AS writes,
             EXISTS(SELECT 1 FROM jobs WHERE workspace_id=ANY($1::text[]) AND state IN ('queued','running') AND (lease_until IS NULL OR lease_until<now()) AND (not_before IS NULL OR not_before<=now())) AS jobs,
             (EXISTS(SELECT 1 FROM conversations WHERE workspace_id=ANY($1::text[]) AND status='snoozed' AND snooze_until<=now())
              OR EXISTS(SELECT 1 FROM conversations WHERE workspace_id=ANY($1::text[]) AND sla_next_due_at<=now())
              OR EXISTS(SELECT 1 FROM workflow_runs WHERE workspace_id=ANY($1::text[]) AND status='waiting' AND wait_until<=now())
              OR EXISTS(SELECT 1 FROM channel_deliveries WHERE workspace_id=ANY($1::text[]) AND status='queued' AND not_before<=now())
              OR EXISTS(SELECT 1 FROM webhook_deliveries WHERE workspace_id=ANY($1::text[]) AND status='pending' AND next_attempt_at<=now())
              OR EXISTS(SELECT 1 FROM outbound_series_members m JOIN outbound_series s ON s.workspace_id=m.workspace_id AND s.id=m.series_id AND s.state='live' WHERE m.workspace_id=ANY($1::text[]) AND m.status='active' AND m.due_at<=now())
              OR EXISTS(SELECT 1 FROM outbound_entries WHERE workspace_id=ANY($1::text[]) AND status='pending' AND due_at<=now())) AS due`,
          [workspaces],
        )
      ).rows[0];
      return { ...r, writes: r.writes - quietWrites };
    } finally {
      await c.close();
    }
  };
  /** With nothing written or due, the sweeps still run this often, and as each minute starts. */
  const SWEEP_EVERY_MS = Math.min(10_000, options.ops?.everyMs ?? 10_000);
  let swept = ["demo", "other"],
    sweptWrites = -1,
    sweptAt = 0,
    prunedAt = 0,
    again = false;
  /** Changes and job statuses not yet sent to open pages (marking them sent is a quiet write). */
  const drain = async (w: string) => {
    await drainConversationOutbox(quiet, w, (ids) =>
      publishBatch(w, ids),
    );
    await drainJobStatusOutbox(quiet, w, (id) =>
      Promise.all(
        [...clients]
          .filter((c) => c.session?.workspace === w)
          .map((c) => c.jobChanged(id)),
      ).then(() => {}),
    );
  };
  const maintain = () => {
    if (maintenance || stopped || held) return;
    maintenance = (async () => {
      let seen = await look([...swept, OPS_TENANT, SIGNUPS]);
      // Phase 17 S2: waiting jobs lane by lane (interactive, background, bulk), workspaces in turn
      // within each; a bulk job gives way in `runJob` while interactive work waits in its workspace.
      const waiting: Waiting[] = [];
      const changed = seen.writes !== sweptWrites;
      if (changed) {
        // Phase 17 L1a: workspaces made since the relay started (the operator command, tests) too.
        swept = [...new Set(["demo", "other", ...(await addressedSince(db.connect, new Date(0)))])];
        for (const w of swept) await scheduleInboxProjection(db.connect, w);
      }
      if (changed || seen.jobs)
        // With the operations tenant's alert emails (phase 17 O2) and sign-up's verification emails (L1b).
        for (const w of [...swept, OPS_TENANT, SIGNUPS]) waiting.push(...(await waitingJobs(db.connect, w)));
      for (const job of turnOrder(waiting)) {
        const w = job.workspace;
        // Reporting's store is fed from what is here, and changes none of it.
        const feeds = job.kind === "analytics.project";
        await runJob(feeds ? quiet : db.connect, w, job.id, feeds ? quietHandlers : handlers);
        // Indexing knowledge and feeding reporting's store change nothing a teammate's inbox
        // shows: no workspace refresh.
        if (
          job.kind !== "knowledge.index" &&
          job.kind !== "knowledge.duplicates" &&
          job.kind !== "analytics.project"
        )
          await publishBatch(w, [""]);
      }
      if (waiting.length) seen = await look([...swept, OPS_TENANT, SIGNUPS]);
      const now = Date.now();
      if (seen.writes === sweptWrites && !seen.due && now - sweptAt < SWEEP_EVERY_MS && Math.floor(now / 60_000) === Math.floor(sweptAt / 60_000)) {
        if (waiting.length) for (const w of swept) await drain(w);
        return;
      }
      sweptWrites = seen.writes;
      sweptAt = now;
      // Rows long past their keep: nothing waits for these, so not after every write.
      const prune = now - prunedAt >= SWEEP_EVERY_MS;
      if (prune) prunedAt = now;
      // Phase 17 L1b: sign-up requests past their two days.
      if (signupOn && Date.now() - lastPrune > 3_600_000) {
        lastPrune = Date.now();
        await pruneSignups(db.connect);
      }
      for (const w of swept) {
        const timers = await tenant(
          db.connect,
          w,
          async (sql) =>
            (
              await sql.query<{ id: string; snooze_version: string }>(
                "SELECT id,snooze_version FROM conversations WHERE workspace_id=$1 AND status='snoozed' AND snooze_until<=now() ORDER BY snooze_until,id LIMIT 100",
                [w],
              )
            ).rows,
        );
        for (const timer of timers)
          await tenant(db.connect, w, (sql) =>
            wakeConversation(sql, w, timer.id, timer.snooze_version),
          );
        // SLA due times that have passed: record breaches and push them live.
        const breached = await checkDueSlas(db.connect, w);
        if (breached.length) await publishBatch(w, breached);
        // Queues left waiting (a missed trigger): route what now fits.
        const routed = await drainAll(db.connect, w);
        if (routed.length)
          await publishBatch(
            w,
            routed.map((r) => r.conversationId),
          );
        // Published knowledge waiting for the AI index (phase 07, C2a).
        await scheduleIndex(db.connect, w);
        // AI answers the customer didn't come back to: resolved (phase 08 A3).
        await resolveQuiet(db.connect, w);
        // Answers for Zoe's review queue: pushbacks, and yesterday's sample once (phase 08 C2a).
        await sampleForReview(db.connect, w);
        // Zoe's monitors, once an hour (phase 08 C2b).
        await checkMonitors(db.connect, w);
        // Approvals for writes expire after 24 hours (phase 09 D3).
        await expireApprovals(db.connect, w);
        // Workflow runs whose wait is over (phase 11).
        await resumeDueWorkflows(db.connect, w);
        // Time triggers (phase 11 W4), checked once a minute.
        await checkTimedWorkflows(db.connect, w);
        // Outbound (phase 13 O2): one-offs that started, and recurring messages' occurrences.
        await outboundSweep(db.connect, w);
        // Reporting (phase 14 R1): the store kept current.
        await scheduleProjection(quiet, w);
        // Webhooks (phase 15 D3): events to deliver, and deliveries whose retry is due.
        await scheduleWebhooks(db.connect, w);
        // The audit log (phase 16 C1): events past the workspace's retention.
        if (prune) await pruneAudit(db.connect, w);
        // The outbox (phase 17 S3b): rows published more than a week ago.
        if (prune) await pruneOutbox(db.connect, w);
        // Operations (phase 17 O2): this workspace's last minutes from its records.
        await rollupWorkspace(db.connect, w, { everyMs: options.ops?.everyMs ?? 60_000 });
        // Data requests (phase 16 C5a): exports past their seven days.
        await expireDataExports(db.connect, w, env.attachments);
        // Retention (phase 16 C6a): a run at most hourly where a policy is set.
        await scheduleRetention(db.connect, w);
        // Usage alerts (phase 16 C9c): thresholds of a limit or the spend cap crossed this period.
        await checkUsageAlerts(db.connect, w);
        // Plans (phase 16 C10b): a trial that has run its course, a downgrade whose time has come.
        // (Reading the plan locks its row, which counts as a write: only a change is one.)
        if ((await applyPlanChanges(quiet, w))?.length) sweptWrites = -1;
        // Invoices (phase 16 C10a): this period's invoice issued at its start, and charged.
        await issueDueInvoices(db.connect, w, env.billing ?? {});
        // Dunning (phase 16 C10c): a declined invoice tried again on day 1, 3 and 7.
        await runDunning(db.connect, w);
        // Email out (phase 12 E3): rate-limited deliveries whose minute came, away emails,
        // and sending domains due a check.
        await releaseDeferred(db.connect, w);
        await checkAwayEmails(db.connect, w);
        await scheduleDomainChecks(db.connect, w);
        // Websites due a sync (phase 07, C1b), checked once a minute.
        if (Date.now() - (lastSyncCheck.get(w) ?? 0) > 60_000) {
          lastSyncCheck.set(w, Date.now());
          await scheduleDueSyncs(db.connect, w);
        }
        // Draft retention, at most once a day per workspace (the Worker runs it at 03:00 UTC).
        if (Date.now() - (lastPurge.get(w) ?? 0) > 86_400_000) {
          lastPurge.set(w, Date.now());
          await purgeDrafts(db.connect, w);
          await purgeHelpSearches(db.connect, w);
          // What was sent to model providers is kept 90 days (phase 08, B2b).
          await purgeModelCalls(db.connect, w);
          await purgeInlineImages(db.connect, env.attachments, w);
          // The nightly near-duplicate check (phase 07, C2b).
          await scheduleDuplicateCheck(db.connect, w);
        }
        await drain(w);
      }
      // Operations (phase 17 O2): the once-a-minute check; its alert emails run with the next jobs.
      // Phase 17 L3a: then the status page's snapshot.
      if ((await checkOperations(db.connect, env.ops, { everyMs: options.ops?.everyMs ?? 60_000 })).checked) await afterCheck(db.connect, env.ops);
    })()
      .catch(() => {
        sweptWrites = -1;
        console.error("Local recovery failed; persisted work will retry.");
      })
      .finally(() => {
        maintenance = undefined;
        if (again) {
          again = false;
          maintain();
        }
      });
  };
  const maintenanceTimer = setInterval(maintain, 1000);
  maintenanceTimer.unref();
  /**
   * Holds the upkeep above until the returned function is called, for a test that times page loads:
   * after a write its sweeps share this process (the database runs inside it) with whatever page is
   * loading. Hosted Relay has no such pause.
   */
  const holdUpkeep = async () => {
    held = true;
    await maintenance;
    return () => {
      held = false;
    };
  };
  env.dispatchJobs = async () => {
    // A pass under way may be past its jobs: another follows it, rather than waiting for the timer.
    if (maintenance) again = true;
    else maintain();
  };
  async function agent(
    body?: unknown,
    workspace = "demo",
    search = "",
    route?: string,
  ) {
    const method = body ? "POST" : "GET",
      path = route ?? (body ? "/v1/agent/command" : "/v1/agent/inbox"),
      key = crypto.randomUUID();
    const token = await new SignJWT({
      workspace,
      principal: "local-owner",
      method,
      path,
      query: search,
      ...(body ? { digest: await digest(body), key } : {}),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("relay-sites")
      .setAudience("relay-agent")
      .setIssuedAt()
      .setExpirationTime("30s")
      .sign(new TextEncoder().encode(env.bridgeSecret));
    return handleApi(
      new Request(apiOrigin + path + search, {
        method,
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );
  }
  const staticResponse = async (req: Request) => {
    const path = decodeURIComponent(new URL(req.url).pathname),
      file = resolve("public", "." + path);
    if (!file.startsWith(resolve("public") + "/"))
      return new Response("Not found", { status: 404 });
    try {
      return new Response(await readFile(file), {
        headers: {
          "content-type":
            (
              {
                ".html": "text/html",
                ".js": "text/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".woff2": "font/woff2",
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".ico": "image/x-icon",
                ".txt": "text/plain; charset=utf-8",
              } as Record<string, string>
            )[extname(file)] ?? "application/octet-stream",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  };
  // Requests still being handled. Closing waits for them before the database closes, so one
  // that arrives during shutdown never reaches a closed database (the one-off "Relay API failed"
  // in the browser suite, from scripts/local-db.ts at teardown).
  const requests = new Set<Promise<void>>();
  const tracked =
    (handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>) =>
    (req: IncomingMessage, res: ServerResponse) => {
      if (stopped) {
        res.writeHead(503);
        res.end();
        return;
      }
      const task: Promise<void> = handle(req, res).finally(() =>
        requests.delete(task),
      );
      requests.add(task);
    };
  const serve = (origin: string, handler: (r: Request) => Promise<Response>) =>
    createServer(
      tracked(async (req: IncomingMessage, res: ServerResponse) => {
        try {
          // Raw bytes: uploads to local storage are binary and up to 20 MB. Agent routes use the
          // same per-route limits as the server (knowledge saves up to 1 MB, bulk 256 KB);
          // everything else 24 KB.
          const agentRoute = req.url?.match(
            /^\/(?:api\/agent|v1\/agent)\/([^?]*)/,
          );
          const limit = req.url?.startsWith(LOCAL_STORAGE_PATH)
            ? LOCAL_UPLOAD_LIMIT
            : req.url === "/dev/email"
              ? 25 * 1024 * 1024 + 4096
            // Phase 16 C4b: a SAML response posted by the identity provider.
            : req.url === "/auth/saml/acs"
              ? 320_000
            : agentRoute
              ? Math.max(24000, bodyLimit(agentRoute[1]) + 4096)
              : 24000;
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += (chunk as Buffer).length;
            if (size > limit) {
              res.writeHead(413);
              res.end();
              return;
            }
            chunks.push(chunk as Buffer);
          }
          const body = Buffer.concat(chunks);
          // Phase 16 C3b: the caller's address as Cloudflare sets it, from the socket, so a
          // caller can't choose it (the IP allowlists and sessions read it).
          const given = { ...req.headers };
          delete given["x-real-ip"];
          // Phase 17 L1a: a workspace's own address keeps its host, so the bridge can name it.
          const asked = req.headers.host?.toLowerCase();
          const base = origin === hostOrigin && (asked?.endsWith("." + appDomain) || asked === appDomain) ? "http://" + asked : origin;
          const request = new Request(base + req.url, {
            method: req.method,
            headers: { ...given, "cf-connecting-ip": req.socket.remoteAddress ?? "" } as unknown as HeadersInit,
            ...(body.length ? { body } : {}),
          });
          // Phase 17 L4a: secured as the hosted Workers secure every response.
          const r = secureResponse(
            (await localFiles.handle(request)) ?? (await handler(request)),
            new URL(request.url).pathname,
          );
          // Each Set-Cookie kept apart (signing in with two-factor sets one cookie and clears another).
          const cookies = r.headers.getSetCookie();
          res.writeHead(r.status, { ...Object.fromEntries(r.headers), ...(cookies.length ? { "set-cookie": cookies } : {}) });
          res.end(Buffer.from(await r.arrayBuffer()));
        } catch {
          res.writeHead(500);
          res.end("Local fixture failed");
        }
      }),
    );
  const api = serve(apiOrigin, async (req) => {
    // Phase 12 E2: a raw email posted here arrives as if by Email Routing (loopback only):
    // `X-Envelope-To` is the inbound address, `X-Envelope-From` the sender.
    if (new URL(req.url).pathname === "/dev/email" && req.method === "POST") {
      const result = await acceptEmail(db.connect, emailEnv, {
        raw: new Uint8Array(await req.arrayBuffer()),
        to: req.headers.get("x-envelope-to") ?? "",
        from: req.headers.get("x-envelope-from") ?? "",
      });
      if (result.accepted) void publish(String(req.headers.get("x-envelope-to")).split("+")[0], "");
      return Response.json(result, { status: result.accepted ? 202 : 550 });
    }
    // Phase 12 E5: a customer's WhatsApp message to the demo's number, as Meta would post it:
    // {from: "447700900456", name, text}.
    if (new URL(req.url).pathname === "/dev/whatsapp" && req.method === "POST") {
      const r = (await req.json()) as { from?: string; name?: string; text?: string };
      if (!/^\d{8,15}$/.test(String(r.from ?? "")) || typeof r.text !== "string") return Response.json({ error: "from (digits) and text" }, { status: 400 });
      const call = await whatsapp.signed(whatsapp.message({ from: r.from!, name: r.name, message: { type: "text", text: { body: r.text } } }));
      const result = await receiveWhatsAppWebhook(db.connect, keys.connector, "demo", call.body, call.signature);
      if (result.status === 200) void publish("demo", "");
      return Response.json(result.body, { status: result.status });
    }
    // Phase 12 E8: a person's Slack message in the demo's community, signed as Slack signs it:
    // {channel: "C0…", user: "U0…", name, text, thread_ts?}.
    if (new URL(req.url).pathname === "/dev/slack" && req.method === "POST") {
      const r = (await req.json()) as { channel?: string; user?: string; name?: string; text?: string; thread_ts?: string };
      if (!/^[CDG][A-Z0-9]{2,20}$/.test(String(r.channel)) || !/^[UW][A-Z0-9]{2,20}$/.test(String(r.user)) || typeof r.text !== "string")
        return Response.json({ error: "channel (C…), user (U…) and text" }, { status: 400 });
      if (r.name) community.people.set(r.user!, r.name);
      const call = await community.slackSigned(community.slackMessage({ channel: r.channel!, user: r.user!, text: r.text, thread_ts: r.thread_ts }));
      const result = await receiveSlackWebhook(db.connect, keys.connector, "demo", call.body, call.timestamp, call.signature);
      if (result.status === 200) void publish("demo", "");
      return Response.json(result.body, { status: result.status });
    }
    // Phase 12 E8: a Discord message in the demo's server, as the gateway would hand it over:
    // {channel: "<id>", author: "<id>", username, content, replyTo?}.
    if (new URL(req.url).pathname === "/dev/discord" && req.method === "POST") {
      const r = (await req.json()) as { channel?: string; author?: string; username?: string; content?: string; replyTo?: string };
      if (!/^\d{15,25}$/.test(String(r.channel)) || !/^\d{15,25}$/.test(String(r.author)) || typeof r.content !== "string")
        return Response.json({ error: "channel and author (ids) and content" }, { status: 400 });
      const result = await ingestDiscordMessage(db.connect, "demo", "demo-discord", community.discordMessage({ channel: r.channel!, author: r.author!, username: r.username, content: r.content, replyTo: r.replyTo }));
      if (result.kept) void publish("demo", "");
      return Response.json(result, { status: result.kept ? 202 : 200 });
    }
    // Phase 12 E7: a person's message to the demo's Page or Instagram account, as Meta would post it:
    // {platform: "facebook" | "instagram", from: "<their id>", name, text}.
    if (new URL(req.url).pathname === "/dev/meta" && req.method === "POST") {
      const r = (await req.json()) as { platform?: string; from?: string; name?: string; text?: string };
      if (!["facebook", "instagram"].includes(String(r.platform)) || !/^\d{5,30}$/.test(String(r.from ?? "")) || typeof r.text !== "string")
        return Response.json({ error: "platform, from (digits) and text" }, { status: 400 });
      if (r.name) meta.people.set(r.from!, r.name);
      const call = await meta.signed(meta.message(r.platform as "facebook", r.from!, { text: r.text }));
      const result = await receiveMetaWebhook(db.connect, keys.connector, "demo", call.body, call.signature);
      if (result.status === 200) void publish("demo", "");
      return Response.json(result.body, { status: result.status });
    }
    // Phase 12 E6: a customer's text to the demo's UK number, as Twilio would post it:
    // {from: "+447700900456", text}.
    if (new URL(req.url).pathname === "/dev/sms" && req.method === "POST") {
      const r = (await req.json()) as { from?: string; text?: string };
      if (!/^\+\d{8,15}$/.test(String(r.from ?? "")) || typeof r.text !== "string") return Response.json({ error: "from (+digits) and text" }, { status: 400 });
      const url = `${apiOrigin}/v1/hooks/sms/demo/message`;
      const call = await sms.signed(url, sms.text({ from: r.from!, to: LOCAL_TWILIO.numbers[0], body: r.text }));
      const result = await receiveSmsWebhook(db.connect, keys.connector, "demo", "message", url, new URLSearchParams(call.body), call.signature);
      if (result.status === 200) void publish("demo", "");
      return new Response(null, { status: result.status === 200 ? 202 : result.status });
    }
    // Phase 13 O1: an event for a demo user ({userId, name, metadata}), as your server would send
    // it (without the signing), and a person's preference page by their contact id.
    if (new URL(req.url).pathname === "/dev/event" && req.method === "POST") {
      const r = (await req.json()) as { userId?: string; name?: string; metadata?: unknown };
      if (typeof r.userId !== "string" || !r.userId) return Response.json({ error: "userId, name and metadata" }, { status: 400 });
      try {
        const result = await tenant(db.connect, "demo", async (q) => {
          const { contactId } = await getIdentity(q, "demo", "user", r.userId!);
          return recordEvent(q, "demo", contactId, checkEvent({ name: r.name, metadata: r.metadata }), "api", `dev:${crypto.randomUUID()}`);
        });
        return Response.json({ result });
      } catch (e) {
        return Response.json({ error: e instanceof Error ? e.message : "Not kept." }, { status: 400 });
      }
    }
    const devPreferences = /^\/dev\/preferences\/([A-Za-z0-9-]{1,100})$/.exec(new URL(req.url).pathname);
    if (devPreferences && req.method === "GET")
      return Response.redirect(`${apiOrigin}/v1/preferences/${await preferenceToken(keys.session, "demo", devPreferences[1])}`, 302);
    // Phase 12 E3: what the stand-in provider was given to send (newest first), read back.
    if (new URL(req.url).pathname === "/dev/outbox" && req.method === "GET")
      return Response.json({ sent: await Promise.all([...email.outbox].reverse().slice(0, 50).map((m) => email.read(m))) });
    // A DNS record, as a domain's owner would add it: {name, type, value}.
    if (new URL(req.url).pathname === "/dev/dns" && req.method === "POST") {
      const r = (await req.json()) as { name?: string; type?: string; value?: string };
      if (!r.name || !["TXT", "CNAME", "MX"].includes(String(r.type)) || typeof r.value !== "string") return Response.json({ error: "name, type and value" }, { status: 400 });
      email.publish(r.name, r.type as "TXT", r.value);
      return Response.json({ published: true });
    }
    const { value: response, timing } = await db.measure(() =>
      // The public API (phase 15 D1) and its reference go to the API too.
      /^\/(v1\/|rest(\/|$)|developers$|oauth\/(token|revoke)$|ops(\/|$))/.test(new URL(req.url).pathname)
        ? handleApi(req, env)
        : messengerAsset(
            req,
            db.connect,
            (r) =>
              portalAsset(r, db.connect, (x) =>
                helpSite(
                  x,
                  db.connect,
                  apiOrigin,
                  staticResponse,
                  env.notify,
                  env.attachments,
                ),
              ),
            [],
            // Phase 17 L3b: the agent app (here, or at a workspace address) frames Relay's own messenger.
            env.help ? { workspace: env.help.workspace, parent: (o) => helpParent(o, { appDomain, origins: [hostOrigin] }) } : undefined,
          ),
    );
    response.headers.append(
      "server-timing",
      `dbqueue;dur=${timing.queueMs.toFixed(3)}, dbtransaction;dur=${timing.transactionMs.toFixed(3)}, dbsql;dur=${timing.sqlMs.toFixed(3)}`,
    );
    return response;
  });
  const ws = new WebSocketServer({ server: api, path: "/realtime" });
  ws.on("connection", (socket, request) => {
    const w =
      new URL(request.url!, apiOrigin).searchParams.get("workspace") ?? "";
    const c = new RealtimeClient(
      {
        send: (data) => {
          if (socket.readyState === 1) socket.send(data);
        },
        close: (code, reason) => socket.close(code, reason),
      },
      env,
      // The same routing as the deployed Worker (server/realtime.ts).
      (sender, data) => fanOutSignal(clients, sender, data),
      w,
      // Phase 17 S3b: the same cap as the deployed hub.
      (session) => admitCustomer(clients, session, liveCustomerCap(options.liveCustomerCap ?? process.env.RELAY_LIVE_CUSTOMER_CAP)),
    );
    clients.add(c);
    sockets.set(socket, c);
    socket.on("message", (data) => void c.receive(data.toString()));
    socket.on("close", () => {
      c.leave();
      clients.delete(c);
      sockets.delete(socket);
    });
  });
  const host = serve(hostOrigin, async (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/agent/")) {
      let principal: string | undefined;
      // The development sign-in is the demo workspace's: never on another workspace's address.
      const elsewhere = url.host.endsWith("." + appDomain) && url.host !== "demo." + appDomain;
      const cookie = elsewhere ? undefined : req.headers
        .get("cookie")
        ?.split(";")
        .map((s) => s.trim())
        .find((s) => s.startsWith("relay_local_agent="))
        ?.slice("relay_local_agent=".length);
      if (cookie)
        try {
          principal = (
            await jwtVerify(cookie, new TextEncoder().encode(keys.bridge), {
              algorithms: ["HS256"],
              issuer: "relay-local-fixture",
              audience: "agent-browser",
            })
          ).payload.sub;
        } catch {
          /* Missing/expired local session must fail closed. */
        }
      return bridgeAgentRequest(
        req,
        principal,
        {
          RELAY_AGENT_INBOX_V1: options.agentInbox === false ? "false" : "true",
          RELAY_STORAGE_AUTHORITY: "postgres",
          RELAY_API_ORIGIN: apiOrigin,
          RELAY_WORKSPACE_ID: "demo",
          RELAY_BRIDGE_SECRET: keys.bridge,
          RELAY_APP_DOMAIN: appDomain,
        },
        (upstream) => handleApi(upstream, env),
        // Phase 16 C3a: a Relay session, when signed in with a password, comes first.
        sessionCookie(req),
      );
    }
    // Phase 16 C4a: single sign-on's start and the provider's return; C4b: SAML's ACS and metadata.
    if (["/auth/sso", "/auth/sso/callback", "/auth/saml/acs", "/auth/saml/metadata", "/auth/support", "/auth/support/callback"].includes(url.pathname))
      return bridgeSsoRequest(req, { RELAY_WORKSPACE_ID: "demo", RELAY_API_ORIGIN: apiOrigin, RELAY_BRIDGE_SECRET: keys.bridge, RELAY_APP_DOMAIN: appDomain }, (upstream) => handleApi(upstream, env));
    // Phase 16 C3a: Relay's own sign-in, sign-out and invitations.
    if (url.pathname.startsWith("/auth/"))
      return bridgeAuthRequest(
        req,
        { RELAY_WORKSPACE_ID: "demo", RELAY_API_ORIGIN: apiOrigin, RELAY_BRIDGE_SECRET: keys.bridge, RELAY_APP_DOMAIN: appDomain, RELAY_SIGNUP: signupOn ? "on" : undefined },
        (upstream) => handleApi(upstream, env),
      );
    // The sign-in and invitation pages: the agent app, with no development identity.
    // Phase 17 L1b: sign-up on Relay's own domain, and its link's page at the new workspace's address.
    const signupPage = signupOn && ((url.pathname === "/signup" && url.host === appDomain) || (url.pathname === "/welcome" && url.host.endsWith("." + appDomain)));
    if (url.pathname === "/signin" || url.pathname === "/invite" || url.pathname === "/link" || signupPage)
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay</title><link rel="stylesheet" href="/agent/entry.css"></head><body style="margin:0"><div id="agent-root"></div><script src="/agent/entry.js" defer></script></body></html>`,
        {
          headers: {
            "content-type": "text/html",
            "cache-control": "no-store",
            "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'`,
          },
        },
      );
    if (url.pathname === "/demo/agent" || url.pathname === "/demo/agent.js")
      return new Response("Use the authenticated agent inbox.", {
        status: 404,
      });
    if (url.pathname.startsWith("/agent/")) return staticResponse(req);
    // The help center's fonts, served from Relay's own files on every host that shows a page
    // (the public help center, and the editor's live preview framed by the agent app).
    if (url.pathname.startsWith("/help-fonts/")) return staticResponse(req);
    // The messenger's own page and files, for Settings' live preview (messenger settings M2).
    if (
      ["/messenger/frame.html", "/messenger/frame.js", "/messenger/frame.css", "/messenger/launcher.css"].includes(
        url.pathname,
      )
    )
      return staticResponse(req);
    // Phase 15 D4: an app's consent screen is the agent app at /oauth/authorize (same sign-in).
    if (url.pathname === "/agent" || url.pathname === "/oauth/authorize") {
      // Development-only identity, issued only on the loopback fixture, never in app/ or workers/.
      // `?as=grace` signs in as the seeded second teammate, to try mentions between two people.
      const token = await new SignJWT({})
        .setSubject(
          url.searchParams.get("as") === "grace"
            ? "local-grace"
            : "local-owner",
        )
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("relay-local-fixture")
        .setAudience("agent-browser")
        .setExpirationTime("1h")
        .sign(new TextEncoder().encode(keys.bridge));
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay agent inbox</title><link rel="stylesheet" href="/agent/entry.css"></head><body style="margin:0"><div id="agent-root"></div><script src="/agent/entry.js" defer></script></body></html>`,
        {
          headers: {
            "content-type": "text/html",
            "cache-control": "no-store",
            "set-cookie":
              "relay_local_agent=" +
              token +
              "; HttpOnly; SameSite=Strict; Path=/api/agent; Max-Age=3600",
            // Phase 17 L3b: Help frames Relay's own messenger page from the API's origin.
            "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${apiOrigin.replace("http", "ws")}; img-src 'self' https:; frame-src 'self' ${apiOrigin}; object-src 'none'; base-uri 'none'; form-action 'self'`,
          },
        },
      );
    }
    // Development-only signed customer (loopback fixture): `?user=jo` boots the messenger as a
    // verified customer, and /demo/portal-link?user=jo is a signed link into the portal, as the
    // customer's own site would build them with its identity key.
    // The Reports page remembers who signed in on the page before, as a site would (phase 13 O8a: a
    // tour goes on there).
    const remembered = url.pathname === "/reports" ? /(?:^|; )demo-user=([\w.-]{1,64})/.exec(req.headers.get("cookie") ?? "")?.[1] : undefined;
    const demoUser = url.searchParams.get("user") ?? remembered ?? null;
    if (url.pathname === "/demo/portal-link" && demoUser) {
      const token = await demoIdentity(demoUser);
      return new Response(null, {
        status: 302,
        headers: {
          location: `${apiOrigin}/portal/demo/default#${new URLSearchParams({ token, user: demoUser, email: demoUser + "@example.test" })}`,
        },
      });
    }
    // Phase 17 L2c: `?workspace=…&brand=…` boots another workspace's messenger on this page (the
    // empty-states sweep's new workspace); the demo's otherwise.
    const ident = (v: string | null, fallback: string) => (v && /^[\w-]{1,64}$/.test(v) ? v : fallback);
    const bootWorkspace = ident(url.searchParams.get("workspace"), "demo");
    const bootBrand = ident(url.searchParams.get("brand"), "default");
    if (url.pathname === "/demo/boot.js")
      return new Response(
        `window.relayViolations=[];document.addEventListener('securitypolicyviolation',e=>window.relayViolations.push(e.violatedDirective));window.Relay=window.Relay||function(){(window.Relay.q=window.Relay.q||[]).push(arguments)};Relay('boot',{api:${JSON.stringify(apiOrigin)},workspaceId:${JSON.stringify(bootWorkspace)},brandId:${JSON.stringify(bootBrand)},locale:new URLSearchParams(location.search).get('locale')||'en'${demoUser ? `,user:${JSON.stringify({ userId: demoUser, email: demoUser + "@example.test", jwt: await demoIdentity(demoUser) })}` : ""}});document.getElementById('open-support').onclick=()=>Relay('open');document.getElementById('notifications').onclick=()=>Relay('enableNotifications');`,
        { headers: { "content-type": "text/javascript" } },
      );
    if (url.pathname === "/demo/hostile.css")
      return new Response(
        `*{font-family:monospace!important;color:#ee3355!important;line-height:2!important;border-radius:0!important}button{background:yellow!important;padding:30px!important;font-size:28px!important}iframe{border:30px solid red!important;width:75px!important;height:75px!important}body{background:#e9f1f4;margin:40px}article{max-width:650px}`,
        { headers: { "content-type": "text/css" } },
      );
    const baseline = url.searchParams.has("baseline");
    // The test site allows images from Relay, as the install guide asks for an uploaded launcher
    // logo (messenger M5).
    const body = `<article><p>Relay / integration test</p><h1>A deliberately unfriendly host page</h1><p>This page applies aggressive styles to every element, button and iframe. Relay's controls stay inside their own document and shadow root.</p><button id="open-support">Open support</button><button id="notifications" data-relay-target="reply-alerts">Enable reply notifications</button><p><a href="/agent">Open the local agent inbox</a></p><p id="anchor">This paragraph must not move when the messenger boots or opens.</p></article>${baseline ? "" : `<script src="/demo/boot.js${(() => { const q = new URLSearchParams(); for (const k of ["workspace", "brand"]) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k)!); if (demoUser) q.set("user", demoUser); return q.size ? "?" + q : ""; })()}" defer></script><script src="${apiOrigin}/messenger/loader.js" async></script>`}`;
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay hostile host</title><link rel="stylesheet" href="/demo/hostile.css"></head><body>${body}</body></html>`,
      {
        headers: {
          "content-type": "text/html",
          ...(demoUser && /^[\w.-]{1,64}$/.test(demoUser) ? { "set-cookie": `demo-user=${demoUser}; Path=/reports; HttpOnly; SameSite=Lax` } : {}),
          "content-security-policy": `default-src 'none'; script-src 'self' ${apiOrigin}; style-src 'self' ${apiOrigin}; frame-src ${apiOrigin}; connect-src 'self' ${apiOrigin} ${apiOrigin.replace("http", "ws")}; img-src 'self' ${apiOrigin}; object-src 'none'; base-uri 'none'; form-action 'none'`,
        },
      },
    );
  });
  let idp: Awaited<ReturnType<typeof startLocalIdp>> | null = null;
  async function shutdown() {
    for (const off of unregister) off();
    stopped = true;
    clearInterval(maintenanceTimer);
    await maintenance;
    for (const s of ws.clients) s.terminate();
    ws.close();
    await Promise.all([
      new Promise<void>((r) => {
        api.close(() => r());
        api.closeAllConnections();
      }),
      new Promise<void>((r) => {
        host.close(() => r());
        host.closeAllConnections();
      }),
    ]);
    await idp?.close();
    await intercomStandIn?.close();
    await ownStatus?.close();
    while (requests.size || background.size)
      await Promise.allSettled([...requests, ...background]);
    await db.close();
    await analyticsDb.close();
  }
  // A port someone else holds (another relay, another test run) fails here, by name, with
  // everything started so far shut down, rather than crashing or hanging the caller. The socket
  // server re-emits the API server's errors as its own, which throws with nobody listening, so
  // while listening it has a listener that leaves the reporting to listenOnLoopback.
  const reportedByListen = () => {};
  ws.on("error", reportedByListen);
  const listening = await Promise.allSettled([
    listenOnLoopback(api, apiPort, "API"),
    listenOnLoopback(host, hostPort, "host"),
  ]);
  ws.off("error", reportedByListen);
  const refused = listening.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (refused) {
    await shutdown();
    throw refused.reason;
  }
  idp = options.idpPort ? await startLocalIdp({ port: options.idpPort }) : null;
  return {
    holdUpkeep,
    /** Phase 16 C4a: the stand-in identity provider, when started. */
    idp,
    db,
    env,
    agent,
    apiOrigin,
    hostOrigin,
    /** Phase 17 L3a: the status page's origin, when this relay has one. */
    statusOrigin: statusServer?.origin ?? null,
    /** Phase 17 L1a: the domain workspace addresses live under locally (`<address>.relay.localhost:<port>`). */
    appDomain,
    /** Email out's stand-ins (phase 12 E3): the outbox and DNS, and SNS's signing. */
    email,
    sns,
    /** WhatsApp's stand-in (phase 12 E5): what was sent, media, templates, and signed webhook calls. */
    whatsapp,
    /** SMS's stand-in (phase 12 E6): texts sent, numbers configured, media, and signed webhook calls. */
    sms,
    /** Meta's messaging stand-in (phase 12 E7): messages sent, people, CDN files, and signed webhook calls. */
    meta,
    /** Slack's and Discord's stand-ins (phase 12 E8): messages sent, people, files, and Slack's signed calls. */
    community,
    clients,
    disconnect(conversationId: string) {
      for (const [socket, client] of sockets)
        if (client.subscriptions.has(conversationId)) socket.terminate();
    },
    close: shutdown,
  };
}
/**
 * Listens on loopback. Without an `error` listener a taken port throws out of Node's event loop
 * (or, awaited, never settles); here it rejects naming the relay's port.
 */
function listenOnLoopback(server: Server, port: number, name: string) {
  return new Promise<void>((done, fail) => {
    const refused = (e: NodeJS.ErrnoException) =>
      fail(
        new Error(
          `The local relay's ${name} port ${port} is unavailable (${e.code ?? "listen failed"}): another relay or test run may be using it.`,
        ),
      );
    server.once("error", refused);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", refused);
      done();
    });
  });
}
/**
 * The Anthropic key in `.dev.vars`, if there is one (phase 08 Z2): with it, the local demo's Zoe
 * answers and classifies with Claude, so her tone, formality and guidance show. It is read here
 * only, never printed or stored, and tests (which start the relay themselves) keep the stand-ins.
 */
function anthropicKey() {
  try {
    return parseEnv(readFileSync(".dev.vars", "utf8")).ANTHROPIC_API_KEY?.trim() || null;
  } catch {
    return null;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const key = anthropicKey();
  const app = await startLocalRelay({
    directory: resolve(process.env.RELAY_LOCAL_DIRECTORY ?? "work/local-relay"),
    // Saved views, with the status and sort pickers, are on locally unless turned off
    // (RELAY_LOCAL_INBOX_VIEWS=false). Deployed workspaces default to off.
    inboxViews: process.env.RELAY_LOCAL_INBOX_VIEWS !== "false",
    // The help articles about Relay, for demos (docs/HELP_ARTICLES.md); RELAY_LOCAL_HELP_ARTICLES=false
    // leaves them out.
    helpArticles: process.env.RELAY_LOCAL_HELP_ARTICLES !== "false",
    longTimeline: true,
    exampleEmail: true,
    exampleWhatsApp: true,
    exampleSms: true,
    exampleMeta: true,
    exampleCommunity: true,
    exampleVoice: true,
    examplePeople: true,
    exampleOutbound: true,
    exampleRecognise: true,
    exampleAbTest: true,
    exampleNews: true,
    exampleSurveys: true,
    exampleTooltips: true,
    exampleChecklists: true,
    exampleTours: true,
    exampleSeries: true,
    exampleWorkflow: true,
    apiPort: Number(process.env.RELAY_LOCAL_API_PORT ?? 8788),
    hostPort: Number(process.env.RELAY_LOCAL_HOST_PORT ?? 8789),
    // Phase 16 C4a: the stand-in identity provider, one port above the host (8790 by default).
    idpPort: Number(process.env.RELAY_LOCAL_HOST_PORT ?? 8789) + 1,
    // Phase 17 L3a: the status page, two ports above the host (8791 by default).
    status: { port: Number(process.env.RELAY_LOCAL_HOST_PORT ?? 8789) + 2 },
    // Phase 17 L3b: Relay's own workspace, so Help opens its messenger.
    help: true,
    // Reranking stays offline: Workers AI isn't reachable from here.
    ai: key ? { model: claudeAnswerModel(key), classify: claudeClassifier(key), copilot: claudeCopilotModel(key) } : undefined,
  });
  console.log(
    "Local Relay demo: " +
      app.hostOrigin +
      " (loopback only; persisted in " +
      (process.env.RELAY_LOCAL_DIRECTORY ?? "work/local-relay") +
      ")." +
      (app.statusOrigin ? " Status page: " + app.statusOrigin + "." : ""),
  );
  // Phase 17 L3b: Help signs a teammate in by their sign-in email, which the fixture's owner hasn't
  // got. Locally only, they're given one (with a password nobody knows), so Help works in the demo.
  await tenant(app.db.connect, "demo", (sql) =>
    sql.query(
      "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) SELECT 'demo','owner',$1,$2 WHERE NOT EXISTS(SELECT 1 FROM teammate_credentials WHERE workspace_id='demo' AND teammate_id='owner')",
      ["owner@demo.relay.localhost", hashPassword(crypto.randomUUID() + crypto.randomUUID())],
    ),
  );
  console.log(
    key
      ? "Zoe answers with Claude (the key in .dev.vars); reranking stays offline."
      : "Zoe answers with the offline stand-in. Add ANTHROPIC_API_KEY to .dev.vars to hear her tone and guidance.",
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => void app.close().then(() => process.exit()));
}

/** Two sample knowledge records per workspace, with fixed ids so a restart adds nothing. */
/**
 * A file record (phase 07, C1a): a Markdown file already read, for the inbox. Local storage is in
 * memory, so its bytes are put back on every start.
 */
async function seedKnowledgeFile(
  sql: Sql,
  w: string,
  storage: AttachmentStorage,
) {
  const recordId = "00000000-0000-4000-8000-00000000a003",
    fileId = "00000000-0000-4000-8000-00000000f001",
    name = "Shipping and returns.md";
  const text =
    "# Shipping and returns\n\nOrders ship within two working days. Customers can return unused items within 30 days for a full refund; the return label is in their order email.";
  const bytes = new TextEncoder().encode(text);
  const key = `${w}/knowledge/${fileId}/seed/clean`;
  await storage.putClean(key, bytes, "text/markdown", name);
  const added = await sql.query(
    `INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center,for_inbox) VALUES($1,$2,'file','owner','internal',false,false,true) ON CONFLICT DO NOTHING RETURNING id`,
    [w, recordId],
  );
  if (!added.rows.length) return;
  await sql.query(
    `INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,draft_updated_by,published_title,published_text,published_revision,published_at,published_by)
    VALUES($1,$2,'en','published','Shipping and returns','owner','Shipping and returns',$3,1,now(),'owner')`,
    [w, recordId, text],
  );
  await sql.query(
    `INSERT INTO knowledge_files(workspace_id,id,purpose,record_id,locale,version,name,size,mime,object_key,clean_key,checksum,status,chars,uploaded_by,ready_at)
    VALUES($1,$2,'source',$3,'en',1,$4,$5,'text/markdown',$6,$7,'seed','ready',$8,'owner',now())`,
    [
      w,
      fileId,
      recordId,
      name,
      bytes.length,
      `${w}/knowledge/${fileId}/quarantine`,
      key,
      text.length,
    ],
  );
}

async function seedKnowledge(sql: Sql, w: string) {
  const article: RichDoc = normalizeDoc(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Relay brings every customer conversation into one inbox.",
            },
          ],
        },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Start a conversation" }],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Open the messenger on your site and say hello.",
            },
          ],
        },
        {
          type: "callout",
          attrs: { tone: "info" },
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Replies usually arrive within an hour during office hours.",
                },
              ],
            },
          ],
        },
      ],
    },
    { article: true },
  );
  const internal: RichDoc = normalizeDoc(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Refunds over 200 need a team lead's approval.",
            },
          ],
        },
      ],
    },
    { article: true },
  );
  // A snippet repeating the article's passage, so the content health report (phase 07, C2b)
  // has a near-duplicate to show. Internal: never in the help center or the AI agent.
  const repeat: RichDoc = normalizeDoc(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Open the messenger on your site and say hello. Replies usually arrive within an hour during office hours.",
            },
          ],
        },
      ],
    },
    { article: true },
  );
  const records = [
    [
      "00000000-0000-4000-8000-00000000a001",
      "article",
      "public",
      true,
      true,
      "Getting started with Relay",
      article,
      true,
    ],
    [
      "00000000-0000-4000-8000-00000000a002",
      "internal_article",
      "internal",
      false,
      false,
      "Refund approvals",
      internal,
      false,
    ],
    [
      "00000000-0000-4000-8000-00000000a003",
      "snippet",
      "internal",
      false,
      false,
      "Start a conversation",
      repeat,
      true,
    ],
  ] as const;
  for (const [
    id,
    source,
    audience,
    ai,
    helpCenter,
    title,
    body,
    published,
  ] of records) {
    const added = await sql.query(
      `INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center) VALUES($1,$2,$3,'owner',$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [w, id, source, audience, ai, helpCenter],
    );
    if (!added.rows.length) continue;
    await sql.query(
      `INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,draft_body,draft_updated_by,published_title,published_body,published_text,published_revision,published_at,published_by)
      VALUES($1,$2,'en',$3,$4,$5,'owner',$6,$7,$8,$9,CASE WHEN $9::int IS NULL THEN NULL ELSE now() END,$10)`,
      [
        w,
        id,
        published ? "published" : "draft",
        title,
        JSON.stringify(body),
        published ? title : null,
        published ? JSON.stringify(body) : null,
        published ? plainText(body) : null,
        published ? 1 : null,
        published ? "owner" : null,
      ],
    );
    if (published)
      await sql.query(
        "INSERT INTO knowledge_revisions(workspace_id,record_id,locale,revision,title,body,created_by) VALUES($1,$2,'en',1,$3,$4,'owner')",
        [w, id, title, JSON.stringify(body)],
      );
  }
  // Published articles have a public address (phase 07, step A2).
  await sql.query(
    "UPDATE knowledge_locales SET slug='getting-started-with-relay' WHERE workspace_id=$1 AND record_id=$2 AND locale='en' AND slug IS NULL",
    [w, records[0][0]],
  );
  // A help center for the default brand: two collections, one with a section holding the article.
  const center = "00000000-0000-4000-8000-00000000c001";
  const added = await sql.query(
    `INSERT INTO help_centers(workspace_id,id,brand_id,name,slug,default_locale,locales,layout)
    VALUES($1,$2,'default','Relay Help','relay-help','en',ARRAY['en','fr'],$3) ON CONFLICT DO NOTHING RETURNING id`,
    [
      w,
      center,
      JSON.stringify([
        { type: "search" },
        { type: "collections" },
        { type: "contact" },
      ]),
    ],
  );
  if (!added.rows.length) return;
  const nodes = [
    [
      "00000000-0000-4000-8000-00000000c101",
      "collection",
      null,
      0,
      "Getting started",
      "getting-started",
    ],
    [
      "00000000-0000-4000-8000-00000000c102",
      "collection",
      null,
      1,
      "Billing",
      "billing",
    ],
    [
      "00000000-0000-4000-8000-00000000c103",
      "section",
      "00000000-0000-4000-8000-00000000c101",
      0,
      "Your first conversation",
      "your-first-conversation",
    ],
  ] as const;
  for (const [id, kind, parent, position, name, slug] of nodes) {
    await sql.query(
      "INSERT INTO help_nodes(workspace_id,id,center_id,kind,parent_id,position) VALUES($1,$2,$3,$4,$5,$6)",
      [w, id, center, kind, parent, position],
    );
    await sql.query(
      "INSERT INTO help_node_locales(workspace_id,node_id,center_id,kind,locale,name,slug) VALUES($1,$2,$3,$4,'en',$5,$6)",
      [w, id, center, kind, name, slug],
    );
  }
  await sql.query(
    "INSERT INTO help_placements(workspace_id,node_id,record_id,position) VALUES($1,$2,$3,0)",
    [w, nodes[2][0], records[0][0]],
  );
}
