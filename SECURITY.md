# Security policy

Report vulnerabilities privately by email to [grem-security@gremlyte.com](mailto:grem-security@gremlyte.com), or through GitHub's **Report a vulnerability** button on the repository's Security tab. Do not open a public issue, pull request, or discussion for a vulnerability. Include the affected version, component, impact, and enough detail to reproduce it. Redact credentials, personal data, and other secrets.

This policy covers the Gremlyte app and API, the plan-limits reporter, and the bundled OpenClaw status plugin. Only the latest Gremlyte release receives security fixes.

## What to expect

- We acknowledge reports within 3 business days.
- We aim to fix critical and high-severity issues within 30 days, and others within 90 days, and we'll keep you posted along the way.
- We credit reporters in the release notes unless you ask us not to.

## Out of scope

- Deployments that ignore the documented hardening: no TLS beyond localhost, the app port published on 0.0.0.0 without a proxy, `DASH_ALLOWED_HOSTS` unset on a public host, or `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- Vulnerabilities in third-party gateways, agents or connectors (report those upstream).
- Denial of service through traffic volume. For general support, email [grem-support@gremlyte.com](mailto:grem-support@gremlyte.com).
