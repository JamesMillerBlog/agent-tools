// Page configuration. Loaded as a module (script-src 'self'), so no fetch and no connect-src entry needed.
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
  "relayUrl": null
};
