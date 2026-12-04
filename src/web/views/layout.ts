/**
 * Page layout shared by every HTML page (DESIGN.md §8 Page chrome pattern).
 *
 * A page opens with the indigo hero band, which says what the page does, then
 * follows with one or more page sections on the lavender wash. `htmlPage()` in
 * the server supplies the banner, topbar and footer around them.
 */

/** One flow card: the page's input, its check or its output. */
export interface HeroFlowStep {
  /** A 24px Lucide icon as inline SVG, from `icons.ts`. */
  icon: string;
  title: string;
  /** Formats, protocols or standards, joined by ` · `. */
  detail: string;
  /**
   * Tints the icon tile and the detail line in a brand role's colours
   * (DESIGN.md §8); without one they are lavender and indigo.
   */
  role?: "wallet" | "issuer" | "verifier" | "credential";
}

/** One column of the fact strip. */
export interface HeroFact {
  term: string;
  /** The fact as HTML, e.g. a chip. */
  detail: string;
}

export interface PageHero {
  /** Page title as HTML. Callers escape any user-supplied text. */
  title: string;
  /** One or two description paragraphs as HTML, each wrapped in `<p>`. */
  description?: string;
  /** Buttons for the action row: `btn-lg btn-on-primary`, then `btn-lg btn-outline-on-primary`. */
  actions?: string;
  /**
   * Meta line as HTML: licence, version, last update; versions take `.data`.
   * A block, so it can hold an inline control such as the version picker.
   */
  meta?: string;
  /** Flow cards beside the intro; landing pages only. */
  flow?: readonly HeroFlowStep[];
  /** Fact strip under the band: two to four facts. */
  facts?: readonly HeroFact[];
}

export function pageHero(hero: PageHero): string {
  const description = hero.description
    ? `
      <div class="section-intro-description">${hero.description}</div>`
    : "";
  const actions = hero.actions
    ? `
    <div class="action-row">${hero.actions}</div>`
    : "";
  const meta = hero.meta
    ? `
    <div class="hero-meta">${hero.meta}</div>`
    : "";
  const intro = `
    <header class="section-intro">
      <div class="section-intro-heading">
        <h1 class="section-intro-title" id="page-title">${hero.title}</h1>
      </div>${description}
    </header>${actions}${meta}`;
  const body = hero.flow?.length
    ? `
    <div class="hero-grid">
      <div>${intro}
      </div>
      <ol class="hero-flow" aria-label="How it works">${hero.flow
        .map(
          (step) => `
        <li${step.role ? ` class="hero-flow-${step.role}"` : ""}>
          <span class="hero-flow-icon" aria-hidden="true">${step.icon}</span>
          <div>
            <p class="hero-flow-title">${step.title}</p>
            <p class="hero-flow-detail">${step.detail}</p>
          </div>
        </li>`,
        )
        .join("")}
      </ol>
    </div>`
    : intro;
  const facts = hero.facts?.length
    ? `
    <dl class="hero-facts">${hero.facts
      .map(
        (fact) => `
      <div><dt>${fact.term}</dt><dd>${fact.detail}</dd></div>`,
      )
      .join("")}
    </dl>`
    : "";
  return `
<section class="hero-band" aria-labelledby="page-title">
  <div class="container">${body}${facts}
  </div>
</section>`;
}

/** A section intro (DESIGN.md §8 Section intro pattern). */
export interface SectionIntro {
  /** Section title as HTML, without a trailing colon. */
  title: string;
  /** One or two paragraphs as HTML, each wrapped in `<p>`. */
  description?: string;
  /** A count chip or a "See all ↗" link at the end of the title row. */
  aside?: string;
}

export interface PageSectionOptions {
  /** Sets the section apart on white instead of the lavender wash. */
  white?: boolean;
  /** Anchor id, so a link or the contents bar can target the section. */
  id?: string;
  /** Opens the section with a section intro. */
  intro?: SectionIntro;
  /** Long pages only: a `#` heading anchor after the intro title (needs `id`). */
  headingAnchor?: boolean;
}

export function pageSection(
  content: string,
  options: PageSectionOptions = {},
): string {
  const tone = options.white ? " page-section-white" : "";
  const id = options.id ? ` id="${options.id}"` : "";
  const titleId = options.id ? `${options.id}-title` : undefined;
  const labelledBy =
    options.intro && titleId ? ` aria-labelledby="${titleId}"` : "";
  return `
<section class="page-section${tone}"${id}${labelledBy}>
  <div class="container">${options.intro ? sectionIntroHtml(options.intro, options.id, options.headingAnchor === true) : ""}
${content}
  </div>
</section>`;
}

function sectionIntroHtml(
  intro: SectionIntro,
  id: string | undefined,
  headingAnchor: boolean,
): string {
  const titleId = id ? ` id="${id}-title"` : "";
  const anchor =
    id && headingAnchor
      ? `<a class="heading-anchor" href="#${id}" aria-label="Link to this section">#</a>`
      : "";
  const description = intro.description
    ? `
      <div class="section-intro-description">${intro.description}</div>`
    : "";
  return `
    <header class="section-intro">
      <div class="section-intro-heading">
        <h2 class="section-intro-title"${titleId}>${intro.title}${anchor}</h2>${intro.aside ?? ""}
      </div>${description}
    </header>`;
}

/** A count chip for a section intro's title row. */
export function countChip(count: number): string {
  return `<span class="count-chip">${count}</span>`;
}

/**
 * The contents bar of a long page (DESIGN.md §12 Long page): one pill per
 * section, in page order, labelled with the section's title.
 */
export function pageToc(
  entries: readonly { id: string; title: string }[],
): string {
  return `
<nav class="page-toc" aria-label="On this page">
  <div class="container">
    <span class="page-toc-label">On this page:</span>${entries
      .map(
        (entry) => `
    <a href="#${entry.id}">${entry.title}</a>`,
      )
      .join("")}
  </div>
</nav>`;
}

/**
 * The closing call to action of a long page: a white section, a section intro
 * on the left and the hero's actions on the right as `btn-primary` and
 * `btn-outline`.
 */
export function ctaBand(intro: SectionIntro, actions: string): string {
  return `
<section class="page-section page-section-white" aria-labelledby="cta-title">
  <div class="container cta-band">
    <header class="section-intro">
      <div class="section-intro-heading">
        <h2 class="section-intro-title" id="cta-title">${intro.title}</h2>
      </div>${
        intro.description
          ? `
      <div class="section-intro-description">${intro.description}</div>`
          : ""
      }
    </header>
    <div class="action-row">${actions}</div>
  </div>
</section>`;
}

/**
 * A card's own title row (DESIGN.md §8): a sub-heading, an optional chip or
 * badge at the end, and a hairline under it. The heading is passed as HTML so
 * a caller can keep its own heading level.
 */
export function panelHead(heading: string, aside = ""): string {
  return `<header class="panel-head">${heading}${aside}</header>`;
}
