/** Replies on a step of a recording (Diskusi), as the API returns them. */
export const COMMENT_MAX_LENGTH = 2000;

export interface StepComment {
  id: string;
  /** Step index in the player timeline, 0-based like the keys of `annotations`. */
  index: number;
  /** Email of the author; null when the account no longer exists. */
  author: string | null;
  at: string;
  text: string;
  /** Emails mentioned in the text, for highlighting. */
  mentions: string[];
  canDelete: boolean;
}

export interface Discussion {
  items: StepComment[];
  /** Emails this viewer may mention. */
  people: string[];
}
