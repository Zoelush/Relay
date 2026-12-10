import { SHORTCUTS } from "./commands";
import { Card, Frame, type MenuState, type Page } from "./settings-ui";

/**
 * Settings › Inbox › Customizations (December 2026), after Intercom's page: how the inbox works for
 * you. For now it shows the inbox's keyboard shortcuts — the same list as the shortcut sheet (`?`),
 * `SHORTCUTS` in agent/commands.tsx, so the two never disagree — grouped as Intercom groups them.
 * The composer's controls join it later (docs/SETTINGS_PLAN.md, "Settings › Inbox").
 */
const MOVING = new Set(["J / K", "Shift N", "/", "⌘ K", "?", "Esc", "I"]);
const GROUPS: [string, string, (keys: string) => boolean][] = [
  ["Moving around", "Find your way through the inbox without the mouse.", (k) => MOVING.has(k)],
  ["Conversation", "Act on the conversation that's open.", (k) => !MOVING.has(k)],
];

export function CustomizationsPage({ menu, page }: { menu: MenuState; page: Page }) {
  return (
    <Frame menu={menu} page={page}>
      <div className="pg-messenger-tabs" role="tablist" aria-label="Customizations">
        <button type="button" role="tab" id="customizations-tab-shortcuts" aria-selected aria-controls="customizations-panel">
          Keyboard shortcuts
        </button>
      </div>
      <div role="tabpanel" id="customizations-panel" aria-labelledby="customizations-tab-shortcuts" className="pg-settings-tabpanel">
        {GROUPS.map(([title, description, has]) => (
          <Card key={title} title={title} description={description}>
            <dl className="pg-shortcuts pg-settings-shortcuts" aria-label={`${title} shortcuts`}>
              {SHORTCUTS.filter(([keys]) => has(keys)).map(([keys, action]) => (
                <div key={keys}>
                  <dt>{action}</dt>
                  <dd>
                    <kbd>{keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        ))}
        <p className="pg-muted pg-settings-small">
          Press <kbd>?</kbd> anywhere in the inbox to see these. Shortcuts never fire while you&apos;re typing.
        </p>
      </div>
    </Frame>
  );
}
