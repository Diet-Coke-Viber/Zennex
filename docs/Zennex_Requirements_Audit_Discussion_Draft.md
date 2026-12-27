# Zennex --- Requirements Audit (Discussion Draft)

## 1. App Vision

Zennex is a beautiful, browser-aware annex for storing tabs and
bookmarks users want to revisit later. It helps users clear browser tabs
and reduce clutter/resource usage without losing saved browsing context.

## 2. Core Requirements

### 2.1 Browser and Profile Awareness

-   Support multiple browsers, including Brave, Microsoft Edge, Firefox,
    and Google Chrome.
-   Recognize multiple profiles within the same browser.
-   Let users organize saved tabs by their originating browser and
    profile.
-   Preserve the source browser/profile identity when importing tabs.
-   When a saved tab is opened, launch it in its original browser
    profile---not the system default browser or whichever browser was
    most recently used.
-   Example: a tab imported from Brave Profile 1 must reopen in Brave
    Profile 1.

### 2.2 Importing Tabs and Groups

-   Allow users to import multiple open tabs from a browser/profile.
-   Import existing browser tab groups along with their tabs.
-   Preserve group membership and hierarchy during import; do not
    flatten grouped tabs into unrelated links.
-   Show imported groups as stacked collections rather than a cluttered
    flat list.
-   A group should display its name, source browser/profile, and tab
    count.
-   Users should be able to expand and collapse groups to view or hide
    their contents.

### 2.3 Editable Group Names and Browser Sync

-   Users must be able to rename imported groups inside Zennex.
-   The Zennex group name should become the preferred/authoritative
    name.
-   When the group is restored or reopened in its original
    browser/profile, the renamed title should be reflected there too.
-   Example: browser group "Group A" renamed to "Instagram" in Zennex
    should reopen in the browser as "Instagram."
-   Investigate and implement reliable browser-specific synchronization
    where supported; do not silently claim sync works if a browser API
    or integration cannot support it.

### 2.4 Stale-Tab Reminders

-   Track when a saved tab was last opened or revisited.
-   After a configurable or agreed long period of inactivity (example:
    3--4 months), show a brief in-app toast/reminder.
-   Example: "You haven't opened this tab in 120 days. Want to revisit
    it?"
-   Reminders must not automatically delete, move, ungroup, or otherwise
    modify tabs or groups.
-   Any cleanup or organization action must require an explicit user
    action.

### 2.5 Fast Capture from Webpages

-   Provide a dedicated Zennex button directly on webpages so the
    current tab can be saved with one click.
-   Avoid requiring right-click menus or multi-step "Add to Zennex"
    workflows.
-   Clicking the button should quickly capture the current page and
    place it into the appropriate Zennex collection/group with minimal
    interruption.
-   The implementation approach (likely browser extension or equivalent
    integration) is to be decided during technical planning.

### 2.6 Premium UI and Motion

-   The app must be aesthetically polished, modern, and pleasant to use.
-   Desired visual direction includes glassmorphism, contemporary
    styling, and smooth view transitions.
-   View transitions and animation are a high-priority requirement, not
    a decorative afterthought.
-   Group/tab stacking, expansion, and collapse should feel quick,
    fluid, and satisfying.
-   Avoid abrupt, clunky, or unnecessarily slow animations.
-   Keep the interface organized and visually calm even when many
    browsers, profiles, groups, and tabs are stored.

## 3. User Control and Safety

-   Zennex must not delete or reorganize saved content automatically.
-   Stale reminders are informational only.
-   Deletion, unstacking, or other destructive/organizational changes
    must happen only after explicit user action.
-   Preserve saved tabs and their source metadata during imports and app
    updates.

## 4. Example Organization

-   Brave --- Business --- Profile 1
-   Brave --- Marketing --- Profile 2
-   Chrome --- Marketing
    -   LinkedIn --- 10 tabs
    -   Instagram --- 4 tabs
    -   Facebook --- additional tabs
-   Edge --- Personal
-   Firefox --- Research

This is illustrative; the final organization model and naming should be
discussed.

## 5. Important Technical Risks to Investigate

-   Reliably identifying and launching a specific browser profile on
    Windows.
-   Importing existing browser tabs and native tab groups.
-   Syncing renamed groups back to native browser groups, since support
    may differ by browser.
-   Capturing the current webpage through a convenient browser-level
    button.
-   Keeping the app responsive with large collections of tabs and
    groups.
-   Tracking last-opened dates accurately across browser launches and
    Zennex launches.

## 6. Open Decisions --- Do Not Assume Yet

-   How tabs/groups are imported: manual import, browser extension, app
    integration, or a combination.
-   Whether Zennex should periodically detect and import newly opened
    tabs or only import on user command.
-   Whether users can create custom folders, nested groups, tags, or
    collections beyond imported browser groups.
-   Whether stale reminder timing is fixed or configurable, and whether
    reminders can be snoozed/dismissed.
-   Exact behavior for reopening a whole group versus opening one tab.
-   How Zennex handles tabs whose source browser/profile has been
    removed, renamed, or is unavailable.
-   Final UI layout, colors, typography, glass effects, and motion
    specifications.
-   Platform scope and technical stack.

## 7. OpenCode Instructions

-   Treat this document as a requirements audit and discussion baseline,
    not permission to begin implementation.
-   Do not create mockups, scaffold the app, or start coding until the
    user explicitly approves moving into implementation.
-   First inspect the environment and discuss/confirm unresolved
    decisions.
-   Do not invent missing requirements; ask concise questions when a
    decision materially affects implementation.
-   Before implementation, produce a technical plan explaining how the
    core browser/profile/group requirements will be achieved and what
    browser limitations exist.
-   Preserve the approved requirements and verify them with tests or
    practical checks as appropriate.
