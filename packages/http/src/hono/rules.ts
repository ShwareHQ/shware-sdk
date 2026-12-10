import { RegExpRouter } from 'hono/router/reg-exp-router';
import { SmartRouter } from 'hono/router/smart-router';
import { TrieRouter } from 'hono/router/trie-router';

/** A `*` with more than a `/` after it in its segment, such as `/files/*.pdf`. */
const MID_SEGMENT_WILDCARD = /\*[^/]/;

/**
 * Whether the installed hono treats a `*` inside a segment as a wildcard. Hono 4 does
 * (`/files/*.pdf` matches `/files/a.pdf`); hono 5 does not, and the pattern then matches nothing.
 */
const midSegmentWildcards = (() => {
  // The same router the middlewares build, so the answer is theirs.
  const router = new SmartRouter<true>({ routers: [new RegExpRouter(), new TrieRouter()] });
  router.add('GET', '/a*b', true);
  return router.match('GET', '/axb')[0].length > 0;
})();

/**
 * Throws for a rule path the installed hono would silently never match: a `*` inside a segment
 * under hono 5. For `authorizer` such a rule would leave its routes unprotected, so it fails when the
 * middleware is created, not on a request. Use a parameter with a pattern instead, such as
 * `/files/:name{.+\.pdf}`.
 */
export function assertRulePath(middleware: string, path: string): void {
  if (midSegmentWildcards || !MID_SEGMENT_WILDCARD.test(path)) return;
  throw new Error(
    `${middleware}: the rule "${path}" has a "*" inside a path segment, which hono 5 no longer ` +
      'treats as a wildcard, so it would match nothing. Use a parameter with a pattern instead, ' +
      'such as "/files/:name{.+\\.pdf}".'
  );
}
