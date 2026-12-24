import { forbidden, notFound, redirect } from 'next/navigation';

/**
 * The API could not give the page its data: a 5xx, or an answer the page has no meaning for. Next answers
 * HTTP 500 with the error page. The message is `api_<status>_<code>` only, never the API's error text.
 */
export class PageDataUnavailable extends Error {
  override name = 'PageDataUnavailable';
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`api_${status}_${code}`);
  }
}

/**
 * What a page does when the API did not return its data. The page answers with the API's own status,
 * so monitoring and the release gates see what really happened:
 *
 * - 404: the not-found page, HTTP 404 (an object of another workspace, or none, is a 404 at the API);
 * - 403: the access-denied notice, HTTP 403 (`forbidden()`, `(app)/forbidden.tsx`);
 * - 401: back to sign-in, as `requireMe` does (the session ended between the page's check and this call);
 * - anything else, a 5xx above all: an error, HTTP 500 and the error page. Never "no access".
 *
 * A failure to reach the API at all makes `api()` itself throw, which ends the same way (HTTP 500).
 */
export function failPage(result: { status: number; error?: { code: string } | null }): never {
  if (result.status === 404) notFound();
  if (result.status === 403) forbidden();
  if (result.status === 401) redirect('/sign-in');
  throw new PageDataUnavailable(result.status, result.error?.code ?? 'error');
}
