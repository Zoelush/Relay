import { useEffect, useRef, useState, type Ref } from "react";
import { TEAMMATE_LANGUAGES } from "../lib/copilot";
import {
  Bell,
  Building2,
  Globe,
  LifeBuoy,
  ListFilter,
  Monitor,
  Moon,
  Palette,
  Sparkles,
  HeartPulse,
  Sun,
  User,
  Zap,
  Users,
  Clock,
  Timer,
  Tag,
  SlidersHorizontal,
  Boxes,
  Ticket,
  UserCog,
  ShieldCheck,
  Fingerprint,
  Hourglass,
  UserX,
  LogIn,
  Store,
  MessageCircle,
  DoorOpen,
  type LucideIcon,
  Bot,
  Workflow,
  Ban,
  Mail,
  Smartphone,
  AtSign,
  Hash,
  Phone,
  Activity,
  BellOff,
  BarChart3,
  KeyRound,
  Route,
  Keyboard,
  Webhook,
  AppWindow,
  LayoutGrid,
  ScrollText,
  ReceiptText,
  LockKeyhole,
  MonitorSmartphone,
  EyeOff,
  Link2,
  Headset,
  Stethoscope,
  FileLock2,
  CreditCard,
  Armchair,
  Gauge,
  BrainCircuit,
  ChevronDown,
  Search,
  Import,
} from "lucide-react";
import { api } from "./api";
import { hueOf, type Hue } from "./colour";
import { ShowMenuButton, SideMenu, useSideMenu } from "./shell";
import {
  Card,
  deviceZone,
  Field,
  Frame,
  message,
  timezones,
  useForm,
  type MenuState,
  type Page,
} from "./settings-ui";
import { MacroManager, type MacroList } from "./macros";
import { AssignmentsPage, OfficeHoursPage, SlasPage, TeamsPage } from "./settings-helpdesk";
import { CustomizationsPage } from "./settings-customizations";
import { SuppressionsPage } from "./settings-suppressions";
import { EmailPage } from "./settings-email";
import { WhatsAppPage } from "./settings-whatsapp";
import { SmsPage } from "./settings-sms";
import { MetaPage } from "./settings-meta";
import { CommunityPage } from "./settings-community";
import { VoicePage } from "./settings-voice";
import { EventsPage, OutboundPage, SubscriptionsPage } from "./settings-outbound";
import { ReportingPage } from "./settings-reporting";
import { DevelopersPage } from "./settings-developers";
import { TracesPage } from "./settings-traces";
import { AuditPage } from "./settings-audit";
import { SessionsPage, SignInSettingsPage } from "./settings-signin";
import { AccessPage } from "./settings-access";
import { SsoPage } from "./settings-sso";
import { DataRequestsPage } from "./settings-data-requests";
import { RetentionPage } from "./settings-retention";
import { DataProtectionPage } from "./settings-data-protection";
import { LinksPage } from "./settings-links";
import { SupportAccessPage } from "./settings-support";
import { HealthCheckPage, TrustPage } from "./settings-health";
import { PlanPage } from "./settings-plan";
import { SeatsPage } from "./settings-seats";
import { UsagePage } from "./settings-usage";
import { InvoicesPage } from "./settings-invoices";
import { PromoteCard, TestWorkspaceCard } from "./settings-test-workspace";
import { AiProvidersPage } from "./settings-ai-providers";
import { CopilotPage } from "./settings-copilot";
import { ImportPage } from "./settings-import";
import { WebhooksPage } from "./settings-webhooks";
import { AppsPage, DirectoryPage } from "./settings-apps";
import { AttributesPage, TagsPage, TicketTypesPage } from "./settings-data";
import { CustomObjectsPage } from "./settings-objects";
import { RolesPage, TeammatesPage } from "./settings-people";
import { BrandsPage, MessengerPage, PortalPage } from "./settings-channels";
import type { Directory } from "./timeline";
import { LoadFailed, NoMatches } from "./empty";
import { searchPages } from "./settings-search";
import type { ThemeChoice } from "./theme";
import {
  askDesktopPermission,
  desktopPermission,
  playChime,
  type AlertPrefs,
} from "./alerts";

/**
 * Settings (S1; docs/SETTINGS_STEP1.md): one area, opened from the gear in the icon strip, for
 * everything a teammate or a workspace manager can configure. A grouped side menu (like the
 * inbox's) and a home page of cards; every page has an address (`#settings/<page>`), so other
 * parts of the app can link straight to one. Pages show only to teammates who may use them (the
 * server lists them); features managed elsewhere (Knowledge, saved views) are linked, not copied.
 */
type Link =
  | "views"
  | "help-centers"
  | "websites"
  | "ai-index"
  | "content-health"
  | "ai-agent"
  | "workflows";

const PAGES: Page[] = [
  {
    id: "profile",
    label: "Your profile",
    description:
      "How you appear to teammates and customers, your timezone, and your reply signature.",
    icon: User,
    group: "Personal",
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "How Relay gets your attention when someone mentions you.",
    icon: Bell,
    group: "Personal",
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Light, dark, or follow your device.",
    icon: Palette,
    group: "Personal",
  },
  {
    id: "general",
    label: "General",
    description: "Your workspace's name, timezone and team language.",
    icon: Building2,
    group: "Workspace",
  },
  {
    id: "teammates",
    label: "Teammates",
    description: "Everyone in the workspace, and the role each one has.",
    icon: UserCog,
    group: "Workspace",
  },
  {
    id: "roles",
    label: "Roles & permissions",
    description: "What each role lets a teammate do, and roles of your own.",
    icon: ShieldCheck,
    group: "Workspace",
  },
  {
    // Phase 17 I1: importing from Intercom (docs/IMPORT_STEP1.md).
    id: "import",
    label: "Import from Intercom",
    description: "Bring your people, companies, tags and attributes across, with a dry run first.",
    icon: Import,
    group: "Workspace",
  },
  {
    id: "office-hours",
    label: "Office hours",
    description:
      "When your team works, and which teams and brands use which hours.",
    icon: Clock,
    group: "Workspace",
  },
  {
    id: "tags",
    label: "Tags",
    description: "Tags for grouping conversations: add, rename and archive.",
    icon: Tag,
    group: "Data",
  },
  {
    id: "attributes",
    label: "Attributes",
    description:
      "Details teammates fill in on conversations, such as an order number.",
    icon: SlidersHorizontal,
    group: "Data",
  },
  {
    id: "custom-objects",
    label: "Custom objects",
    description: "Your own kinds of record, such as orders, with their fields.",
    icon: Boxes,
    group: "Data",
  },
  {
    id: "brands",
    label: "Brands",
    description: "Your brands, each with its own messenger and portal.",
    icon: Store,
    group: "Channels",
  },
  {
    id: "messenger",
    label: "Messenger",
    description:
      "Each brand's messenger: look, greeting, websites, identity and install.",
    icon: MessageCircle,
    group: "Channels",
  },
  {
    id: "portal",
    label: "Customer portal",
    description:
      "Who sees which requests, portal addresses and custom domains.",
    icon: DoorOpen,
    group: "Channels",
  },
  {
    // Phase 12 E2: each brand's inbound address and forwarding.
    id: "email",
    label: "Email",
    description: "Inbound addresses, forwarding from your support address, and the latest mail.",
    icon: Mail,
    group: "Channels",
  },
  {
    // Phase 12 E5: WhatsApp numbers, templates and opt-ins.
    id: "whatsapp",
    label: "WhatsApp",
    description: "Connect a WhatsApp Business number, its message templates, and opt-ins.",
    icon: MessageCircle,
    group: "Channels",
  },
  {
    // Phase 12 E6: the Twilio account, numbers per country, prices and consent.
    id: "sms",
    label: "SMS",
    description: "Connect Twilio, the numbers you text from, what a text costs, and consent.",
    icon: Smartphone,
    group: "Channels",
  },
  {
    // Phase 12 E7: a Facebook Page's Messenger and its linked Instagram account.
    id: "meta",
    label: "Instagram & Facebook",
    description: "Connect a Facebook Page and its Instagram account to answer their messages.",
    icon: AtSign,
    group: "Channels",
  },
  {
    // Phase 12 E8: community messages from Slack and Discord.
    id: "community",
    label: "Slack & Discord",
    description: "Connect a Slack workspace or Discord server: its messages become conversations.",
    icon: Hash,
    group: "Channels",
  },
  {
    // Phase 12 E9: calls, through the SMS account's numbers.
    id: "voice",
    label: "Voice",
    description: "Take calls on your numbers: recording consent, Zoe on the phone, transfers and voicemail.",
    icon: Phone,
    group: "Channels",
  },
  {
    // Phase 15 D1: personal access tokens and the API's usage.
    id: "developers",
    label: "API tokens",
    description: "Tokens for Relay's API, what each may do, and how much they're used.",
    icon: KeyRound,
    group: "Developers",
  },
  {
    // Phase 17 O1: the reference a customer quotes, to its conversation and trace.
    id: "traces",
    label: "Traces",
    description: "Find a conversation from the reference a customer quotes, and see how its messages travelled.",
    icon: Route,
    group: "Developers",
  },
  {
    // Phase 15 D3: subscriptions, their deliveries and replays.
    id: "webhooks",
    label: "Webhooks",
    description: "Send Relay's events to your servers, signed, and see every delivery.",
    icon: Webhook,
    group: "Developers",
  },
  {
    // Phase 15 D4: apps registered here, and apps installed here.
    id: "apps",
    label: "Apps",
    description: "Register apps that use Relay's API with OAuth, and see the apps installed here.",
    icon: AppWindow,
    group: "Developers",
  },
  {
    // T3b: apps Relay has reviewed, to install here through their own install page.
    id: "app-directory",
    label: "App directory",
    description: "Apps reviewed by Relay that you can install here: what each does, who built it and what it may do.",
    icon: LayoutGrid,
    group: "Developers",
  },
  {
    // Phase 16 C3a: your password, and the devices you're signed in on.
    id: "sign-in",
    label: "Your sign-in",
    description: "Your password, and the devices you're signed in on.",
    icon: LockKeyhole,
    group: "Personal",
  },
  {
    // Phase 16 C3a: how long sessions last, and everyone's open sessions.
    id: "sessions",
    label: "Sessions",
    description: "How long a sign-in lasts, and who's signed in where.",
    icon: MonitorSmartphone,
    group: "Security",
  },
  {
    // Phase 16 C3b: requiring two-factor, teammates' two-factor, and the IP allowlists.
    id: "access",
    label: "Access",
    description: "Require two-factor, and choose which networks can use the app and the API.",
    icon: Fingerprint,
    group: "Security",
  },
  {
    // Phase 16 C4a: OpenID Connect, verified domains, groups to roles, and enforcing it.
    id: "sso",
    label: "Single sign-on",
    description: "Sign in with your identity provider, with roles from its groups.",
    icon: LogIn,
    group: "Security",
  },
  {
    // Phase 16 C5a: a person's data exported, or deleted with a signed certificate.
    id: "data-requests",
    label: "Data requests",
    description: "Export everything about one customer, or delete it, when they ask.",
    icon: UserX,
    group: "Security",
  },
  {
    // Phase 16 C6a: how long each kind of data is kept.
    id: "retention",
    label: "Retention",
    description: "How long Relay keeps conversations, files, recordings, events and logs.",
    icon: Hourglass,
    group: "Security",
  },
  {
    // Phase 16 C6b: card numbers and other patterns redacted as text is stored; what reaches the model.
    id: "data-protection",
    label: "Data protection",
    description: "Redact card numbers and other sensitive patterns, and choose what Zoe sends to the model.",
    icon: EyeOff,
    group: "Security",
  },
  {
    // Phase 16 C7a: trusted and blocked domains for the links customers send.
    id: "links",
    label: "Links",
    description: "Trusted and blocked domains, and how links customers send are checked before they open.",
    icon: Link2,
    group: "Security",
  },
  {
    // Phase 16 C7b: read-only access for Relay's support team, time-limited and audited.
    id: "support-access",
    label: "Support access",
    description: "Let Relay's support team see this workspace, read-only, for a few days.",
    icon: Headset,
    group: "Security",
  },
  {
    // Phase 16 C7c: the workspace's security settings, what needs attention first.
    id: "health-check",
    label: "Health check",
    description: "Your security settings at a glance: what needs attention, most important first.",
    icon: Stethoscope,
    group: "Security",
  },
  {
    // Phase 16 C7c: the subprocessors, how data is protected, and the keys.
    id: "trust",
    label: "Subprocessors and encryption",
    description: "Which outside services receive customer data, and how Relay encrypts and protects it.",
    icon: FileLock2,
    group: "Security",
  },
  {
    // Phase 16 C8a: the workspace's plan, what each tier includes, and its limits.
    id: "plan",
    label: "Plan",
    description: "Your plan, what each plan includes, and how much of its limits you use.",
    icon: CreditCard,
    group: "Billing",
  },
  {
    // Phase 16 C8b: full and limited seats, who occupies each, and this period's seats.
    id: "seats",
    label: "Seats",
    description: "Who has a full or limited seat, and what this period's seats come to.",
    icon: Armchair,
    group: "Billing",
  },
  {
    // Phase 16 C9a: every metered unit this period, traced to its conversation.
    id: "usage",
    label: "Usage",
    description: "AI resolutions, messages, minutes and calls this period, each traced to its conversation.",
    icon: Gauge,
    group: "Billing",
  },
  {
    // Phase 16 C10a: invoices, the card on file and the billing details they are made out to.
    id: "invoices",
    label: "Invoices",
    description: "Your invoices line by line, the card they are charged to, and the details they are made out to.",
    icon: ReceiptText,
    group: "Billing",
  },
  {
    // Phase 16 C1: every administrative and sensitive action, searchable and exportable.
    id: "audit",
    label: "Audit log",
    description: "Who changed what, and who opened customer records: searchable, exportable, kept as long as you choose.",
    icon: ScrollText,
    group: "Security",
  },
  {
    // Phase 14 R1: reporting's data, and what each number means.
    id: "reporting",
    label: "Reporting data",
    description: "How current reports are, and what each metric means.",
    icon: BarChart3,
    group: "Reports",
  },
  {
    // Phase 13 O2: the limits every outbound message is held to.
    id: "outbound",
    label: "Limits",
    description: "How many messages anyone gets, across all outbound, and quiet hours.",
    icon: Timer,
    group: "Outbound",
  },
  {
    // Phase 13 O1: the kinds of message people choose to get.
    id: "subscriptions",
    label: "Subscriptions",
    description: "Opt-in and opt-out types every outbound message declares, and who chose what.",
    icon: BellOff,
    group: "Outbound",
  },
  {
    // Phase 13 O1: what people do, sent by the messenger or your server.
    id: "events",
    label: "Events",
    description: "What people do in your product, for segments and outbound.",
    icon: Activity,
    group: "Outbound",
  },
  {
    // Phase 12 E1: addresses nothing is sent to, on any channel.
    id: "suppressions",
    label: "Suppression list",
    description: "Addresses nothing is sent to: bounces, complaints, opt-outs and blocks.",
    icon: Ban,
    group: "Channels",
  },
  // Settings › Inbox, after Intercom's (December 2026): its six pages, in Intercom's order.
  {
    id: "teams",
    label: "Team inboxes",
    description: "Create inboxes so groups of teammates can work together.",
    icon: Users,
    group: "Inbox",
  },
  {
    id: "assignments",
    label: "Assignments",
    description: "Assign conversations to control workloads across team inboxes.",
    icon: Route,
    group: "Inbox",
  },
  {
    id: "macros",
    label: "Macros",
    description: "View, edit and create your macros, your own or shared with the team.",
    icon: Zap,
    group: "Inbox",
  },
  {
    id: "customizations",
    label: "Customizations",
    description: "Control how the inbox works for you, such as its keyboard shortcuts.",
    icon: Keyboard,
    group: "Inbox",
  },
  {
    id: "ticket-types",
    label: "Tickets",
    description: "Create and manage customer, back-office and tracker tickets.",
    icon: Ticket,
    group: "Inbox",
  },
  {
    id: "slas",
    label: "SLAs",
    description: "Response and resolution targets for conversations and tickets, and when they apply.",
    icon: Timer,
    group: "Inbox",
  },
  {
    id: "views",
    label: "Saved views",
    description: "Your views and team inboxes, managed from the inbox menu.",
    icon: ListFilter,
    group: "Personal",
    link: true,
  },
  {
    // Workflows have their own area (phase 11 W2); Settings links to it.
    id: "workflows",
    label: "Workflows",
    description: "Tag, route, prioritise and hand over conversations automatically.",
    icon: Workflow,
    group: "Knowledge & AI",
    link: true,
  },
  {
    id: "help-centers",
    label: "Help centers",
    description:
      "Public help centers per brand: collections, look and addresses.",
    icon: LifeBuoy,
    group: "Knowledge & AI",
    link: true,
  },
  {
    id: "websites",
    label: "Websites",
    description: "Websites synced into knowledge on a schedule.",
    icon: Globe,
    group: "Knowledge & AI",
    link: true,
  },
  {
    id: "ai-index",
    label: "AI index",
    description:
      "What the AI agent can search, with which model, and re-embedding.",
    icon: Sparkles,
    group: "Knowledge & AI",
    link: true,
  },
  {
    // Phase 16 C9d: the workspace's own AI providers for Zoe (docs/SECURITY_STEP19.md).
    id: "ai-providers",
    label: "AI providers",
    description: "Connect Claude, OpenAI, Gemini, DeepSeek or any OpenAI-compatible model with your own key, for Zoe.",
    icon: BrainCircuit,
    group: "Knowledge & AI",
  },
  {
    // Phase 10 K1: the agent copilot (docs/COPILOT_STEP1.md).
    id: "copilot",
    label: "Copilot",
    description: "What copilot does for teammates (suggested replies, answers, summaries, writing help, translation, titles and topics, and similar conversations), for whom, the month's budget and how it translates.",
    icon: Sparkles,
    group: "Knowledge & AI",
  },
  {
    // Zoe has her own area now (phase 08 Z1); Settings links to it.
    id: "ai-agent",
    label: "Zoe, AI agent",
    description:
      "Her identity, how she answers and hands over, and what she resolved.",
    icon: Bot,
    group: "Knowledge & AI",
    link: true,
  },
  {
    id: "content-health",
    label: "Content health",
    description:
      "Content never reviewed, not used in 90 days, or nearly duplicated.",
    icon: HeartPulse,
    group: "Knowledge & AI",
    link: true,
  },
];
const GROUPS = [
  "Personal",
  "Workspace",
  "Security",
  "Billing",
  "Channels",
  "Inbox",
  "Outbound",
  "Reports",
  "Data",
  "Knowledge & AI",
  "Developers",
];
export const SETTINGS_PAGES = PAGES.map((p) => p.id);
const GROUPS_KEY = "relay.settings.menu-groups";
/** Each group's tint (Z1), on its pages' icons in the menu and on Settings home. */
const GROUP_HUES: Record<string, Hue> = {
  Personal: "sky",
  Workspace: "violet",
  Data: "slate",
  Channels: "teal",
  Outbound: "green",
  Reports: "violet",
  Inbox: "blue",
  "Knowledge & AI": "rose",
  Developers: "slate",
  Security: "rose",
  Billing: "amber",
};
const hueFor = (p: Page): Hue =>
  p.id === "ai-agent" ? "zoe" : (GROUP_HUES[p.group] ?? "slate");

const LANGUAGES = [
  "en",
  "en-GB",
  "fr",
  "de",
  "es",
  "pt",
  "pt-BR",
  "it",
  "nl",
  "ar",
  "tr",
  "pl",
  "sv",
  "zh",
  "ja",
  "ko",
  "hi",
  "sw",
  "yo",
  "ha",
  "ig",
];
const languageName = (tag: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
};

export function Settings({
  page,
  onPage,
  theme,
  onTheme,
  macros,
  onLink,
  onProfile,
  onWorkspace,
  onDirectory,
  onOpenConversation,
}: {
  page: string;
  onPage: (page: string) => void;
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
  macros: { list: MacroList | null; dir: Directory; onChanged: () => void };
  /** Opens a feature where it lives: Knowledge's pages, or the inbox menu's views. */
  onLink: (target: Link) => void;
  /** Your profile changed: the app updates your name, signature and alerts. */
  onProfile: (profile: Profile) => void;
  /** The workspace was renamed: the app shows its new name (the account menu). */
  onWorkspace: (name: string) => void;
  /** Teams or tags changed: the app reloads its directory of names. */
  onDirectory?: () => void;
  /** Phase 17 O1: opens a conversation in the inbox (Settings › Traces). */
  onOpenConversation?: (id: string) => void;
}) {
  const menu = useSideMenu("settings");
  // The brand the Messenger page shows; the Brands page can open one directly.
  const [messengerBrand, setMessengerBrand] = useState("default");
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    api<{ pages: string[] }>("settings?section=overview")
      .then((r) => setAllowed(r.pages))
      .catch((e) => setError(message(e, "Settings could not be loaded.")));
  }, [round]);
  const visible = PAGES.filter((p) => allowed?.includes(p.id));
  const current = visible.find((p) => p.id === page);
  // The menu's search: while it has words, the groups give way to the pages that match, best first.
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const found = searching ? searchPages(visible, query) : [];
  const results = useRef<HTMLUListElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const focusResult = (to: number | "last") => {
    const buttons = [...(results.current?.querySelectorAll("button") ?? [])];
    const at = to === "last" ? buttons.length - 1 : to;
    if (at < 0) searchField.current?.focus();
    else buttons[Math.min(at, buttons.length - 1)]?.focus();
  };
  // Which menu groups are open or closed by choice (kept in this browser); the rest follow the page shown.
  const [groupsOpen, setGroupsOpen] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const toggleGroup = (g: string, to: boolean) =>
    setGroupsOpen((was) => {
      const next = { ...was, [g]: to };
      try {
        localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
      } catch {
        // Not kept: private browsing, or storage turned off.
      }
      return next;
    });
  const open = (p: Page) => {
    // Opening a page (from Settings home too) opens its group in the menu; a search is done with.
    if (groupsOpen[p.group] === false) toggleGroup(p.group, true);
    setQuery("");
    return p.link ? onLink(p.id as Link) : onPage(p.id);
  };
  // A link entry reached by its address (#settings/websites) opens where it's managed, as a click
  // does, rather than an empty page.
  const linked = current?.link ? (current.id as Link) : null;
  const follow = useRef(onLink);
  useEffect(() => {
    follow.current = onLink;
  });
  useEffect(() => {
    if (linked) follow.current(linked);
  }, [linked]);
  return (
    <section className="pg-workspace pg-settings" aria-label="Settings">
      <div className="pg-area">
        <SideMenu state={menu} title="Settings" label="Settings menu">
          {/* While the menu is hidden, the field is at the top of Settings home instead. */}
          <SearchField
            inputRef={searchField}
            query={query}
            onQuery={setQuery}
            onEnter={found[0] ? () => open(found[0]) : null}
            onDown={found.length ? () => focusResult(0) : null}
          />
          {searching ? (
            <nav aria-label="Settings pages">
              {found.length ? (
                <ul
                  ref={results}
                  className="pg-menu-entries pg-settings-results"
                  aria-label={`${found.length} matching ${found.length === 1 ? "page" : "pages"}`}
                  onKeyDown={(e) => {
                    const buttons = [...(results.current?.querySelectorAll("button") ?? [])];
                    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      focusResult(at + 1);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      focusResult(at - 1);
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      focusResult(0);
                    } else if (e.key === "End") {
                      e.preventDefault();
                      focusResult("last");
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                      searchField.current?.focus();
                    }
                  }}
                >
                  {found.map((p) => (
                    <li key={p.id} data-hue={hueFor(p)}>
                      <button aria-current={current?.id === p.id ? "page" : undefined} onClick={() => open(p)}>
                        <span className="pg-menu-entry-icon" aria-hidden="true">
                          <p.icon size={16} />
                        </span>
                        <span className="pg-menu-entry-name">{p.label}</span>
                        <small className="pg-settings-result-group">{p.group}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <NoMatches what="settings" compact onClear={() => { setQuery(""); searchField.current?.focus(); }}>
                  Try another word, such as “password”, “billing” or “dark mode”.
                </NoMatches>
              )}
            </nav>
          ) : (
          <nav aria-label="Settings pages">
            <ul className="pg-menu-entries pg-settings-home-entry">
              <li>
                <button
                  aria-current={!current ? "page" : undefined}
                  onClick={() => onPage("home")}
                >
                  <span className="pg-menu-entry-name">Overview</span>
                </button>
              </li>
            </ul>
            {GROUPS.map((g) => {
              const items = visible.filter((p) => p.group === g);
              if (!items.length) return null;
              // Collapsed unless chosen open, or it holds the page being shown.
              const expanded = groupsOpen[g] ?? current?.group === g;
              const listId = "settings-group-" + g.toLowerCase().replace(/[^a-z]+/g, "-");
              return (
                <section key={g} className="pg-menu-section">
                  <h2 className="pg-settings-group">
                    <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => toggleGroup(g, !expanded)}>
                      <span>{g}</span>
                      <ChevronDown size={14} aria-hidden="true" className="pg-settings-group-chevron" />
                    </button>
                  </h2>
                  {expanded && (
                    <ul className="pg-menu-entries" id={listId}>
                      {items.map((p) => (
                        <li key={p.id} data-hue={hueFor(p)}>
                          <button aria-current={current?.id === p.id ? "page" : undefined} onClick={() => open(p)}>
                            <span className="pg-menu-entry-icon" aria-hidden="true">
                              <p.icon size={16} />
                            </span>
                            <span className="pg-menu-entry-name">{p.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </nav>
          )}
        </SideMenu>
        <div className="pg-area-main">
          {!current ? (
            <SettingsHome
              menu={menu}
              pages={visible}
              ready={!!allowed}
              onOpen={open}
              search={{ query, onQuery: setQuery, found }}
              failed={
                error && !allowed
                  ? {
                      error,
                      retry: () => {
                        setError("");
                        setRound((r) => r + 1);
                      },
                    }
                  : null
              }
            />
          ) : current.id === "profile" ? (
            <ProfilePage menu={menu} page={current} onSaved={onProfile} />
          ) : current.id === "notifications" ? (
            <NotificationsPage menu={menu} page={current} onSaved={onProfile} />
          ) : current.id === "appearance" ? (
            <AppearancePage
              menu={menu}
              page={current}
              theme={theme}
              onTheme={onTheme}
            />
          ) : current.id === "general" ? (
            <GeneralPage menu={menu} page={current} onSaved={onWorkspace} />
          ) : current.id === "teammates" ? (
            <TeammatesPage menu={menu} page={current} />
          ) : current.id === "roles" ? (
            <RolesPage menu={menu} page={current} />
          ) : current.id === "brands" ? (
            <BrandsPage
              menu={menu}
              page={current}
              onMessenger={
                visible.some((p) => p.id === "messenger")
                  ? (id) => {
                      setMessengerBrand(id);
                      onPage("messenger");
                    }
                  : undefined
              }
            />
          ) : current.id === "messenger" ? (
            <MessengerPage
              menu={menu}
              page={current}
              brandId={messengerBrand}
              onBrand={setMessengerBrand}
            />
          ) : current.id === "portal" ? (
            <PortalPage menu={menu} page={current} />
          ) : current.id === "teams" ? (
            <TeamsPage menu={menu} page={current} onChanged={onDirectory} />
          ) : current.id === "assignments" ? (
            <AssignmentsPage menu={menu} page={current} onTeams={() => onPage("teams")} />
          ) : current.id === "customizations" ? (
            <CustomizationsPage menu={menu} page={current} />
          ) : current.id === "office-hours" ? (
            <OfficeHoursPage menu={menu} page={current} />
          ) : current.id === "slas" ? (
            <SlasPage menu={menu} page={current} />
          ) : current.id === "reporting" ? (
            <ReportingPage menu={menu} page={current} />
          ) : current.id === "developers" ? (
            <DevelopersPage menu={menu} page={current} />
          ) : current.id === "traces" ? (
            <TracesPage menu={menu} page={current} onOpenConversation={onOpenConversation} />
          ) : current.id === "webhooks" ? (
            <WebhooksPage menu={menu} page={current} />
          ) : current.id === "apps" ? (
            <AppsPage menu={menu} page={current} />
          ) : current.id === "app-directory" ? (
            <DirectoryPage menu={menu} page={current} />
          ) : current.id === "audit" ? (
            <AuditPage menu={menu} page={current} />
          ) : current.id === "sign-in" ? (
            <SignInSettingsPage menu={menu} page={current} />
          ) : current.id === "sessions" ? (
            <SessionsPage menu={menu} page={current} />
          ) : current.id === "access" ? (
            <AccessPage menu={menu} page={current} />
          ) : current.id === "sso" ? (
            <SsoPage menu={menu} page={current} />
          ) : current.id === "data-requests" ? (
            <DataRequestsPage menu={menu} page={current} />
          ) : current.id === "retention" ? (
            <RetentionPage menu={menu} page={current} />
          ) : current.id === "data-protection" ? (
            <DataProtectionPage menu={menu} page={current} />
          ) : current.id === "links" ? (
            <LinksPage menu={menu} page={current} />
          ) : current.id === "support-access" ? (
            <SupportAccessPage menu={menu} page={current} />
          ) : current.id === "health-check" ? (
            <HealthCheckPage menu={menu} page={current} />
          ) : current.id === "trust" ? (
            <TrustPage menu={menu} page={current} />
          ) : current.id === "plan" ? (
            <PlanPage menu={menu} page={current} />
          ) : current.id === "seats" ? (
            <SeatsPage menu={menu} page={current} />
          ) : current.id === "usage" ? (
            <UsagePage menu={menu} page={current} />
          ) : current.id === "invoices" ? (
            <InvoicesPage menu={menu} page={current} />
          ) : current.id === "ai-providers" ? (
            <AiProvidersPage menu={menu} page={current} />
          ) : current.id === "copilot" ? (
            <CopilotPage menu={menu} page={current} />
          ) : current.id === "import" ? (
            <ImportPage menu={menu} page={current} />
          ) : current.id === "outbound" ? (
            <OutboundPage menu={menu} page={current} />
          ) : current.id === "events" ? (
            <EventsPage menu={menu} page={current} />
          ) : current.id === "subscriptions" ? (
            <SubscriptionsPage menu={menu} page={current} />
          ) : current.id === "voice" ? (
            <VoicePage menu={menu} page={current} />
          ) : current.id === "community" ? (
            <CommunityPage menu={menu} page={current} />
          ) : current.id === "meta" ? (
            <MetaPage menu={menu} page={current} />
          ) : current.id === "sms" ? (
            <SmsPage menu={menu} page={current} />
          ) : current.id === "whatsapp" ? (
            <WhatsAppPage menu={menu} page={current} />
          ) : current.id === "email" ? (
            <EmailPage menu={menu} page={current} />
          ) : current.id === "suppressions" ? (
            <SuppressionsPage menu={menu} page={current} />
          ) : current.id === "tags" ? (
            <TagsPage menu={menu} page={current} onChanged={onDirectory} />
          ) : current.id === "attributes" ? (
            <AttributesPage menu={menu} page={current} />
          ) : current.id === "custom-objects" ? (
            <CustomObjectsPage menu={menu} page={current} />
          ) : current.id === "ticket-types" ? (
            <TicketTypesPage menu={menu} page={current} />
          ) : current.id === "macros" ? (
            <Frame menu={menu} page={current}>
              <MacroManager
                embedded
                list={macros.list}
                dir={macros.dir}
                onChanged={macros.onChanged}
                onClose={() => onPage("home")}
              />
            </Frame>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** The "Search settings" field: in the menu, or on Settings home while the menu is hidden. */
function SearchField({
  query,
  onQuery,
  onEnter,
  onDown,
  inputRef,
}: {
  query: string;
  onQuery: (query: string) => void;
  /** Opens the best match; null when nothing matches. */
  onEnter: (() => void) | null;
  /** Moves to the matches listed below the field. */
  onDown?: (() => void) | null;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className="pg-settings-search">
      <Search size={15} aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        aria-label="Search settings"
        placeholder="Search settings"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            onQuery("");
          } else if (e.key === "Enter" && onEnter) {
            e.preventDefault();
            onEnter();
          } else if (e.key === "ArrowDown" && onDown) {
            e.preventDefault();
            onDown();
          }
        }}
      />
    </label>
  );
}

export type Profile = {
  name: string;
  role: string;
  timezone: string | null;
  signature: string;
  /** Phase 10 K3: the language copilot translates to and from for you. */
  language?: string;
  notifications: AlertPrefs;
};
function SettingsHome({
  menu,
  pages,
  ready,
  onOpen,
  search,
  failed,
}: {
  menu: MenuState;
  pages: Page[];
  ready: boolean;
  onOpen: (p: Page) => void;
  /** The menu's search: the tiles show only its matches, best first. */
  search: { query: string; onQuery: (query: string) => void; found: Page[] };
  /** Which pages there are couldn't be loaded (L2b): the page you asked for can't be shown either. */
  failed: { error: string; retry: () => void } | null;
}) {
  const searching = search.query.trim() !== "";
  return (
    <div className="pg-settings-page">
      <header className="pg-top pg-settings-head">
        <ShowMenuButton state={menu} />
        <div>
          <h2>Settings</h2>
          <p className="pg-muted">
            Everything you can set up in Relay, for yourself and your workspace.
          </p>
        </div>
        {menu.hidden && (
          <SearchField
            query={search.query}
            onQuery={search.onQuery}
            onEnter={search.found[0] ? () => onOpen(search.found[0]) : null}
          />
        )}
      </header>
      <div className="pg-settings-body" aria-busy={!ready && !failed}>
        {failed && <LoadFailed what="Settings" error={failed.error} onRetry={failed.retry} />}
        {searching && ready && !search.found.length && (
          <NoMatches what="settings" onClear={() => search.onQuery("")}>
            Try another word, such as “password”, “billing” or “dark mode”.
          </NoMatches>
        )}
        {(searching ? ["Results"] : GROUPS).map((g) => {
          const items = searching ? search.found : pages.filter((p) => p.group === g);
          if (!items.length) return null;
          return (
            <section key={g} className="pg-settings-home-group" aria-label={searching ? "Matching settings" : g}>
              <h3>{searching ? `${items.length} matching ${items.length === 1 ? "page" : "pages"}` : g}</h3>
              <div className="pg-settings-grid">
                {items.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="pg-settings-tile"
                    data-hue={hueFor(p)}
                    onClick={() => onOpen(p)}
                  >
                    <span className="pg-settings-tile-icon" aria-hidden="true">
                      <p.icon size={18} />
                    </span>
                    <span>
                      <strong>{p.label}</strong>
                      <small>{p.description}</small>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ProfilePage({
  menu,
  page,
  onSaved,
}: {
  menu: MenuState;
  page: Page;
  onSaved: (p: Profile) => void;
}) {
  const f = useForm("profile", (d) => ({
    name: String(d.name ?? ""),
    timezone: (d.timezone as string | null) ?? "",
    signature: String(d.signature ?? ""),
    language: String(d.language ?? "en"),
  }));
  const zones = timezones(f.form?.timezone);
  return (
    <Frame
      menu={menu}
      page={page}
      save={{
        dirty: f.dirty,
        busy: f.busy,
        saved: f.done,
        error: f.error,
        onSave: () =>
          void f
            .save({ section: "profile", ...f.form })
            .then((d) => d && onSaved(d as unknown as Profile)),
      }}
      load={f.load}
    >
      {f.form && (
        <>
          <Card
            title="Identity"
            description="Shown to teammates, and to customers on your replies."
          >
            <div className="pg-settings-identity">
              <span
                className="pg-avatar"
                data-hue={hueOf(f.form.name)}
                aria-hidden="true"
              >
                {f.form.name
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((w) => w[0])
                  .join("")
                  .toUpperCase() || "?"}
              </span>
              <span className="pg-muted">
                Role: {String(f.extra?.role ?? "")}
              </span>
            </div>
            <Field label="Name">
              {(id) => (
                <input
                  id={id}
                  value={f.form!.name}
                  maxLength={80}
                  required
                  onChange={(e) =>
                    f.setForm({ ...f.form!, name: e.target.value })
                  }
                />
              )}
            </Field>
            <Field
              label="Timezone"
              hint="Used for your working hours. Times in the inbox follow your device."
            >
              {(id, hint) => (
                <select
                  id={id}
                  aria-describedby={hint}
                  value={f.form!.timezone}
                  onChange={(e) =>
                    f.setForm({ ...f.form!, timezone: e.target.value })
                  }
                >
                  <option value="">Your device&apos;s ({deviceZone()})</option>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Language" hint="The language you read and write in. Copilot translates customers' messages into it, and your replies from it.">
              {(id, hint) => (
                <select id={id} aria-describedby={hint} value={f.form!.language} onChange={(e) => f.setForm({ ...f.form!, language: e.target.value })}>
                  {TEAMMATE_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l) || l}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </Card>
          <Card
            title="Reply signature"
            description="Added to the end of every reply you send from the inbox. Not added to internal notes."
          >
            <Field
              label="Signature"
              hint="Up to 1,000 characters. Leave empty for none."
            >
              {(id, hint) => (
                <textarea
                  id={id}
                  aria-describedby={hint}
                  rows={4}
                  maxLength={1000}
                  value={f.form!.signature}
                  placeholder={"Best wishes,\nAda from the support team"}
                  onChange={(e) =>
                    f.setForm({ ...f.form!, signature: e.target.value })
                  }
                />
              )}
            </Field>
          </Card>
        </>
      )}
    </Frame>
  );
}

function NotificationsPage({
  menu,
  page,
  onSaved,
}: {
  menu: MenuState;
  page: Page;
  onSaved: (p: Profile) => void;
}) {
  const f = useForm("profile", (d) => ({
    ...((d.notifications as AlertPrefs) ?? { desktop: false, sound: false }),
  }));
  const [permission, setPermission] = useState(desktopPermission);
  return (
    <Frame
      menu={menu}
      page={page}
      save={{
        dirty: f.dirty,
        busy: f.busy,
        saved: f.done,
        error: f.error,
        onSave: () =>
          void f
            .save({ section: "notifications", notifications: f.form })
            .then((d) => d && onSaved(d as unknown as Profile)),
      }}
      load={f.load}
    >
      {f.form && (
        <Card
          title="When someone mentions you"
          description="Mentions and other notifications always appear under the bell. These add to it, and follow your account on every device you sign in on."
        >
          <label className="pg-settings-toggle">
            <input
              type="checkbox"
              checked={f.form.desktop}
              onChange={async (e) => {
                const on = e.target.checked;
                if (on && permission !== "granted")
                  setPermission(await askDesktopPermission());
                f.setForm({ ...f.form!, desktop: on });
              }}
            />
            <span>
              <strong>Desktop notifications</strong>
              <small className="pg-muted">
                Shown while Relay is in a background tab or window.
                {permission === "denied" &&
                  " Your browser is blocking them: allow notifications for this site first."}
                {permission === "unsupported" &&
                  " This browser can't show them."}
              </small>
            </span>
          </label>
          <label className="pg-settings-toggle">
            <input
              type="checkbox"
              checked={f.form.sound}
              onChange={(e) =>
                f.setForm({ ...f.form!, sound: e.target.checked })
              }
            />
            <span>
              <strong>Play a sound</strong>
              <small className="pg-muted">A short, soft chime.</small>
            </span>
          </label>
          <div>
            <button type="button" onClick={playChime}>
              Play the sound
            </button>
          </div>
        </Card>
      )}
    </Frame>
  );
}

function AppearancePage({
  menu,
  page,
  theme,
  onTheme,
}: {
  menu: MenuState;
  page: Page;
  theme: ThemeChoice;
  onTheme: (c: ThemeChoice) => void;
}) {
  const choices: [ThemeChoice, string, LucideIcon][] = [
    ["system", "System", Monitor],
    ["light", "Light", Sun],
    ["dark", "Dark", Moon],
  ];
  return (
    <Frame menu={menu} page={page}>
      <Card
        title="Theme"
        description="Applies at once, and is kept in this browser. System follows your device's light or dark setting."
      >
        <div
          className="pg-theme pg-settings-theme"
          role="radiogroup"
          aria-label="Theme"
        >
          {choices.map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={theme === value}
              onClick={() => onTheme(value)}
            >
              <Icon size={14} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
      </Card>
    </Frame>
  );
}

function GeneralPage({
  menu,
  page,
  onSaved,
}: {
  menu: MenuState;
  page: Page;
  onSaved: (name: string) => void;
}) {
  const f = useForm("general", (d) => ({
    name: String(d.name ?? ""),
    timezone: String(d.timezone ?? "UTC"),
    language: String(d.language ?? "en"),
  }));
  const counts = f.extra?.counts as
    { teammates: number; contacts: number; conversations: number } | undefined;
  const languages =
    f.form && !LANGUAGES.includes(f.form.language)
      ? [f.form.language, ...LANGUAGES]
      : LANGUAGES;
  return (
    <Frame
      menu={menu}
      page={page}
      save={{
        dirty: f.dirty,
        busy: f.busy,
        saved: f.done,
        error: f.error,
        onSave: () =>
          void f.save({ section: "general", ...f.form }).then((saved) => {
            if (saved) onSaved(String(saved.name ?? ""));
          }),
      }}
      load={f.load}
    >
      {counts && (
        <div className="pg-settings-stats">
          {(
            [
              ["Teammates", counts.teammates],
              ["Contacts", counts.contacts],
              ["Conversations", counts.conversations],
            ] as const
          ).map(([label, n]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{n.toLocaleString()}</strong>
            </div>
          ))}
        </div>
      )}
      {f.form && (
        <>
          <Card
            title="Workspace"
            description="Shown to teammates in the account menu."
          >
            <Field label="Workspace name">
              {(id) => (
                <input
                  id={id}
                  value={f.form!.name}
                  maxLength={80}
                  required
                  onChange={(e) =>
                    f.setForm({ ...f.form!, name: e.target.value })
                  }
                />
              )}
            </Field>
            <Field
              label="Workspace ID"
              hint="Fixed once a workspace is created."
            >
              {(id, hint) => (
                <input
                  id={id}
                  aria-describedby={hint}
                  value={String(f.extra?.id ?? "")}
                  readOnly
                  className="pg-mono"
                />
              )}
            </Field>
            <Field
              label="Timezone"
              hint="The clock your team works to, for office hours and reports."
            >
              {(id, hint) => (
                <select
                  id={id}
                  aria-describedby={hint}
                  value={f.form!.timezone}
                  onChange={(e) =>
                    f.setForm({ ...f.form!, timezone: e.target.value })
                  }
                >
                  {timezones(f.form!.timezone).map((z) => (
                    <option key={z} value={z}>
                      {z.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </Card>
          <Card
            title="Language"
            description="The language your team works in. Help centers and the messenger choose their own languages."
          >
            <Field label="Team language">
              {(id) => (
                <select
                  id={id}
                  value={f.form!.language}
                  onChange={(e) =>
                    f.setForm({ ...f.form!, language: e.target.value })
                  }
                >
                  {languages.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l)} ({l})
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </Card>
          {/* The paired test workspace (docs/TEST_WORKSPACE_PLAN.md): made, entered and watched here. */}
          <TestWorkspaceCard />
          {/* T2a: promoting a change back, or what has been promoted into this workspace. */}
          <PromoteCard />
        </>
      )}
    </Frame>
  );
}
