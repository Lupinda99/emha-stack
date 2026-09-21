// Errors whose message may be shown to a client verbatim. Everything else that reaches a route's
// catch block (library errors, DNS/socket failures, stack fragments) is by definition internal
// detail — `getaddrinfo ENOTFOUND doku` alone reveals a container name — and must be replaced by a
// fixed message while the original goes to the log. The marker is a plain `expose === true`
// property rather than an instanceof check so lib/ssrf.js's BlockedTargetError can opt in without
// depending on this module.
class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.expose = true;
    this.status = status;
  }
}

// Returns the message a client may see, or null when the error has to be replaced by a generic one.
function exposedMessage(err) {
  return err && err.expose === true && typeof err.message === "string" && err.message ? err.message : null;
}

module.exports = { UserError, exposedMessage };
