---
schemaVersion: archcontext.adr/v1
title: SDK remote MCP with Streamable HTTP and OAuth
decidedAt: 2026-12-11
appliesTo:
  - capability.sdk.sdk-root
  - component.sdk.client-execution
---

# ADR-0076 Remote MCP with Streamable HTTP and OAuth

The owner approved native public-client OAuth for Notion in [#3062](https://github.com/aimpact-inc/byok-sdk/issues/3062). The SDK's MCP client now supports authenticated Streamable HTTP alongside its explicitly configured stdio transport. Both transports use the same MCP client for negotiation, discovery, and tool calls. The per-task daemon toolset admission contract still owns which stdio processes a Bot may start and which environment each receives.

Public clients use protected-resource and authorization-server metadata, dynamic registration, and authorization code with PKCE S256. A one-shot listener binds to a random IPv4 loopback port and checks the OAuth state before accepting the response. The browser opener belongs to the Host. The SDK makes interactive authorization a separate operation so a tool call cannot start a browser sign-in.

Product-scoped OS credential entries hold the refresh grant and registered client identity for each server URL. The SDK keeps access tokens in memory, serializes refresh for a grant, and persists a rotated refresh token before using the new access token; a server that keeps the same refresh token is also accepted (RFC 6749 §6). An invalid grant transitions to expired and requires new authorization. Disconnect clears the credential and calls a revocation endpoint when the authorization server advertises one.

Host-side report revision tracking and autonomous Notion report saving under per-Bot switches are defined in [ADR-0087](./ADR-0087-connector-switches-act-by-themselves.md).
