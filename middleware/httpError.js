// middleware/httpError.js — throw this for errors that are safe to show to the user
"use strict";
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}
module.exports = HttpError;
