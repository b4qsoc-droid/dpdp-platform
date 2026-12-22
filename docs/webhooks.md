# Receiving signed webhooks

For developers who receive events from the platform. What is sent and when is in `docs/events.md`
section 5; the endpoint API is in `docs/openapi.yaml` (tag `integrations`).

## What you receive

A `POST` with a JSON body (the event envelope) and four headers:

| Header              | Value                                                                   |
| ------------------- | ----------------------------------------------------------------------- |
| `X-DPDP-Event-Id`   | The event id (also `id` in the body). Identical on every retry.         |
| `X-DPDP-Event-Type` | For example `consent.withdrawn`.                                        |
| `X-DPDP-Timestamp`  | Unix seconds when this attempt was signed. A retry carries a new value. |
| `X-DPDP-Signature`  | `v1=<hex>`. During a secret rotation: `v1=<hex>,v1=<hex>`.              |

The body holds identifiers and enum values only (no names, contact details or free text). If you need more,
call the API with your own credentials.

## Verify every request

1. Read the raw body bytes **before** parsing JSON. Re-serialised JSON will not match.
2. Reject the request if `X-DPDP-Timestamp` is not an integer or differs from your clock by more than
   **5 minutes** (replay protection).
3. Compute `HMAC-SHA-256(signing_secret, timestamp + "." + raw_body)` as lower-case hex.
4. Accept if it equals **any** `v1=` value in the header, compared in constant time. During a rotation the
   header carries one value per valid secret, so a receiver that has switched to the new secret and one that
   still has the old one both verify.
5. **De-duplicate on `X-DPDP-Event-Id`.** Delivery is at-least-once: a retry, a redelivery you asked for, or
   a crash after you answered can send the same event again. Store processed ids (keep them for at least
   the 24 hours retries can span) and answer `2xx` again for a repeat without acting twice.
6. Answer `2xx` quickly (the platform waits 10 seconds) and do the work afterwards.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, headers, rawBody, now = Math.floor(Date.now() / 1000)) {
  const timestamp = headers['x-dpdp-timestamp'];
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return headers['x-dpdp-signature'].split(',').some((part) => {
    const given = part.trim().startsWith('v1=') ? part.trim().slice(3) : '';
    return (
      given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
    );
  });
}
```

The same recipe is `verifySignature` in `packages/webhooks/src/signing.ts`, and the worker tests check real
deliveries against it.

## Secrets

- The signing secret is shown **once**, when you create the endpoint or rotate it. Store it like a password.
- `POST /webhooks/{id}/rotate-secret` returns a new secret. For 24 hours deliveries are signed with both, so
  you can deploy the new secret without dropping events. After that only the new one signs.

## Failures and retries

| Your answer                           | What happens                                                    |
| ------------------------------------- | --------------------------------------------------------------- |
| `2xx`                                 | Delivered.                                                      |
| Timeout (10 s), connection error, 5xx | Retried with exponential backoff.                               |
| `408`, `429`                          | Retried. `Retry-After` is honoured as a minimum (at most 24 h). |
| Any other `4xx`                       | Final failure, no retry.                                        |
| `3xx`                                 | Final failure. Redirects are never followed.                    |

There are 8 attempts in all, about 30 s, 2 min, 10 min, 30 min, 2 h, 6 h and 14 h apart (about 22 h 40 min). After the last one the
delivery is `DEAD_LETTERED`; it stays in the log (`GET /webhooks/{id}/deliveries`) and
`POST /webhooks/deliveries/{id}/redeliver` starts a new series. After **50** deliveries in a row end in
failure the endpoint is disabled and your workspace administrators are notified; re-enable it with
`PATCH /webhooks/{id}` `{"status":"ACTIVE"}`.

## Requirements for your endpoint

- HTTPS with a certificate that validates for the host name.
- A host that resolves to a public address. Private, loopback, link-local, carrier-grade NAT, cloud
  metadata and similar addresses are refused when the endpoint is created and again before every delivery.
- `consent.withdrawn` is authoritative: stop processing for that purpose when you receive it.
