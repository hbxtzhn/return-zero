# Return Zero design system

This document defines the visual vocabulary, geometry, interaction behavior,
accessibility requirements, and review standard for Return Zero surfaces. It is
the source of truth for product chrome across the live canvas, web app, themes,
and frozen snapshots.

## 1. Scope and authority

- One token sheet supplies canvas chrome, web chrome, light and dark themes,
  and frozen snapshots.
- CSS files are real CSS, never templates—`${` is forbidden.
- Chrome consumes named tokens. Per-screen magic design values are forbidden.
- Structural literals remain legal: `0`, `1px`, `100%`, intrinsic dimensions,
  and component-local optical corrections.
- Document-rhythm `em` values form a named document subsystem. They are not
  chrome spacing tokens. They must continue to respond to document scaling.
- Vendored KaTeX and highlight.js styles are outside this design system.
- Every surface must satisfy the experience standard: real-browser visual and
  interaction review, keyboard and screen-reader verification,
  perceived-latency review, and designed error and recovery behavior.

## 2. Token sheet

`src/design/tokens.css` is the token sheet. Read and edit values there.

### 2.1 Required interpretations

- Base UI is `14px/1.55`.
- The label ladder is `10/11/12/13/14/17px`.
- Design weights are `500/600/700`. Weight `400` remains the base text weight,
  not a design-emphasis tier.
- Icon controls are `28px` for actions and `24px` for compact contexts.
- Control tiers are `28/36/44px`. Every control declares one tier.
- Radii are `6px` compact, `8px` standard, `10px` card, `12px` anchored,
  and `16px` conversational.
- Hover color transitions are `120ms ease`. Standard entrances are `120ms`;
  large or modal entrances are `160ms`.
- The keyboard focus ring is `2px` accent with `2px` offset. The field halo is
  `3px` at `14%` accent.
- Elevation has exactly three semantic levels: card, popover, modal.
- Anchored edge and gap are `14px` desktop and `8px` compact.
- Rail width is `224px`; panel padding is `12px 8px`; row block padding is
  `8px`; share-item padding is `8px 10px`.
- Layer names and their current ordering are normative.
- Success is a theme role named `--color-success`.

## 3. Geometry law

### 3.1 Controls

- Controls in the same tier have the same used height.
- Content, border, and padding fit inside the declared height.
- Icon-only action controls use `28px`. Compact icon controls use `24px`.
- Hover and active states never move perceived geometry. Feedback uses color,
  border, opacity, or tint only.
- A circular send button may use a scale transform for active feedback. It is
  the sole exception. The transform must not affect layout.

### 3.2 Focus

- A keyboard focus ring appears only under `:focus-visible`.
- Pointer focus must not summon a keyboard ring.
- `:focus-within` may emphasize a field or composite container.
- Container emphasis must not impersonate the keyboard ring. It may use the
  field halo, border color, or surface tint.
- Keyboard focus remains visible through every open, close, and nested-surface
  transition. Closing a transient surface restores focus to its trigger.

### 3.3 Anchored surfaces

- One anchoring engine positions every anchored transient surface.
- Every anchored surface consumes `--surface-edge` and `--surface-gap`.
- The engine measures the trigger, the rendered surface, and the viewport,
  then flips and clamps at every edge.
- Assumed-size guessing is forbidden. Hard-coded proxy bounds are forbidden.
- Repositioning follows opening, resize, and any content change that alters the
  measured surface.
- Trigger-relative placement is the default. A different anchor requires a
  named product behavior, not local positioning arithmetic.

## 4. Product behavior

These interaction rules apply wherever the corresponding surface is present.

### 4.1 App entry

- An address that names a document opens that document; a `#card=<node>`
  fragment on it then brings that card to the front. Every other address is
  home: the knowledge graph of all stored documents. Show the persistent
  blank-canvas entry when no document is stored. The toolbar brand mark and
  unmodified `M` (ignored while typing) return to the graph.
- Static web setup requires explicit confirmation for the selected model. Server BYOK uses the active endpoint, model and required key. Hide the extra setup button once ready.
- Preserve all three entry paths: ask, file, and URL, on one start card with a
  single field. File launches directly (the open-file control or a drop). The
  field reads its text as a question, a lone URL, or a long document; the hint
  line and the primary button name that reading, and the hint always offers
  "改为提问" when the text was read as a link or a document.
- Move focus deliberately when the entry surface changes. Do not rely on DOM
  order or browser defaults to choose the next focus target.

### 4.2 Rail and toolbar

- The rail is an overlay and starts closed. Its open state is not persisted.
- The toolbar and unmodified `S` toggle the rail. Escape closes it while active,
  and `aria-expanded` reflects its state.
- Order toolbar groups by task: navigation, view, layout,
  sharing/preferences, activity.
- Hide unavailable groups. A separator is hidden with its group.

### 4.3 Settings and transient surfaces

- Settings is an anchored, non-modal popover positioned relative to its trigger
  by the common measure-then-clamp anchoring engine.
- Settings consumes the shared edge and gap tokens and repositions after opening,
  resizing, or a content-size change.
- Outside click and Escape close the topmost transient surface. Nested surfaces
  close before their parent.
- Closing a transient surface restores focus to the trigger that opened it.
- Persist settings as they change. Show theme and language immediately while the typography panel loads. Keep one global size slider on the web. MCP and snapshots retain the size stepper. Native PDF views use their own zoom.
- Keep branch recaps separate from the original text. Confirm before publishing an ordinary note. Show references for supplied material separately from library recommendations. Keep follow-up questions collapsed until opened.
- Keep the fork icon beside zoom. Arrange canvas (`T`) preserves the reading scale and the active card. Fit all (`Shift+1`) is a separate action. New answers use nearby space and reveal their opening once.
- In a question field, Enter asks, Shift+Enter starts a line and Alt+Enter saves a note. In a note editor, Enter saves. Input method composition never submits.
- Use the card header for card and branch folding. Offer descendant folding in the menu when children exist. Reserve Ctrl/Cmd+Enter for asking in both docked note states.

### 4.4 Reading

- Keep both panes legible. The active pane carries the composer. The inactive pane uses a 10% veil that lifts on hover. Keep each draft and caret with its source for the lifetime of the open document.
- Preserve the visible passage when switching surfaces. A return cue may briefly mark a visible passage. Wheel, pointer, touch, selection and keyboard input take priority over automatic positioning.
- Reuse the pane title for the outline when at least three usable headings remain. Show embedded PDF bookmarks in the PDF toolbar. Keep the main text measure separate from wide technical content.
- Put temporary code, table and formula views in a dismissible dialog. Preserve the source node and offsets for code selections. Keep controls out of stored text and never send content on expansion.

### 4.5 Streaming follow

- Preserve scroll position when the user has moved away from the streaming tail.
- Follow the tail while the viewport remains within a small threshold of it.
- Scroll, pointer, or keyboard input disengages following.
- The activity control re-engages following and moves to the active tail.

### 4.6 Selection bar

- Accept selections from one answered document at a time and preserve the
  selection highlight while the bar is active.
- Provide an explicit keyboard-only invocation path.
- Enter submits, Escape closes, and number shortcuts work when the input is
  empty.
- Position the bar with the common anchoring engine.
- Failure copy explains what happened and how the user can recover.

## 5. Optical corrections

Component-local optical corrections are legitimate structural literals.

Any value that deviates from a token must carry an inline comment that uses the
word `optical` and names the surface it serves. Example:

```css
/* optical: rail row icon baseline */
transform: translateY(.5px);
```

The correction must be local. It must not create a competing design scale or
be promoted to a global token without a repeated semantic role.

Screenshot review is the arbiter. Grep purity is not. A token-complete surface
that looks misaligned is unfinished; an explicitly documented optical correction
that survives screenshot review is compliant.

## 6. Review and enforcement

- New chrome values must resolve to this sheet or qualify as documented
  structural or optical literals.
- Light and dark modes use the same semantic token names.
- Frozen output remains self-contained. Tokens introduce no external asset,
  stylesheet, preprocessing, or runtime fetch.
- Behavior changes require a deliberate design-system amendment. Existing code
  does not override this document by accident.
- Surface completion requires browser review, keyboard and screen-reader review,
  perceived-latency review, and designed failure recovery.
- Extend this design system only by naming a new semantic role. Do not reopen
  settled values through component-local invention.
