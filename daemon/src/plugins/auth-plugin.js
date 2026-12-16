/** Auth plugin — early gate in front of the built-in handshake in server.js. */
export default {
  name: "auth",
  version: "1.0.0",
  hooks: ["init", "onMessage"],

  _token: null,

  init(ctx) {
    this._token = ctx.config?.token;
  },

  onMessage(_ctx, ws, msg) {
    if (ws._authed) return; // post-auth: pass through
    if (msg.type !== "hello") return { block: true }; // nothing leaks pre-auth
    // Wrong-token hellos MUST reach server.js: it owns the close contract
    // (4003 bad token, 4029 rate limit) that clients depend on.
    return undefined;
  },
};
