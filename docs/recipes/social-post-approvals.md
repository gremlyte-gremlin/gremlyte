# Social-post approvals

Have an agent draft a post and push it to Gremlyte. A human reviews the caption and media, then approves or rejects it in **Approvals**. Publish only after approval.

## Set up the source

In **Settings → Agents → Add agent → Advanced → Custom key**, create a key with **Approvals** enabled and save its token. Send requests to `POST /api/ingest/approvals` with that token in the `Authorization: Bearer` header. Use a stable `externalId` for each draft and a new ID for a different post.

Under **Advanced: approval callback**, enter a URL such as `https://publisher.example/drafts/{id}/{action}`. Gremlyte sends a POST with `{id}` replaced by the draft ID and `{action}` by `approve` or `reject`. The JSON body includes `id`, `action`, and `reason`. If your service requires authentication, set its bearer in **Callback bearer**. Use a fixed host and keep placeholders in the path.

**Callback timeout (seconds)** defaults to 5 and accepts 5–300. Raise it if the callback publishes before replying. The callback should publish only on `approve` and return a non-2xx status if delivery fails. A timeout is not proof that nothing happened: check the publisher before retrying. If the agent publishes after polling for a dashboard decision instead, leave the callback unset to avoid publishing twice.

## Push the draft and report outcomes

Set `GREMLYTE_URL` to the dashboard origin and `GREMLYTE_TOKEN` to the source token. This Python example uses `requests`; it submits a draft but does not publish it:

```python
import os
import requests

url = os.environ['GREMLYTE_URL'].rstrip('/') + '/api/ingest/approvals'
headers = {'Authorization': 'Bearer ' + os.environ['GREMLYTE_TOKEN']}

draft = {
    'externalId': 'launch-post-001',
    'kind': 'social_post',
    'title': 'Review the launch announcement',
    'body': 'Our new collection is live. Take a look!',
    'fields': {'platform': 'instagram'},
    'media': [{'url': 'https://assets.example/launch.jpg', 'alt': 'Launch artwork'}],
    'sideEffect': 'external',
    'confirmText': 'Publish this post to the public account?',
}


def push(state='pending', result=None):
    payload = {**draft, 'state': state}
    if result is not None:
        payload['result'] = result
    response = requests.post(url, json=payload, headers=headers, timeout=10)
    response.raise_for_status()
    return response.json()


push()
# In your publisher, after actual success: push('approved', 'Published successfully')
# After actual failure: push('failed', 'Publishing service rejected the post')
```

Re-post the same `externalId` and draft when the publishing status changes: send `state: "approved"` with a `result` once posted, or `state: "failed"` when publishing fails. Source-reported states are operational updates, not human decisions. If polling instead of using a callback, use [approval check-back](../connectors.md#approval-check-back) and proceed only on a dashboard-confirmed `state: "approved"`.
