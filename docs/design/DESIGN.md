---
version: alpha
name: JellyMind
description: Dark, cinematic streaming interface where artwork leads and one violet accent marks everything AI-generated.
colors:
  primary: "#3FE0C5"
  on-primary: "#06231F"
  secondary: "#A48CFF"
  on-secondary: "#150B3A"
  background: "#0A0C10"
  surface: "#12151C"
  surface-raised: "#1A1E28"
  surface-overlay: "#232836"
  outline: "#2C3242"
  text: "#F3F5F9"
  text-secondary: "#A6AEBF"
  text-muted: "#7F879B"
  success: "#4ADE80"
  warning: "#FBBF24"
  error: "#F87171"
typography:
  display-hero:
    fontFamily: Manrope
    fontSize: 56px
    fontWeight: 800
    lineHeight: 1.05
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Manrope
    fontSize: 32px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Manrope
    fontSize: 22px
    fontWeight: 700
    lineHeight: 1.2
  title:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.3
  body-lg:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.55
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: 0.04em
rounded:
  sm: 4px
  md: 8px
  lg: 12px
  xl: 20px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  2xl: 48px
  3xl: 64px
  card-gap: 12px
  row-gap: 40px
  page-gutter: 48px
motion:
  fast:
    duration: 120ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  base:
    duration: 200ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  slow:
    duration: 320ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
components:
  nav-bar:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.title}"
    height: 64px
  prompt-bar:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.full}"
    height: 44px
    padding: 0px 16px
  prompt-bar-focused:
    backgroundColor: "{colors.surface-overlay}"
    textColor: "{colors.text}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    height: 44px
    padding: 0px 24px
  button-primary-hover:
    backgroundColor: "#62EAD3"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.surface-overlay}"
    textColor: "{colors.text}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    height: 44px
    padding: 0px 24px
  chip:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.full}"
    height: 32px
    padding: 0px 12px
  chip-selected:
    backgroundColor: "{colors.text}"
    textColor: "{colors.background}"
  chip-ai:
    backgroundColor: "#211A3D"
    textColor: "{colors.secondary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.full}"
    height: 32px
    padding: 0px 12px
  card-poster:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    width: 176px
    height: 264px
  card-landscape:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    width: 304px
    height: 171px
  progress-track:
    backgroundColor: "{colors.outline}"
    rounded: "{rounded.full}"
    height: 4px
  progress-fill:
    backgroundColor: "{colors.primary}"
    rounded: "{rounded.full}"
    height: 4px
  row-title:
    textColor: "{colors.text}"
    typography: "{typography.headline-md}"
  row-reason:
    textColor: "{colors.text-muted}"
    typography: "{typography.body-md}"
  toast:
    backgroundColor: "{colors.surface-overlay}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
    rounded: "{rounded.lg}"
    padding: 12px 16px
  status-ok:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.success}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: 4px 8px
  status-working:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.warning}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: 4px 8px
  status-failed:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.error}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: 4px 8px
---

## Overview

JellyMind is a personal streaming app for a Jellyfin media library. It uses the layout people
already know from streaming services: a large hero at the top and horizontal rows of artwork
below. What is different is that a prompt bar is always present, and rows are chosen and named by
the app for this viewer and this library.

The feel is a dark room with a lit screen. Artwork supplies the colour. The interface stays
near-black and quiet so posters and stills carry the page. The mood is calm and confident, never
loud or gamified.

## Colors

- **Background (#0A0C10)** is the page. Surfaces step up in three levels (surface, surface-raised,
  surface-overlay) for cards, inputs and floating panels.
- **Primary teal (#3FE0C5)** means "act": the Play button, progress bars, focus rings, the active
  navigation item. Text on teal is the dark on-primary colour.
- **Secondary violet (#A48CFF)** means "the app worked this out": AI-named rows, the spark icon,
  plan chips, the listening waveform, match reasons. Never use violet for ordinary buttons or
  decoration. If something is violet, a model produced it.
- **Text** has three levels: text for titles, text-secondary for metadata, text-muted for reasons
  and captions.
- Success, warning and error appear only in status messages and settings.
- No brand red, and no purple-to-blue gradient.

## Typography

Manrope for display and headings, Inter for everything else. Hero titles are large and tight. Row
titles use headline-md with a muted reason line beneath in body-md. Labels are small, semi-bold and
slightly tracked. Sentence case everywhere, including buttons and row titles.

On a television, scale all type by 1.5 and never go below 24px.

## Layout

- Desktop pages have a 48px gutter. Rows bleed off the right edge to show there is more.
- The top navigation bar is 64px, transparent over the hero and solid once scrolled.
- Rows are 40px apart, cards 12px apart. Spacing follows a 4px grid.
- Poster cards are 2:3. Landscape cards are 16:9 and are used wherever progress is shown.
- The hero takes about 70% of the first viewport, with a gradient from the background colour on
  the left and bottom so text stays readable over the image.
- Mobile uses a 16px gutter and a bottom tab bar. Television keeps a 5% safe margin on every edge.

## Elevation & Depth

Depth comes from surface colour steps, not heavy shadows. Floating panels (the prompt overlay, the
card preview, menus) use surface-overlay with a 1px outline and one soft, large shadow. Overlays
sit on a dark scrim over the page. Text over artwork always sits on a gradient, never on a bare
image.

## Shapes

Cards and buttons have 8px corners. Panels and dialogs have 12px or 20px. Chips, the prompt bar
and avatars are fully rounded. Icons are simple outlined strokes at 1.5px.

## Motion

Short and quiet. Hover and focus changes take 120ms. Cards scale to 1.05 on hover or focus in
200ms. Panels and overlays fade and rise 8px in 320ms. Rows scroll with easing, never with a
bounce. Respect reduced-motion settings by replacing movement with fades.

## Voice & Content Strategy

Plain and specific, like a friend who knows the library. Row titles are short and say what is in
the row. Every personalised row has a one-line reason, for example "Because you watched The Long
Orbit" or "Grouped by JellyMind from your library". Buttons are verbs: Play, Resume, Start over,
Add to list. Time is given the way people say it: "42 min left", "3 days ago". No exclamation
marks, no "AI-powered", no emoji.

## Components

- **Prompt bar.** Pill-shaped input in the navigation bar with a spark icon on the left and a
  microphone button on the right. Placeholder: "Ask for anything to watch". When focused it grows
  into an overlay panel.
- **Poster card.** 2:3 artwork, no text by default. On hover or focus it scales up and shows title,
  year, runtime and a match reason.
- **Landscape card.** 16:9 still with the title beneath, a progress bar along the bottom edge of
  the image, and time left.
- **Row header.** Title, optional violet spark icon when the row is AI-named, muted reason line,
  and a "See all" link on the right.
- **Chips.** Neutral chips for filters and genres, a filled light chip when selected, and violet
  AI chips for the parts of a prompt the app interpreted. AI chips have a small remove button.
- **Buttons.** Teal primary for the single main action on a screen, dark secondary for the rest,
  and round icon buttons for player controls.
- **Focus ring.** 2px teal outline with a 2px offset on any focused element. It must be clearly
  visible from across a room.
- **Toast.** Small floating message at the bottom centre with one optional action such as Undo.

## Do's and Don'ts

- Do let artwork provide the colour and keep the interface neutral.
- Do give every personalised row a reason line.
- Do keep exactly one teal primary button per screen.
- Do show loading as skeleton shapes in the final layout.
- Don't use violet for anything that is not AI-generated.
- Don't put text directly on artwork without a gradient behind it.
- Don't use real film posters, studio logos or recognisable actors in mockups; use abstract
  cinematic placeholder artwork.
- Don't use red as an accent, and don't copy the branding of any existing streaming service.
