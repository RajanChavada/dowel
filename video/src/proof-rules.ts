/** The layout rules, as numbers. Nothing here loads a capture, so any film or card can assert against them. */
export const RULES = {
  /** The smallest a card's lead number may be set, in px on the 1600x900 canvas. */
  hero: 160,
  /** The film's lead number, in px on the 1920x1080 frame: beside the open terminal, and alone. */
  filmHero: {min: 240, max: 320},
  /** Rows of terminal one card or one beat may show, and the smallest type they may be set in. */
  proof: {rows: 3, card: 48, film: 56},
} as const;
