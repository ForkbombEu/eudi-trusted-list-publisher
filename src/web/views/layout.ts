/**
 * Page layout shared by every HTML page (DESIGN.md §8 Page chrome pattern).
 *
 * A page opens with the indigo hero band, which carries the page title, then
 * follows with one or more page sections on the lavender wash. `htmlPage()` in
 * the server supplies the banner, topbar and footer around them.
 */

export interface PageHero {
  /** Page title as HTML. Callers escape any user-supplied text. */
  title: string;
  /** One or two description paragraphs as HTML, each wrapped in `<p>`. */
  description?: string;
  /** Meta line under the intro as HTML: chips, versions, dates. */
  meta?: string;
  /** Buttons for the action row: `btn-lg btn-on-primary`, then `btn-lg btn-outline-on-primary`. */
  actions?: string;
}

export function pageHero(hero: PageHero): string {
  const description = hero.description
    ? `
      <div class="section-intro-description">${hero.description}</div>`
    : "";
  const meta = hero.meta
    ? `
    <div class="hero-meta">${hero.meta}</div>`
    : "";
  const actions = hero.actions
    ? `
    <div class="action-row">${hero.actions}</div>`
    : "";
  return `
<section class="hero-band" aria-labelledby="page-title">
  <div class="container">
    <header class="section-intro">
      <div class="section-intro-heading">
        <h1 class="section-intro-title" id="page-title">${hero.title}</h1>
      </div>${description}
    </header>${meta}${actions}
  </div>
</section>`;
}

export interface PageSectionOptions {
  /** Sets the section apart on white instead of the lavender wash. */
  white?: boolean;
}

export function pageSection(
  content: string,
  options: PageSectionOptions = {},
): string {
  const tone = options.white ? " page-section-white" : "";
  return `
<section class="page-section${tone}">
  <div class="container">
${content}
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
