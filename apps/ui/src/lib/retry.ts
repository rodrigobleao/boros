export interface RetryDeps {
  confirm: (question: string) => boolean;
  request: (method: string, path: string) => Promise<unknown>;
}

/**
 * Ask the user, then have the heart retry a blocked card. Resolves false when the user cancels; rejects with the
 * heart's error when the request fails.
 */
export async function retryCard(project: string, cardId: string, deps: RetryDeps): Promise<boolean> {
  if (!deps.confirm(`Retry ${cardId} from its existing branch?`)) return false;
  await deps.request("POST", `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(cardId)}/retry`);
  return true;
}
