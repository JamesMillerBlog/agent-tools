// Page configuration. Loaded as a module (script-src 'self'). relayUrl needs its host in connect-src (index.html).
// Placeholders until hosting exists: origin, rpId, credentialId.
export default {
  "origin": "https://example.invalid",
  "rpId": "example.invalid",
  "credentialId": null,
  "allowedRepos": [
    "JamesMillerBlog/agent-tools",
    "JamesMillerBlog/blog"
  ],
  "apiBase": "https://api.github.com",
  "relayUrl": "https://grant.jamesmiller.blog"
};
