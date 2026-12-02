# Security

## What the agent API can do

While the editor is open it serves an HTTP API on `127.0.0.1:7899` (or the port
in `VIDEO_EDITOR_AGENT_PORT`). The API exists so that a program on your own
computer can edit your video. Keep these points in mind:

- It listens on the loopback address only. Other computers on your network
  cannot reach it.
- It checks the `Host` header and rejects requests whose `Origin` is not local,
  so a web page you visit cannot call it from your browser.
- It has no password. Any program running under your user account can call it
  while the editor is open.
- A caller can import media from any path your account can read, and export or
  save projects to any path your account can write. Export refuses to write
  over one of the project's own source media files.

Only run agents and scripts you trust against the editor, as you would with any
tool that can touch your files. Do not forward or expose the port to a network.

## Reporting a vulnerability

Please report security problems privately through **Security ▸ Report a
vulnerability** on the GitHub repository, not in a public issue. Include the
version or commit, the steps to reproduce and what an attacker gains. You will
get a reply as soon as the report is read; this is a small project without a
guaranteed response time.
