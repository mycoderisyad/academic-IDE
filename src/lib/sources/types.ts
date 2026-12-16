import type { NewSource } from "../db";

/** A paper or page found by a provider, before its full text is fetched. */
export interface SourceCandidate {
  provider: string;
  /** Provider-specific id used to fetch the full text. */
  ref: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  url: string | null;
  license: string | null;
  container: string | null;
  abstract: string | null;
}

export interface SearchPage {
  total: number;
  candidates: SourceCandidate[];
  /** Opaque cursor for the next page, or null when there is none. */
  next: string | null;
}

/**
 * Providers only collect material. All reasoning over what they return is
 * done by Savant with the full text in context.
 */
export interface SourceProvider {
  id: string;
  label: string;
  /** False when the provider needs an API key that is not configured. */
  available(): boolean;
  search(query: string, options?: { cursor?: string | null; pageSize?: number }): Promise<SearchPage>;
  fetch(candidate: SourceCandidate): Promise<NewSource | null>;
}
